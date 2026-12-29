// TchotchoPay — stripe-payment function
//
// FAIL-CLOSED STUB (Dec 2026): card payments for phone top-ups are off.
// The previous version had no sign-in check, so anyone could create a card payment, for top-ups that are themselves
// switched off (see reloadly.js). It stays off until a version with server-side sign-in and a verified delivery path
// is reviewed and approved. The previous version is in Git history; do not restore it before then.
//
// This file intentionally contains no Stripe code, no secrets, no request handling and no network calls.
exports.handler = async () => ({
  statusCode: 503,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  body: JSON.stringify({
    error: 'Card payments are temporarily unavailable. Your card was not charged and no money was added.',
    code: 'DEPOSITS_TEMPORARILY_DISABLED',
  }),
});
