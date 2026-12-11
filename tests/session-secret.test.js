/**
 * Run: node tests/session-secret.test.js
 * SESSION_SECRET must fail closed: no fallback to SUPABASE_SERVICE_KEY.
 */
const assert = require('assert');
const path = require('path');
const auth = require(path.join('..', 'netlify', 'functions', 'lib', 'auth.js'));

let n = 0;
function t(name, fn) { fn(); n++; console.log('  ok  ' + name); }

const SK = 'service-key-should-never-sign-sessions';

delete process.env.SESSION_SECRET;
process.env.SUPABASE_SERVICE_KEY = SK;

t('generateSessionToken throws when SESSION_SECRET is unset', () => {
  assert.throws(() => auth.generateSessionToken('u1'), /SESSION_SECRET/);
});

t('token signed with the service key is rejected', () => {
  const crypto = require('crypto');
  const payload = Buffer.from(JSON.stringify({ userId: 'u1', iat: Date.now(), exp: Date.now() + 60000 })).toString('base64');
  const sig = crypto.createHmac('sha256', SK).update(payload).digest('hex');
  assert.strictEqual(auth.verifySessionToken(payload + '.' + sig), null);
});

process.env.SESSION_SECRET = 'dedicated-session-secret';

t('round trip works with SESSION_SECRET', () => {
  assert.strictEqual(auth.verifySessionToken(auth.generateSessionToken('u1')), 'u1');
});

t('service-key-signed token still rejected when SESSION_SECRET is set', () => {
  const crypto = require('crypto');
  const payload = Buffer.from(JSON.stringify({ userId: 'u1', iat: Date.now(), exp: Date.now() + 60000 })).toString('base64');
  const sig = crypto.createHmac('sha256', SK).update(payload).digest('hex');
  assert.strictEqual(auth.verifySessionToken(payload + '.' + sig), null);
});

t('login.js has no service-key fallback', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'netlify', 'functions', 'login.js'), 'utf8');
  const fn = src.slice(src.indexOf('function generateSessionToken'), src.indexOf('async function getUserByEmail'));
  assert.ok(!/SUPABASE_SERVICE_KEY/.test(fn));
});

console.log(n + ' passed');
