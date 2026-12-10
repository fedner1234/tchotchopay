// website-upload/netlify/functions/circle-wallet.js
//
// FAIL-CLOSED STUB (security, Dec 2026).
// This folder is NOT the supported functions folder (netlify.toml uses netlify/functions) and is also published as
// static files. The previous copy here had NO authentication and could send USDC from any wallet and create wallets.
// It was replaced so that even if this folder is deployed by mistake, nothing can reach Circle.
// The maintained, hardened, read-only implementation lives in netlify/functions/circle-wallet.js.
//
// This file intentionally contains no Circle code, no secrets and no network calls.
exports.handler = async () => ({
  statusCode: 503,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  body: JSON.stringify({ error: "This endpoint is unavailable. Please update the app." }),
});
