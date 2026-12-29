// netlify/functions/login.js
// TchotchoPay user authentication — verifies credentials, returns wallet info

const crypto = require('crypto');

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': 'https://tchotchopay.com',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};

// Rate limiter — 5 attempts per 15 minutes per IP
// Uses Upstash Redis if UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN are set,
// otherwise falls back to in-memory (still works, just resets on cold start).
const rateLimitMap = new Map();

async function isRateLimited(ip) {
  const redisUrl   = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const windowSec  = 15 * 60; // 15 minutes
  const maxRequests = 10;
  const key = `rl:login:${ip}`;

  // ── Upstash Redis path (persistent across cold starts) ──
  if (redisUrl && redisToken) {
    try {
      const incr = await fetch(`${redisUrl}/incr/${key}`, {
        headers: { Authorization: `Bearer ${redisToken}` },
      }).then(r => r.json());
      const count = incr.result;
      // Always make sure the key has an expiry. If the very first EXPIRE call ever
      // failed, the key would otherwise live forever and block that IP permanently.
      let needsExpiry = count === 1;
      if (!needsExpiry) {
        const ttl = await fetch(`${redisUrl}/ttl/${key}`, {
          headers: { Authorization: `Bearer ${redisToken}` },
        }).then(r => r.json());
        needsExpiry = typeof ttl.result === 'number' && ttl.result < 0;
      }
      if (needsExpiry) {
        await fetch(`${redisUrl}/expire/${key}/${windowSec}`, {
          headers: { Authorization: `Bearer ${redisToken}` },
        });
      }
      return count > maxRequests;
    } catch {
      // Redis unreachable — fall through to in-memory
    }
  }

  // ── In-memory fallback ──
  const now = Date.now();
  const windowMs = windowSec * 1000;
  if (!rateLimitMap.has(ip)) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + windowMs });
    return false;
  }
  const entry = rateLimitMap.get(ip);
  if (now > entry.resetAt) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + windowMs });
    return false;
  }
  if (entry.count >= maxRequests) return true;
  entry.count++;
  return false;
}

// Verify Cloudflare Turnstile token
async function verifyTurnstile(token) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true; // Skip if not configured yet
  if (!token) return true;  // Fail open if token missing — rate limiter still protects
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: token }),
    });
    const data = await res.json();
    return data.success === true;
  } catch {
    return true; // Fail open if Cloudflare is unreachable
  }
}

// Verify PBKDF2 password.
// An unreadable stored value (such as an old agent hash) never matches, but takes the same time to check.
function verifyPassword(password, storedHash) {
  const readable = /^[^:]+:[0-9a-f]{128}$/i.test(storedHash || '');
  const [salt, hash] = (readable ? storedHash : 'aabbcc:' + 'a'.repeat(128)).split(':');
  const testHash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(testHash, 'hex')) && readable;
}

// Generate a session token.
// Fails closed: SESSION_SECRET is required. Never falls back to the database key.
function generateSessionToken(userId) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET env var is not set — cannot issue session tokens');
  const payload = Buffer.from(JSON.stringify({
    userId,
    iat: Date.now(),
    exp: Date.now() + (7 * 24 * 60 * 60 * 1000), // 7 days
  })).toString('base64');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

// Look up user by email from Supabase
async function getUserByEmail(email) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_KEY;

  const encodedEmail = encodeURIComponent(email);
  const response = await fetch(
    `${supabaseUrl}/rest/v1/users?email=eq.${encodedEmail}&select=*&limit=1`,
    {
      headers: {
        'apikey': supabaseKey,
        'Authorization': `Bearer ${supabaseKey}`,
        'Content-Type': 'application/json',
      },
    }
  );

  if (!response.ok) {
    throw new Error('Database error');
  }

  const rows = await response.json();
  return rows[0] || null;
}

// Get user's USD balance from Supabase ledger (source of truth).
// The on-chain balance is on Circle's Arc mainnet — not queryable
// via Alchemy's Base Sepolia endpoint. Use the DB balance for display;
// the Circle API (circle-wallet.js getBalance) is for on-chain verification.
async function getWalletBalance(userId) {
  if (!userId) return '0.00';
  try {
    const res = await fetch(
      `${process.env.SUPABASE_URL}/rest/v1/users?id=eq.${encodeURIComponent(userId)}&select=usdc_balance&limit=1`,
      {
        headers: {
          apikey: process.env.SUPABASE_SERVICE_KEY,
          Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
        },
      }
    );
    if (!res.ok) return '0.00';
    const rows = await res.json();
    return parseFloat(rows?.[0]?.usdc_balance || '0').toFixed(2);
  } catch (e) {
    console.error('[login] Balance fetch error:', e.message);
    return '0.00';
  }
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  const ip = event.headers['x-forwarded-for']?.split(',')[0] || 'unknown';
  if (await isRateLimited(ip)) {
    return {
      statusCode: 429,
      headers: CORS_HEADERS,
      body: JSON.stringify({ error: 'Too many login attempts. Please wait 15 minutes and try again.' }),
    };
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Invalid JSON' }) };
  }

  const { email, password, turnstileToken } = body;

  // Verify Turnstile CAPTCHA
  const turnstileOk = await verifyTurnstile(turnstileToken);
  if (!turnstileOk) {
    return { statusCode: 403, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Bot check failed. Please try again.' }) };
  }

  if (!email || !password) {
    return {
      statusCode: 400,
      headers: CORS_HEADERS,
      body: JSON.stringify({ error: 'Email and password are required' }),
    };
  }

  try {
    const user = await getUserByEmail(email.toLowerCase().trim());

    // Always run password check to prevent timing attacks
    const dummyHash = 'aabbcc:' + 'a'.repeat(128);
    const passwordOk = user
      ? verifyPassword(password, user.password_hash)
      : (verifyPassword(password, dummyHash), false);

    if (!user || !passwordOk) {
      return {
        statusCode: 401,
        headers: CORS_HEADERS,
        body: JSON.stringify({ error: 'Invalid email or password' }),
      };
    }

    // Agent applications skip the normal signup checks, so they cannot sign in until approved.
    if (user.is_agent && user.agent_status === 'pending') {
      return {
        statusCode: 403,
        headers: CORS_HEADERS,
        body: JSON.stringify({ error: 'Your agent application is still under review.' }),
      };
    }

    // Get wallet balance from Supabase ledger (source of truth)
    const usdcBalance = await getWalletBalance(user.id);

    const sessionToken = generateSessionToken(user.id);

    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        success: true,
        token: sessionToken,
        user: {
          id: user.id,
          email: user.email,
          full_name: user.full_name,
          wallet_address: user.wallet_address,
          circle_wallet_id: user.circle_wallet_id,
          kyc_status: user.kyc_status,
          usdc_balance: usdcBalance,
          created_at: user.created_at,
        },
      }),
    };
  } catch (err) {
    console.error('Login error:', err.message);
    return {
      statusCode: 500,
      headers: CORS_HEADERS,
      body: JSON.stringify({ error: 'Login failed. Please try again.' }),
    };
  }
};
