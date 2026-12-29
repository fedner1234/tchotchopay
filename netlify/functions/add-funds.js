// TchotchoPay — add-funds function
//
// FAIL-CLOSED STUB (Dec 2026): new wallet deposits are off.
// The production database has no function to credit a deposit, so a card could be charged without the balance
// changing. Deposits stay off until the whole crediting path is fixed, tested and approved. The previous version
// is in Git history; do not restore it before then.
//
// This file intentionally contains no Stripe code, no secrets, no request handling and no network calls.
exports.handler = async () => ({
  statusCode: 503,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  body: JSON.stringify({
    error: 'Deposits are temporarily unavailable. Your card was not charged and no money was added.',
    code: 'DEPOSITS_TEMPORARILY_DISABLED',
  }),
});
