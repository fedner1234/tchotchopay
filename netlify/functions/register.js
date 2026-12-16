// netlify/functions/register.js
// TchotchoPay user registration: validates and saves the user to Supabase (wallet is created after KYC)
// All secrets are server-side only (Netlify env vars)

const crypto = require('crypto');

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': 'https://tchotchopay.com',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};

// Rate limiter — 3 registrations per hour per IP
// Uses Upstash Redis if env vars are set, otherwise falls back to in-memory.
// Verify Cloudflare Turnstile token
async function verifyTurnstile(token) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true; // Skip if not configured yet
  if (!token) return false;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: token }),
    });
    const data = await res.json();
    return data.success === true;
  } catch {
    return false; // Fail closed: if the bot check cannot be verified, do not create the account
  }
}

const rateLimitMap = new Map();

async function isRateLimited(ip) {
  const redisUrl   = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const windowSec  = 60 * 60; // 1 hour
  const maxRequests = 3;
  const key = `rl:register:${ip}`;

  // ── Upstash Redis path (persistent across cold starts) ──
  if (redisUrl && redisToken) {
    try {
      const incr = await fetch(`${redisUrl}/incr/${key}`, {
        headers: { Authorization: `Bearer ${redisToken}` },
      }).then(r => r.json());
      const count = incr.result;
      if (count === 1) {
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

// Generate HMAC-signed session token using dedicated SESSION_SECRET.
// Throws if SESSION_SECRET is not configured — do not fall back to other keys.
function generateSessionToken(userId) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error('SESSION_SECRET env var is not set — cannot issue session tokens');
  }
  const payload = Buffer.from(JSON.stringify({
    userId,
    iat: Date.now(),
    exp: Date.now() + (7 * 24 * 60 * 60 * 1000), // 7 days
  })).toString('base64');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

// Hash password with PBKDF2 (bcrypt not available in Lambda without native deps)
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

// Validate email format (needs a real local part and a dotted domain)
function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

// Throwaway-email domains seen in signups. Extend as needed.
const BLOCKED_EMAIL_DOMAINS = new Set([
  'tosagree.com', 'emlhub.com', 'mailpwr.com', 'example.com', 'example.org', 'example.net',
  'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org', 'sharklasers.com',
  '10minutemail.com', '10minutemail.net', 'tempmail.com', 'temp-mail.org', 'tempmail.net',
  'yopmail.com', 'yopmail.net', 'trashmail.com', 'trashmail.net', 'throwawaymail.com',
  'getnada.com', 'nada.email', 'maildrop.cc', 'dispostable.com', 'fakeinbox.com',
  'mailnesia.com', 'mintemail.com', 'spamgourmet.com', 'tempinbox.com', 'mohmal.com',
  'emailondeck.com', 'burnermail.io', 'mail.tm', 'moakt.com', 'tmailor.com', 'mailtemp.net',
  'e.com', 'test.com', 'gabecast.com',
]);
function isBlockedEmailDomain(email) {
  const domain = String(email).toLowerCase().split('@').pop();
  return BLOCKED_EMAIL_DOMAINS.has(domain);
}

// Reject domains that cannot receive mail (no MX or A record). Fails open on DNS timeouts/errors
// other than "domain does not exist", so a DNS hiccup never blocks a real customer.
const dns = require('dns').promises;
async function emailDomainCanReceiveMail(email) {
  const domain = String(email).toLowerCase().split('@').pop();
  const withTimeout = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), 3000))]);
  try {
    const mx = await withTimeout(dns.resolveMx(domain));
    return Array.isArray(mx) && mx.length > 0;
  } catch (e) {
    if (e.code === 'ENOTFOUND' || e.code === 'ENODATA') {
      try {
        const a = await withTimeout(dns.resolve4(domain));
        return a.length > 0;
      } catch (e2) {
        return !(e2.code === 'ENOTFOUND' || e2.code === 'ENODATA');
      }
    }
    return true;
  }
}

// Real name: 2–80 chars, at least two words, each 2+ letters (accents/hyphens/apostrophes allowed),
// and no long runs of the same character (blocks "AAAA…").
function isValidFullName(name) {
  if (name.length < 5 || name.length > 80) return false;
  if (!/^[\p{L}][\p{L}\p{M}'’.\- ]*$/u.test(name)) return false;
  if (/(.)\1{4,}/u.test(name)) return false;
  const words = name.split(' ').filter(Boolean);
  if (words.length < 2) return false;
  return words.every(w => w.replace(/[^\p{L}]/gu, '').length >= 2);
}

// Save user to Supabase
async function saveUserToSupabase(userData) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_KEY;

  const response = await fetch(`${supabaseUrl}/rest/v1/users`, {
    method: 'POST',
    headers: {
      'apikey': supabaseKey,
      'Authorization': `Bearer ${supabaseKey}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=representation',
    },
    body: JSON.stringify(userData),
  });

  if (!response.ok) {
    const err = await response.text();
    // Check for duplicate email
    if (err.includes('duplicate') || err.includes('unique')) {
      throw new Error('EMAIL_EXISTS');
    }
    throw new Error(`Supabase insert failed: ${err}`);
  }

  const rows = await response.json();
  return rows[0];
}

exports.handler = async (event) => {
  // Handle preflight
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  // Rate limiting
  const ip = event.headers['x-forwarded-for']?.split(',')[0] || 'unknown';
  if (await isRateLimited(ip)) {
    return {
      statusCode: 429,
      headers: CORS_HEADERS,
      body: JSON.stringify({ error: 'Too many requests. Please try again in a minute.' }),
    };
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Invalid JSON' }) };
  }

  const { email, password, full_name, phone, turnstileToken } = body;

  // Verify Turnstile CAPTCHA
  const turnstileOk = await verifyTurnstile(turnstileToken);
  if (!turnstileOk) {
    return { statusCode: 403, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Bot check failed. Please try again.' }) };
  }

  // Validation
  if (!email || !password || !full_name) {
    return {
      statusCode: 400,
      headers: CORS_HEADERS,
      body: JSON.stringify({ error: 'Email, password, and full name are required' }),
    };
  }

  if (!isValidEmail(email) || email.length > 254) {
    return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Invalid email address' }) };
  }
  if (isBlockedEmailDomain(email)) {
    return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Please use a permanent email address (temporary email services are not allowed).' }) };
  }

  if (!(await emailDomainCanReceiveMail(email))) {
    return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: 'That email domain cannot receive mail. Please check your email address.' }) };
  }

  const cleanName = typeof full_name === 'string' ? full_name.trim().replace(/\s+/g, ' ') : '';
  if (!isValidFullName(cleanName)) {
    return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Please enter your real first and last name.' }) };
  }

  if (password.length < 12) {
    return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Password must be at least 12 characters' }) };
  }
  if (!/[0-9]/.test(password) && !/[^a-zA-Z0-9]/.test(password)) {
    return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: 'Password must contain at least one number or special character' }) };
  }

  try {
    const userId = crypto.randomUUID();
    const passwordHash = hashPassword(password);

    // No wallet at signup: a Circle wallet is created only after KYC is approved
    // (see persona-kyc.js → ensureWalletForUser). This stops fake/bot signups from getting wallets.
    const userData = {
      id: userId,
      email: email.toLowerCase().trim(),
      full_name: cleanName,
      phone: phone?.trim() || null,
      password_hash: passwordHash,
      circle_wallet_id: null,
      circle_wallet_set_id: null,
      wallet_address: null,
      kyc_status: 'pending',
    };

    const savedUser = await saveUserToSupabase(userData);

    // Return safe user data (no password hash) + session token
    return {
      statusCode: 201,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        success: true,
        sessionToken: generateSessionToken(savedUser.id),
        user: {
          id: savedUser.id,
          email: savedUser.email,
          full_name: savedUser.full_name,
          wallet_address: savedUser.wallet_address,
          circle_wallet_id: savedUser.circle_wallet_id,
          kyc_status: savedUser.kyc_status,
          created_at: savedUser.created_at,
        },
        message: 'Account created! Verify your identity to activate your TchotchoPay wallet.',
      }),
    };
  } catch (err) {
    console.error('Register error:', err.message);

    if (err.message === 'EMAIL_EXISTS') {
      return {
        statusCode: 409,
        headers: CORS_HEADERS,
        body: JSON.stringify({ error: 'An account with this email already exists.' }),
      };
    }

    return {
      statusCode: 500,
      headers: CORS_HEADERS,
      body: JSON.stringify({ error: 'Registration failed. Please try again.' }),
    };
  }
};
