/**
 * TchotchoPay — Shared Authentication Utilities
 * Used by: circle-wallet.js, wallet-pay.js, send-payment.js, stripe-payment.js,
 *           add-funds.js, user-profile.js, update-profile.js, treasury-admin.js
 *
 * SESSION_SECRET must be set as a dedicated Netlify environment variable.
 * It must NOT fall back to SUPABASE_SERVICE_KEY (different purpose, different risk).
 * It must NOT fall back to any hardcoded string.
 */

const crypto = require('crypto');

/**
 * Verify an HMAC-SHA256 session token.
 * Returns userId string on success, null on any failure.
 * Uses timing-safe comparison to prevent timing attacks.
 */
function verifySessionToken(token) {
  try {
    if (!token || typeof token !== 'string') return null;

    const dot = token.lastIndexOf('.');
    if (dot < 0) return null;

    const payload = token.slice(0, dot);
    const sig     = token.slice(dot + 1);

    // Fail closed: SESSION_SECRET only. Never fall back to SUPABASE_SERVICE_KEY.
    const secret = process.env.SESSION_SECRET;
    if (!secret) {
      console.error('[auth] SESSION_SECRET is not set — rejecting all session tokens');
      return null;
    }

    const expected = crypto
      .createHmac('sha256', secret)
      .update(payload)
      .digest('hex');

    // Both must be 64-char hex strings for timingSafeEqual
    if (sig.length !== 64 || expected.length !== 64) return null;

    if (!crypto.timingSafeEqual(
      Buffer.from(sig,      'hex'),
      Buffer.from(expected, 'hex')
    )) return null;

    const data = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));

    if (!data.userId || typeof data.userId !== 'string') return null;
    if (!data.exp || typeof data.exp !== 'number')       return null;
    if (Date.now() > data.exp)                           return null;

    return data.userId;
  } catch {
    return null;
  }
}

/**
 * Generate a new HMAC-SHA256 session token.
 * Requires SESSION_SECRET. Throws if it is not set (no fallback to SUPABASE_SERVICE_KEY).
 */
function generateSessionToken(userId) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET env var is not set — cannot issue session tokens');

  const payload = Buffer.from(JSON.stringify({
    userId,
    iat: Date.now(),
    exp: Date.now() + (7 * 24 * 60 * 60 * 1000), // 7 days
  })).toString('base64');

  const sig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');

  return `${payload}.${sig}`;
}

/**
 * Extract session token from Authorization header.
 * Accepts: "Bearer <token>" or bare token.
 */
function extractToken(event) {
  const authHeader = (event.headers['authorization'] || event.headers['Authorization'] || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  // Also check body for functions that accept sessionToken in body
  try {
    const body = JSON.parse(event.body || '{}');
    return body.sessionToken || authHeader || null;
  } catch {
    return authHeader || null;
  }
}

module.exports = { verifySessionToken, generateSessionToken, extractToken };
