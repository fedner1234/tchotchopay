// netlify/functions/lib/circle-wallet-create.js
// Shared helper: create a Circle developer-controlled wallet for a user.
// Wallets are created AFTER KYC approval (see persona-kyc.js), not at signup.
// Secrets stay server-side (Netlify env vars). Nothing here is logged.

const { webcrypto, createHash } = require('node:crypto');
const subtle = webcrypto.subtle;

const CIRCLE_API_BASE = 'https://api.circle.com/v1/w3s';
// Wallet set under this Circle account (Arc mainnet). Update when migrating Circle environments.
const CIRCLE_WALLET_SET_FALLBACK = 'd86762dc-fa22-585a-9dda-c2825f19ef99';

async function getEntitySecretCiphertext(circleApiKey) {
  const res = await fetch(`${CIRCLE_API_BASE}/config/entity/publicKey`, {
    headers: { Authorization: `Bearer ${circleApiKey}` },
  });
  const data = await res.json();
  const publicKeyPem = data.data.publicKey;

  const pemBody = publicKeyPem
    .replace(/-----BEGIN PUBLIC KEY-----/, '')
    .replace(/-----END PUBLIC KEY-----/, '')
    .replace(/\n/g, '')
    .trim();
  const der = Buffer.from(pemBody, 'base64');

  const cryptoKey = await subtle.importKey(
    'spki',
    der,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt']
  );

  const secretBytes = Buffer.from(process.env.CIRCLE_ENTITY_SECRET, 'hex');
  const encrypted = await subtle.encrypt({ name: 'RSA-OAEP' }, cryptoKey, secretBytes);
  return Buffer.from(encrypted).toString('base64');
}

// Deterministic idempotency key per user: repeated/concurrent creates for the same user present the same key,
// so Circle can return the same wallet instead of minting a second one. (UUID-shaped, derived from a hash.)
function walletIdempotencyKey(userId) {
  const h = createHash('sha256').update('tchotchopay-wallet:' + String(userId)).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function createCircleWallet(userId) {
  const circleApiKey = process.env.CIRCLE_API_KEY;
  const entitySecret = process.env.CIRCLE_ENTITY_SECRET;
  if (!circleApiKey || !entitySecret) throw new Error('Circle configuration missing');

  const entitySecretCiphertext = await getEntitySecretCiphertext(circleApiKey);

  const response = await fetch(`${CIRCLE_API_BASE}/developer/wallets`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${circleApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      idempotencyKey: walletIdempotencyKey(userId),
      entitySecretCiphertext,
      accountType: 'EOA',
      blockchains: ['ARC'],
      count: 1,
      walletSetId: CIRCLE_WALLET_SET_FALLBACK,
      metadata: [{ name: `TchotchoPay-${userId}`, refId: userId }],
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Circle wallet creation failed: ${err.slice(0, 200)}`);
  }

  const data = await response.json();
  const wallet = data.data?.wallets?.[0];
  if (!wallet) throw new Error('No wallet returned from Circle');

  return {
    walletId: wallet.id,
    walletSetId: wallet.walletSetId,
    address: wallet.address,
    blockchain: wallet.blockchain,
  };
}

// Create a wallet for a KYC-approved user if (and only if) they don't have one yet.
// Safe to call repeatedly (webhook + status poll): it re-checks right before writing.
async function ensureWalletForUser(userId) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  const h = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const id = encodeURIComponent(userId);

  const getUser = async () => {
    const r = await fetch(`${url}/rest/v1/users?id=eq.${id}&select=id,kyc_status,circle_wallet_id,wallet_address&limit=1`, { headers: h });
    if (!r.ok) throw new Error('Supabase lookup failed');
    return (await r.json())[0];
  };

  const user = await getUser();
  if (!user) return { created: false, reason: 'user_not_found' };
  if (user.kyc_status !== 'approved') return { created: false, reason: 'kyc_not_approved' };
  if (user.circle_wallet_id || user.wallet_address) return { created: false, reason: 'already_has_wallet' };

  const wallet = await createCircleWallet(userId);

  // Only write if still no wallet (guards against the webhook and the poll racing).
  // return=representation lets us see how many rows were actually updated: PostgREST answers 2xx even for 0 rows.
  const r = await fetch(`${url}/rest/v1/users?id=eq.${id}&circle_wallet_id=is.null`, {
    method: 'PATCH',
    headers: { ...h, Prefer: 'return=representation' },
    body: JSON.stringify({
      circle_wallet_id: wallet.walletId,
      circle_wallet_set_id: wallet.walletSetId,
      wallet_address: wallet.address,
    }),
  });
  if (!r.ok) throw new Error('Supabase wallet update failed');
  let updated = [];
  try { updated = await r.json(); } catch (_) { updated = []; }
  if (Array.isArray(updated) && updated.length > 0) return { created: true };

  // Lost the race: another request stored a wallet first. Never report "created" for a wallet we did not store.
  const current = await getUser();
  if (current && current.circle_wallet_id === wallet.walletId) return { created: false, reason: 'already_has_wallet' };
  // Circle returned a different wallet than the one stored -> an orphaned wallet exists; flag it, do not hide it.
  console.error('[circle-wallet-create] ORPHAN_WALLET: duplicate Circle wallet created for a user that already has one; reconcile in Circle');
  return { created: false, reason: 'lost_race_orphan' };
}

module.exports = { createCircleWallet, ensureWalletForUser, walletIdempotencyKey };
