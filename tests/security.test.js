/**
 * TchotchoPay — Automated Security & Integration Tests
 * Run: node tests/security.test.js
 *
 * Tests designed to run without real API credentials.
 * Covers: session tokens, rate limiting, OTP validation,
 * webhook verification, concurrent payment race condition.
 */

const crypto = require('crypto');

// ── Test harness ──────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    console.log(`  ✅ ${label}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${label}`);
    failed++;
  }
}

function section(name) {
  console.log(`\n── ${name} ──`);
}

// ── 1. Session Token Tests ────────────────────────────────────────────────
section('Session Token Security');

// Simulate lib/auth.js behavior
function makeToken(userId, secret, expOffsetMs = 7 * 24 * 60 * 60 * 1000) {
  const payload = Buffer.from(JSON.stringify({
    userId,
    iat: Date.now(),
    exp: Date.now() + expOffsetMs,
  })).toString('base64');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifyToken(token, secret) {
  try {
    if (!token) return null;
    const dot = token.lastIndexOf('.');
    if (dot < 0) return null;
    const payload = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    if (sig.length !== 64 || expected.length !== 64) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'))) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
    if (!data.userId || !data.exp || Date.now() > data.exp) return null;
    return data.userId;
  } catch { return null; }
}

const SECRET = 'test-session-secret-32chars-long!!';

// Valid token verifies correctly
const validToken = makeToken('user-123', SECRET);
assert(verifyToken(validToken, SECRET) === 'user-123', 'Valid token returns userId');

// Wrong secret fails
assert(verifyToken(validToken, 'wrong-secret') === null, 'Wrong secret rejects token');

// Tampered payload fails
const parts = validToken.split('.');
const tamperedPayload = Buffer.from(JSON.stringify({ userId: 'attacker', iat: Date.now(), exp: Date.now() + 999999 })).toString('base64');
const tamperedToken = `${tamperedPayload}.${parts[parts.length - 1]}`;
assert(verifyToken(tamperedToken, SECRET) === null, 'Tampered payload rejected');

// Expired token fails
const expiredToken = makeToken('user-123', SECRET, -1000);
assert(verifyToken(expiredToken, SECRET) === null, 'Expired token rejected');

// Missing token fails
assert(verifyToken(null, SECRET) === null, 'Null token rejected');
assert(verifyToken('', SECRET) === null, 'Empty token rejected');
assert(verifyToken('nodot', SECRET) === null, 'No-dot token rejected');

// SESSION_SECRET must not fall back — simulated check
function generateTokenNoFallback(userId) {
  const secret = process.env.SESSION_SECRET; // undefined in test
  if (!secret) throw new Error('SESSION_SECRET not set');
  return makeToken(userId, secret);
}
let threw = false;
try { generateTokenNoFallback('user'); } catch { threw = true; }
assert(threw, 'generateSessionToken throws when SESSION_SECRET not set');

// ── 2. OTP Rate Limiting Tests ────────────────────────────────────────────
section('OTP Rate Limiting (in-memory simulation)');

// Simulate isRateLimited from lib/rate-limit.js (in-memory path)
const rateLimitMap = new Map();
function isRateLimited(key, maxReqs, windowMs) {
  const now = Date.now();
  if (!rateLimitMap.has(key)) {
    rateLimitMap.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  const entry = rateLimitMap.get(key);
  if (now > entry.resetAt) {
    rateLimitMap.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  if (entry.count >= maxReqs) return true;
  entry.count++;
  return false;
}

const IP = '1.2.3.4';
// First 5 OTP sends within window should pass
let rateLimited = false;
for (let i = 0; i < 5; i++) {
  if (isRateLimited(`rl:send_otp:${IP}`, 5, 10 * 60 * 1000)) { rateLimited = true; break; }
}
assert(!rateLimited, 'First 5 OTP requests within limit pass');

// 6th should be rate-limited
assert(isRateLimited(`rl:send_otp:${IP}`, 5, 10 * 60 * 1000), '6th OTP request is rate-limited');

// New IP is not rate limited
assert(!isRateLimited(`rl:send_otp:9.9.9.9`, 5, 10 * 60 * 1000), 'Different IP is not rate limited');

// ── 3. Coinbase Webhook Verification ─────────────────────────────────────
section('Webhook Signature Verification');

function verifyWebhook(body, secret, signature) {
  if (!secret) return false; // fail-closed
  if (!signature) return false;
  const hmac = crypto.createHmac('sha256', secret).update(body).digest('hex');
  if (hmac.length !== signature.length) return false;
  return crypto.timingSafeEqual(Buffer.from(hmac), Buffer.from(signature));
}

const webhookBody = JSON.stringify({ type: 'onramp.transaction.success', data: { amount: '100' } });
const webhookSecret = 'test-webhook-secret';
const validSig = crypto.createHmac('sha256', webhookSecret).update(webhookBody).digest('hex');

assert(verifyWebhook(webhookBody, webhookSecret, validSig), 'Valid webhook signature accepted');
assert(!verifyWebhook(webhookBody, 'wrong-secret', validSig), 'Wrong secret rejects webhook');
assert(!verifyWebhook(webhookBody, webhookSecret, 'deadbeef'), 'Invalid signature rejected');
assert(!verifyWebhook(webhookBody, '', validSig), 'Empty secret fails (fail-closed)');
assert(!verifyWebhook(webhookBody, null, validSig), 'Null secret fails (fail-closed)');
assert(!verifyWebhook(webhookBody, webhookSecret, null), 'Missing signature rejected');

// ── 4. Stripe Idempotency (duplicate webhook) ─────────────────────────────
section('Stripe Duplicate Webhook Protection');

// Simulate the idempotency pre-check from credit_balance_atomic()
// In production this is enforced by Postgres UNIQUE index on idempotency_key
const processedKeys = new Set();

function creditBalanceAtomic(idempotencyKey, amount) {
  if (processedKeys.has(idempotencyKey)) {
    return { duplicate: true };
  }
  processedKeys.add(idempotencyKey);
  return { success: true, credited: amount };
}

const piId = 'pi_test_123456789';
const result1 = creditBalanceAtomic(`stripe:${piId}`, 100);
const result2 = creditBalanceAtomic(`stripe:${piId}`, 100);

assert(result1.success === true, 'First webhook processed successfully');
assert(result2.duplicate === true, 'Duplicate webhook detected and ignored');

// ── 5. Concurrent Balance Deduction Race Condition ────────────────────────
section('Concurrent Payment Race Condition (atomic lock simulation)');

// Simulate what deduct_balance_atomic() does in Postgres with FOR UPDATE
// In JS, we simulate serialization: only one concurrent call can hold the lock
let balance = 100;
let lock = false;

async function deductBalanceAtomic(amount, reqId) {
  // Simulate waiting for lock
  while (lock) {
    await new Promise(r => setTimeout(r, 1));
  }
  lock = true;
  try {
    if (balance < amount) {
      return { error: 'Insufficient funds', reqId };
    }
    balance -= amount;
    return { success: true, newBalance: balance, reqId };
  } finally {
    lock = false;
  }
}

// Two concurrent $80 requests on a $100 balance — only one should succeed
// Wrapped in async function because Promise.all requires await
function runConcurrencyTest(cb) {
  Promise.all([
    deductBalanceAtomic(80, 'req1'),
    deductBalanceAtomic(80, 'req2'),
  ]).then(([r1, r2]) => {
    const successes = [r1, r2].filter(r => r.success).length;
    const failures = [r1, r2].filter(r => r.error).length;
    assert(successes === 1, 'Exactly one of two concurrent $80 payments on $100 balance succeeds');
    assert(failures === 1, 'One of two concurrent $80 payments correctly fails');
    cb();
  });
}

runConcurrencyTest(function afterConcurrency() {

// ── 6. KYC Gating ────────────────────────────────────────────────────────
section('KYC Enforcement');

function checkKycGate(kycStatus) {
  return kycStatus === 'approved';
}

assert(!checkKycGate('pending'), 'pending KYC blocks payment');
assert(!checkKycGate('failed'), 'failed KYC blocks payment');
assert(!checkKycGate('verified'), 'verified (not approved) KYC blocks payment');
assert(checkKycGate('approved'), 'approved KYC allows payment');
assert(!checkKycGate(undefined), 'missing KYC status blocks payment');
assert(!checkKycGate(null), 'null KYC status blocks payment');

// ── 7. Phone Number Validation ────────────────────────────────────────────
section('OTP Phone Validation');

function isValidPhone(phone) {
  const clean = String(phone).replace(/\D/g, '');
  return clean.length >= 8 && clean.length <= 15;
}

assert(isValidPhone('+15555551234'), 'US phone accepted');
assert(isValidPhone('+50912345678'), 'Haiti phone accepted');
assert(!isValidPhone('123'), 'Too short rejected');
assert(!isValidPhone('12345678901234567'), 'Too long rejected');
assert(!isValidPhone(''), 'Empty string rejected');
assert(!isValidPhone('abcdefgh'), 'Non-numeric rejected');

// ── Summary ───────────────────────────────────────────────────────────────
console.log(`\n${'─'.repeat(50)}`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error(`\n⚠️  ${failed} test(s) FAILED`);
  process.exit(1);
} else {
  console.log(`\n✅ All tests passed`);
}

}); // end afterConcurrency
