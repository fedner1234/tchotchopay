/**
 * TchotchoPay — Shared Rate Limiting with Upstash Redis
 *
 * Uses Upstash Redis REST API when UPSTASH_REDIS_REST_URL and
 * UPSTASH_REDIS_REST_TOKEN are set. Falls back to in-memory when not.
 *
 * In-memory fallback resets on cold start and does NOT protect against
 * parallel Lambda instances. Always configure Upstash in Netlify for
 * production use.
 */

// In-memory fallback store — per Lambda instance only
const memStore = new Map();

/**
 * Check and increment a rate limit counter.
 * Returns true if the request should be blocked (over limit).
 *
 * @param {string} key       - Unique key e.g. "login:1.2.3.4"
 * @param {number} maxReqs   - Maximum requests in window
 * @param {number} windowSec - Window duration in seconds
 */
async function isRateLimited(key, maxReqs, windowSec) {
  const redisUrl   = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  // ── Upstash Redis path ────────────────────────────────────────
  if (redisUrl && redisToken) {
    try {
      const incrRes = await fetch(`${redisUrl}/incr/${encodeURIComponent(key)}`, {
        headers: { Authorization: `Bearer ${redisToken}` },
      }).then(r => r.json());

      const count = incrRes.result;
      if (count === 1) {
        // First request in window — set expiry
        await fetch(`${redisUrl}/expire/${encodeURIComponent(key)}/${windowSec}`, {
          headers: { Authorization: `Bearer ${redisToken}` },
        });
      }
      return count > maxReqs;
    } catch (e) {
      // Redis unreachable — log and fall through to in-memory
      console.warn('[rate-limit] Upstash Redis unreachable, using in-memory fallback:', e.message);
    }
  }

  // ── In-memory fallback ────────────────────────────────────────
  const now     = Date.now();
  const windowMs = windowSec * 1000;
  const entry   = memStore.get(key);

  if (!entry || now > entry.resetAt) {
    memStore.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }

  if (entry.count >= maxReqs) return true;
  entry.count++;
  return false;
}

/**
 * Pre-built limiters for common TchotchoPay operations.
 * Returns true if the IP should be blocked.
 */
const limiters = {
  login:        (ip) => isRateLimited(`rl:login:${ip}`,         5,  15 * 60),
  register:     (ip) => isRateLimited(`rl:register:${ip}`,      3,  60 * 60),
  sendOtp:      (ip) => isRateLimited(`rl:send_otp:${ip}`,      5,  10 * 60),
  verifyOtp:    (ip) => isRateLimited(`rl:verify_otp:${ip}`,   10,  10 * 60),
  circleRead:   (ip) => isRateLimited(`rl:circle_read:${ip}`,  20,  60),
  circleMutate: (ip) => isRateLimited(`rl:circle_mut:${ip}`,    5,  60),
  deposit:      (ip) => isRateLimited(`rl:deposit:${ip}`,      10,  60),
  transfer:     (ip) => isRateLimited(`rl:transfer:${ip}`,      5,  60),
};

module.exports = { isRateLimited, limiters };
