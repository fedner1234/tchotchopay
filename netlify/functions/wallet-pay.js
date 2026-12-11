// netlify/functions/wallet-pay.js
// Deduct USDC from a user's TchotchoPay wallet balance (for top-ups and transfers)
// Called from topup.html and send.html when the user pays with their wallet balance.
// IMPORTANT: This only updates the Supabase usdc_balance column — it does NOT move
// funds on-chain. Circle/on-chain movement happens via the deposit webhook.
//
// Security hardening (Dec 6 2026 audit):
//   - Uses deduct_balance_atomic() RPC — eliminates GET-then-PATCH race condition
//   - Requires SESSION_SECRET (no fallback to SUPABASE_SERVICE_KEY)
//   - Blocks users with kyc_status != 'approved' from making payments

const crypto = require('crypto');
const { webcrypto } = require('node:crypto');
const { verifySessionToken } = require('./lib/auth');

const SUPABASE_URL         = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

const CORS = {
  'Access-Control-Allow-Origin':  'https://tchotchopay.com',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};

function respond(code, body) {
  return { statusCode: code, headers: CORS, body: JSON.stringify(body) };
}

// ── Supabase RPC call ──────────────────────────────────────────────────────
async function supabaseRPC(funcName, args) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${funcName}`, {
    method: 'POST',
    headers: {
      apikey:          SUPABASE_SERVICE_KEY,
      Authorization:   `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type':  'application/json',
      Prefer:          'return=representation',
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`RPC ${funcName} failed (${res.status}): ${err}`);
  }
  return res.json();
}

// ── Supabase GET ───────────────────────────────────────────────────────────
async function supabaseGet(path) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: {
      apikey:         SUPABASE_SERVICE_KEY,
      Authorization:  `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
    },
  });
  if (!res.ok) throw new Error(`Supabase GET failed: ${res.status}`);
  return res.json();
}

// ── DISABLED until launch ──────────────────────────────────────────────────
// The platform is not open yet. No balance deductions are allowed.
// TO RE-ENABLE: set WALLET_PAY_DISABLED to false (after launch approval).
const WALLET_PAY_DISABLED = true;

// ── Handler ────────────────────────────────────────────────────────────────
exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return respond(200, {});
  if (WALLET_PAY_DISABLED) {
    return respond(503, { error: 'Wallet payments are not available yet. Your balance was not changed.' });
  }
  if (event.httpMethod !== 'POST')    return respond(405, { error: 'Method not allowed' });

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return respond(400, { error: 'Invalid JSON' }); }

  const { sessionToken, amountUSDC, description, idempotencyKey: clientKey } = body;

  if (!sessionToken) return respond(401, { error: 'Authentication required — please sign in.' });

  const userId = verifySessionToken(sessionToken);
  if (!userId)  return respond(401, { error: 'Session expired — please sign in again.' });

  const amount = parseFloat(amountUSDC);
  if (!amount || amount <= 0 || !isFinite(amount)) {
    return respond(400, { error: 'Invalid amount.' });
  }

  // ── KYC enforcement: block non-approved users ──────────────────────────
  let user;
  try {
    const rows = await supabaseGet(`users?id=eq.${encodeURIComponent(userId)}&select=id,kyc_status&limit=1`);
    user = rows?.[0];
  } catch (e) {
    console.error('[wallet-pay] user lookup error:', e.message);
    return respond(500, { error: 'Could not verify account status. Please try again.' });
  }

  if (!user) return respond(404, { error: 'User not found.' });

  if (user.kyc_status !== 'approved') {
    return respond(403, {
      error: 'Identity verification required before making payments.',
      kyc_status: user.kyc_status,
    });
  }

  // ── Atomic deduction via Postgres stored procedure ─────────────────────
  // Uses SELECT ... FOR UPDATE row lock — eliminates race condition where two
  // concurrent requests both read the same balance and both succeed.
  const idempotencyKey = clientKey || webcrypto.randomUUID();
  const feeAmt = 0; // wallet-to-wallet deduction has no fee

  try {
    const result = await supabaseRPC('deduct_balance_atomic', {
      p_user_id:       userId,
      p_amount:        amount,
      p_fee:           feeAmt,
      p_type:          'withdrawal',
      p_description:   description || 'Wallet payment',
      p_idempotency:   idempotencyKey,
    });

    // deduct_balance_atomic raises an exception if funds are insufficient;
    // it doesn't return an error object — it throws, caught below.
    return respond(200, {
      success:         true,
      deducted:        amount,
      newBalance:      result?.new_balance,
      idempotencyKey,
    });

  } catch (err) {
    // Postgres RAISE EXCEPTION messages bubble up through the HTTP 400 body
    if (err.message?.includes('Insufficient') || err.message?.includes('insufficient')) {
      return respond(400, {
        error: `Insufficient USDC balance. Please add funds to your wallet.`,
      });
    }
    console.error('[wallet-pay] deduct_balance_atomic error:', err.message);
    return respond(500, { error: 'Failed to process payment. Please try again.' });
  }
};
