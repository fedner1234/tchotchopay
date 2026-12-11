// netlify/functions/circle-wallet.js
// Circle Programmable Wallets — READ-ONLY gateway for TchotchoPay
// API: https://api.circle.com/v1/w3s/
//
// SECURITY PATCH (Dec 2026). This function can no longer move, create or configure anything at Circle.
//   * Every Circle request it makes is a GET. The code for sendUsdc / createWalletSet / createWallet /
//     initEntitySecret was REMOVED (not just guarded), and the entity secret is no longer read at all,
//     so a logic bug here cannot sign or submit a transaction.
//   * sendUsdc: DISABLED. A send from a user's Circle wallet must go through the transaction ledger
//     (hold -> provider transfer with idempotency -> finalize/release) and that integration does not exist yet.
//   * getBalance / getWallet: the wallet is derived SERVER-SIDE from the verified session (users.circle_wallet_id).
//     A client-supplied walletId is never trusted: it is only accepted if it equals the caller's own wallet.
//   * listWallets / getTransaction: administrators only (ADMIN_SECRET, timing-safe), never ordinary users.
//   * The treasury wallet is never returned or accessible through this function.
//   * Errors returned to clients are generic; logs are redacted of every secret value.
//
// Required env: CIRCLE_API_KEY, SESSION_SECRET (lib/auth), SUPABASE_URL, SUPABASE_SERVICE_KEY,
//               ADMIN_SECRET (only needed for the admin actions)

const crypto = require("node:crypto");
const { verifySessionToken } = require("./lib/auth");
const { limiters } = require("./lib/rate-limit");

const CIRCLE_API_BASE = "https://api.circle.com/v1/w3s";
const CIRCLE_API_KEY = process.env.CIRCLE_API_KEY;

// ── Action policy (anything not listed is rejected as unknown) ───────────────
//   owner    : valid session; acts only on the caller's own wallet
//   admin    : ADMIN_SECRET required (never a user flag, role or token claim)
//   disabled : always refused, never reaches Circle
const ACTION_POLICY = Object.freeze({
  getBalance:       "owner",
  getWallet:        "owner",
  listWallets:      "admin",
  getTransaction:   "admin",
  sendUsdc:         "disabled",
  createWalletSet:  "disabled",
  createWallet:     "disabled",
  initEntitySecret: "disabled",
});

const DISABLED_RESPONSES = Object.freeze({
  sendUsdc: { status: 503, error: "Wallet-to-wallet transfers are temporarily unavailable. Your balance was not changed." },
});
const DISABLED_DEFAULT = { status: 403, error: "This action is not available." };

// ── Allowed origins ────────────────────────────────────────────
const ALLOWED_ORIGINS = [
  "https://tchotchopay.com",
  "https://www.tchotchopay.com",
  /^https:\/\/[a-z0-9-]+--tchotchopay\.netlify\.app$/,
];

function getCORSHeaders(requestOrigin) {
  const allowed = ALLOWED_ORIGINS.some((o) =>
    typeof o === "string" ? o === requestOrigin : o.test(requestOrigin)
  );
  const origin = allowed ? requestOrigin : "https://tchotchopay.com";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  };
}

// ── Helpers ───────────────────────────────────────────────────────────────────
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v) => typeof v === "string" && UUID_RE.test(v);

// Replace every configured secret/identifier value in a string before it is logged.
function redact(text) {
  let out = String(text ?? "");
  for (const name of ["CIRCLE_API_KEY", "CIRCLE_ENTITY_SECRET", "CIRCLE_TREASURY_WALLET_ID",
                      "ADMIN_SECRET", "SESSION_SECRET", "SUPABASE_SERVICE_KEY"]) {
    const v = process.env[name];
    if (v && v.length >= 6) out = out.split(v).join("[redacted]");
  }
  return out.slice(0, 200);
}

function json(headers, statusCode, body) {
  return { statusCode, headers, body: JSON.stringify(body) };
}

// Constant-time comparison that does not leak length (compares SHA-256 digests).
function secretsMatch(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || !expected) return false;
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function isTreasuryWallet(walletId) {
  const t = process.env.CIRCLE_TREASURY_WALLET_ID;
  return !!t && walletId === t;
}

// Server-side ownership source of truth: the caller's own users row (service role, read-only GET).
async function lookupOwnWalletId(userId) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("supabase not configured");
  const res = await fetch(
    `${url}/rest/v1/users?id=eq.${encodeURIComponent(userId)}&select=circle_wallet_id&limit=1`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } }
  );
  if (!res.ok) throw new Error(`user lookup failed: ${res.status}`);
  const rows = await res.json();
  return rows?.[0]?.circle_wallet_id || null;
}

// The ONLY function that talks to Circle, and it can only GET.
async function circleGet(path) {
  const res = await fetch(`${CIRCLE_API_BASE}${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${CIRCLE_API_KEY}`, Accept: "application/json" },
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error body */ }
  if (!res.ok) throw new Error(`Circle API error: ${res.status}`);
  return data;
}

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj[k]]));

// ── Lambda handler ────────────────────────────────────────────────────────────
exports.handler = async (event) => {
  const headersIn = event.headers || {};
  const origin = headersIn["origin"] || headersIn["Origin"] || "";
  const headers = getCORSHeaders(origin);

  if (event.httpMethod === "OPTIONS") return { statusCode: 200, headers, body: "" };
  if (event.httpMethod !== "POST") return json(headers, 405, { error: "Method not allowed" });
  if (event.body && event.body.length > 4096) return json(headers, 413, { error: "Request too large" });

  let payload;
  try {
    payload = JSON.parse(event.body || "{}");
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("not an object");
  } catch {
    return json(headers, 400, { error: "Invalid JSON body" });
  }

  const action = payload.action;
  const policy = typeof action === "string" && Object.prototype.hasOwnProperty.call(ACTION_POLICY, action)
    ? ACTION_POLICY[action] : null;
  if (!policy) return json(headers, 400, { error: "Unknown action." });

  // Rate limiting (existing shared limiter). Admin and disabled actions use the strict bucket.
  const clientIP =
    headersIn["x-nf-client-connection-ip"] ||
    (headersIn["x-forwarded-for"] || "").split(",")[0].trim() ||
    "unknown";
  const limited = policy === "owner" ? await limiters.circleRead(clientIP) : await limiters.circleMutate(clientIP);
  if (limited) return json(headers, 429, { error: "Too many requests. Please wait." });

  // ── Disabled actions: refused before any auth, lookup or Circle call ────────
  if (policy === "disabled") {
    console.warn(`[circle-wallet] refused disabled action: ${action}`);
    const r = DISABLED_RESPONSES[action] || DISABLED_DEFAULT;
    return json(headers, r.status, { error: r.error });
  }

  if (!CIRCLE_API_KEY) return json(headers, 500, { error: "Service not configured" });

  try {
    // ── Authorization (server-side only; nothing the client says about identity or role is used) ──
    let walletId = null;

    if (policy === "owner") {
      const authHeader = headersIn["authorization"] || headersIn["Authorization"] || "";
      const rawToken = authHeader.replace(/^Bearer\s+/i, "").trim();
      const userId = verifySessionToken(rawToken);
      if (!userId) return json(headers, 401, { error: "Authentication required" });

      let ownWallet;
      try { ownWallet = await lookupOwnWalletId(userId); }
      catch (e) {
        console.error("[circle-wallet] ownership lookup failed:", redact(e.message));
        return json(headers, 503, { error: "Service temporarily unavailable." });
      }
      if (!isUuid(ownWallet) || isTreasuryWallet(ownWallet)) return json(headers, 404, { error: "No wallet found for this account." });

      // Client-supplied walletId is only ever compared, never used.
      const requested = payload.walletId;
      if (requested !== undefined && requested !== null && requested !== "" && requested !== ownWallet) {
        return json(headers, 403, { error: "Access denied." });
      }
      walletId = ownWallet;
    } else if (policy === "admin") {
      if (!secretsMatch(payload.adminSecret, process.env.ADMIN_SECRET)) {
        return json(headers, 403, { error: "Unauthorized" });
      }
    }

    // ── GET WALLET BALANCE (owner) ───────────────────────────────────────────
    if (action === "getBalance") {
      const data = await circleGet(`/wallets/${walletId}/balances`);
      const balances = data?.data?.tokenBalances || [];
      const usdc = balances.find((b) => b.token?.symbol?.toUpperCase().includes("USDC"));
      return json(headers, 200, { walletId, usdcBalance: usdc?.amount || "0", allBalances: balances });
    }

    // ── GET WALLET (owner) — own deposit address only, same response shape as before ──
    if (action === "getWallet") {
      const data = await circleGet(`/wallets/${walletId}`);
      const w = data?.data?.wallet || {};
      return json(headers, 200, { wallet: { wallet: pick(w, ["id", "address", "blockchain", "state", "createDate"]) } });
    }

    // ── LIST WALLETS (admin) — must name a wallet set; treasury excluded; no secrets, minimal fields ──
    if (action === "listWallets") {
      if (!isUuid(payload.walletSetId)) return json(headers, 400, { error: "walletSetId (UUID) is required." });
      const data = await circleGet(`/wallets?walletSetId=${payload.walletSetId}`);
      const wallets = (data?.data?.wallets || [])
        .filter((w) => !isTreasuryWallet(w.id))
        .map((w) => pick(w, ["id", "blockchain", "state", "accountType", "createDate", "refId"]));
      return json(headers, 200, { wallets });
    }

    // ── GET TRANSACTION (admin) — treasury transactions are never returned ───
    if (action === "getTransaction") {
      if (!isUuid(payload.transactionId)) return json(headers, 400, { error: "transactionId (UUID) is required." });
      const data = await circleGet(`/transactions/${payload.transactionId}`);
      const tx = data?.data?.transaction || {};
      if (isTreasuryWallet(tx.walletId)) return json(headers, 404, { error: "Not found" });
      return json(headers, 200, {
        transaction: pick(tx, ["id", "state", "blockchain", "transactionType", "operation", "amounts",
                               "txHash", "errorReason", "createDate", "updateDate"]),
      });
    }

    return json(headers, 400, { error: "Unknown action." });   // unreachable; defence in depth
  } catch (err) {
    console.error("[circle-wallet] error:", redact(err.message));
    return json(headers, 502, { error: "Wallet service error. Please try again." });
  }
};
