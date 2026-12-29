// TchotchoPay — reloadly function (both copies must stay identical)
//
// FAIL-CLOSED STUB (security, Dec 2026).
// The previous version had no sign-in check and no proof of payment, so anyone could send airtime from the
// TchotchoPay Reloadly balance. Top-ups stay off until a version with server-side authentication, payment
// verification and idempotency is reviewed and approved. Do not restore the old code from Git history.
//
// This file intentionally contains no Reloadly code, no secrets and no network calls.
exports.handler = async () => ({
  statusCode: 503,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  body: JSON.stringify({ error: 'Top-ups are not available right now.', code: 'TOPUP_DISABLED' }),
});
