// netlify/functions/treasury-admin.js  — PROPOSED EMERGENCY STUB (Phase 1, finding #1). NOT APPLIED.
//
// Replaces the production treasury endpoint with a fail-closed 503 until security/treasury-hardening is
// reviewed, tested in staging and approved. Reads NO environment variables, makes NO network calls, accepts NO
// credentials, so it cannot move, read or reveal anything even if ADMIN_SECRET, CIRCLE_API_KEY or
// CIRCLE_ENTITY_SECRET are exposed. The original file stays in git history and on branch security/treasury-hardening.
//
// To re-enable later: deploy the reviewed hardened implementation (dual control, allowlist, caps, kill switch, audit).
exports.handler = async () => ({
  statusCode: 503,
  headers: {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Retry-After': '86400',
  },
  body: JSON.stringify({ error: 'Treasury operations are temporarily unavailable.' }),
});
