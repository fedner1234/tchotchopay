/** Run: node tests/agent-auth.test.js
 *  Agent sign-in and session security, plus the five agent endpoints that must stay off.
 *
 *  Real:   the function code, password hashing, session signing and lib/auth.js.
 *  Mocked: Supabase (an in-memory copy, including its key check and a simple unique email rule) and
 *  register's mail lookup. Two plaid-link tests also use a mocked Plaid reply. So this cannot prove live permissions, database rules, simultaneous updates
 *  or real key acceptance. In particular, it says nothing about the live unique email rule.
 *
 *  Every network method the tested functions use is mocked or blocked, plus the other common Node routes
 *  (see NETWORK_ROUTES). This is not full isolation: native add-ons, Node internals, or a call made more
 *  than a few milliseconds after a function has answered would not be noticed.
 *
 *  A test fails if it does not finish, if it tries to reach another service, or if a function sends the
 *  wrong Supabase key. Runs with both key types: legacy and new. */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64');
const FAKE_KEYS = { // built here, so nothing in this file looks like a real key
  legacy: [b64({ alg: 'HS256' }), b64({ role: 'service_role' }), 'fake'].join('.'),
  new: 'sb_secret_' + 'FAKE'.repeat(6),
};
const kind = process.argv[2];
if (!kind) { // functions read env vars when loaded, so each key type gets its own process
  const failed = Object.keys(FAKE_KEYS).filter((k) => childProcess
    .spawnSync(process.execPath, [__filename, k], { stdio: 'inherit', timeout: 120000 }).status !== 0);
  console.log(failed.length ? `agent auth: FAILED (${failed.join(', ')})` : 'agent auth: all passed');
  process.exit(failed.length ? 1 : 0);
}

// The run counts as failed until the very last line says otherwise, however the process ends.
const log = console.log;
let finished = false;
process.on('exit', () => {
  if (finished) return;
  process.exitCode = 1;
  log(`  FAIL ${kind} key: the run stopped before every test finished`);
});

const KEY = FAKE_KEYS[kind];
const SECRET = 'fake-session-secret';
const DB_HOST = 'fake.supabase.test';
Object.assign(process.env, {
  SUPABASE_URL: `https://${DB_HOST}`, SUPABASE_SERVICE_KEY: KEY, SESSION_SECRET: SECRET,
  STRIPE_SECRET_KEY: 'fake', ADMIN_SECRET: 'fake-admin', PLAID_CLIENT_ID: 'fake', PLAID_SECRET: 'fake', LITHIC_API_KEY: 'fake',
});
for (const k of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'TURNSTILE_SECRET_KEY']) delete process.env[k];

// ── Block the common ways out of the process. Attempts are recorded, so a swallowed error still fails the test. ──
let blocked = [];
const block = (obj, names, label) => names.forEach((n) => {
  if (typeof obj[n] === 'function') obj[n] = function () { blocked.push(`${label}.${n}`); throw new Error(`network blocked: ${label}.${n}`); };
});
const dns = require('dns');
const dnsCalls = (o) => Object.keys(o).filter((n) => /^(lookup|resolve|reverse)/.test(n));
block(require('net').Socket.prototype, ['connect'], 'socket');
block(require('tls'), ['connect'], 'tls');
block(require('http2'), ['connect'], 'http2');
block(require('dgram'), ['createSocket'], 'udp');
block(dns, dnsCalls(dns), 'dns');
block(dns.promises, dnsCalls(dns.promises), 'dns.promises');
block(dns, ['Resolver'], 'dns');
block(dns.promises, ['Resolver'], 'dns.promises');
block(require('worker_threads'), ['Worker'], 'worker_threads'); // a worker would load its own unblocked modules
for (const name of ['WebSocket', 'EventSource']) {
  Object.defineProperty(global, name, { configurable: true, value: function () { blocked.push(name); throw new Error(`network blocked: ${name}`); } });
}
block(childProcess, ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'], 'child_process');
dns.promises.resolveMx = async () => [{ exchange: 'mx.example.test', priority: 1 }]; // register's email check

// ── In-memory Supabase. Any other host counts as a blocked attempt. ──
const AGENT = 'agent-1', AGENT_B = 'agent-2', PENDING = 'agent-3', SUSPENDED = 'agent-4', CUSTOMER = 'customer-1';
const PW = 'Correct-horse-42';
const pbkdf2 = (pw, salt) => crypto.pbkdf2Sync(pw, salt, 100000, 64, 'sha512').toString('hex');
const GOOD_HASH = `${'ab'.repeat(16)}:${pbkdf2(PW, 'ab'.repeat(16))}`;
const OLD_AGENT_HASH = crypto.createHash('sha256').update(PW + KEY).digest('hex');
let db, calls, refused, fault, uniqueEmailRule, timeoutAsked, plaidReplies;
function reset() {
  calls = []; refused = []; blocked = []; fault = null; uniqueEmailRule = true; timeoutAsked = null; plaidReplies = null;
  const agent = (id, name, agent_status) => ({ id, email: `${id}@example.test`, full_name: name, is_agent: true, agent_status, password_hash: GOOD_HASH });
  db = {
    users: [
      { id: CUSTOMER, email: 'customer@example.test', full_name: 'Test Customer', phone: '5551234567', usdc_balance: 10, kyc_status: 'pending', password_hash: GOOD_HASH },
      agent(AGENT, 'Agent One', 'active'), agent(AGENT_B, 'Agent Two', 'active'), agent(PENDING, 'New Agent', 'pending'), agent(SUSPENDED, 'Old Agent', 'active'),
      { id: 'old-1', email: 'old@example.test', full_name: 'Old Hash', is_agent: true, agent_status: 'active', password_hash: OLD_AGENT_HASH },
      { id: 'none-1', email: 'none@example.test', full_name: 'No Hash', password_hash: null },
    ],
    agent_floats: [
      { agent_id: AGENT, status: 'active', float_balance: 500 }, { agent_id: AGENT_B, status: 'active', float_balance: 77 },
      { agent_id: PENDING, status: 'pending', float_balance: 0 }, { agent_id: SUSPENDED, status: 'suspended', float_balance: 9 },
    ],
    agent_topups: [{ id: 't1', agent_id: AGENT, amount_usd: 50, status: 'pending', method: 'zelle' }],
    agent_loads: [], admin_notifications: [], transactions: [],
    plaid_items: [{ user_id: CUSTOMER, account_name: 'My Bank' }, { user_id: AGENT, account_name: 'Not Mine' }],
  };
}
function serve(method, url, headers, raw) {
  const u = new URL(url);
  if (u.hostname === 'sandbox.plaid.com' && plaidReplies && plaidReplies[u.pathname]) return { status: 200, data: plaidReplies[u.pathname] };
  if (u.hostname !== DB_HOST) { blocked.push(u.hostname); return { status: 500, data: {} }; }
  const name = u.pathname.replace('/rest/v1/', '');
  const h = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  if (h.apikey !== KEY || h.authorization !== `Bearer ${KEY}`) { refused.push(`${method} ${name}`); return { status: 401, data: { message: 'Invalid API key' } }; }
  calls.push(`${method} ${name}`);
  const table = db[name];
  if (!table) return { status: 404, data: {} };
  if (method === 'POST') {
    const row = JSON.parse(raw);
    // Stand-in for a unique email rule: exact text only. The live rule has not been checked.
    if (name === 'users' && uniqueEmailRule && table.some((r) => r.email === row.email)) return { status: 409, data: { message: 'duplicate key value violates unique constraint' } };
    table.push(row);
    return { status: 201, data: [row] };
  }
  const rows = table.filter((row) => [...u.searchParams].every(([k, v]) => !v.startsWith('eq.') || String(row[k]) === v.slice(3)));
  if (method === 'PATCH') rows.forEach((r) => Object.assign(r, JSON.parse(raw)));
  return { status: 200, data: rows, range: `0-0/${rows.length}` };
}
global.fetch = async (url, o = {}) => {
  const { status, data, range } = serve(o.method || 'GET', String(url), o.headers, o.body);
  return { ok: status < 300, status, headers: { get: (n) => (n === 'content-range' ? range : null) }, json: async () => data, text: async () => JSON.stringify(data) };
};
require('https').request = (o, cb) => {
  const { EventEmitter } = require('events');
  const req = new EventEmitter();
  let raw = '', onTimeout;
  req.write = (d) => { raw += d; };
  req.setTimeout = (ms, fn) => { timeoutAsked = ms; onTimeout = fn; return req; };
  req.destroy = (e) => { req.emit('error', e || new Error('closed')); };
  req.end = () => {
    const r = serve(o.method, `https://${o.hostname}${o.path}`, o.headers, raw);
    const f = fault && fault.on(o.path) ? fault : {};
    if (f.network) return setImmediate(() => req.emit('error', new Error('ECONNRESET internal-host-detail')));
    if (f.timeout) return setImmediate(() => onTimeout && onTimeout()); // fires at once; with no timeout set, the test never finishes and fails
    const res = new EventEmitter();
    res.statusCode = f.status || r.status;
    setImmediate(() => { cb(res); res.emit('data', f.raw !== undefined ? f.raw : JSON.stringify(r.data)); res.emit('end'); });
  };
  return req;
};
require('https').get = (o, cb) => { const r = require('https').request(o, cb); r.end(); return r; };

// ── Helpers ──
const fnPath = (name) => path.join(__dirname, '..', 'netlify', 'functions', name + '.js');
let ip = 0;
async function call(name, body, { method = 'POST', headers = {}, query = {} } = {}) {
  calls = [];
  const raw = typeof body === 'string' ? body : JSON.stringify(body || {});
  const r = await require(fnPath(name)).handler({ httpMethod: method, headers: { 'x-forwarded-for': `10.0.0.${++ip}`, ...headers }, body: raw, queryStringParameters: query });
  return { status: r.statusCode, raw: r.body, body: r.body ? JSON.parse(r.body) : null };
}
const sign = (payload, secret = SECRET) => `${payload}.${crypto.createHmac('sha256', secret).update(payload).digest('hex')}`;
const token = (userId, { secret, exp = Date.now() + 60000 } = {}) => sign(b64({ userId, iat: Date.now(), exp }), secret);
const signedExp = (json) => sign(b64(`{"userId":"${AGENT}"${json === undefined ? '' : `,"exp":${json}`}}`));
const future = () => Date.now() + 60000;
const BAD_SESSIONS = {
  missing: () => undefined,
  empty: () => '',
  'not a string': () => ({ userId: AGENT }),
  garbage: () => 'not-a-token',
  unsigned: () => token(AGENT).split('.')[0],
  'signed with a short signature': () => token(AGENT).slice(0, -2),
  'signed with non-hex text': () => `${token(AGENT).split('.')[0]}.${'z'.repeat(64)}`,
  'forged with the database key': () => token(AGENT, { secret: KEY }),
  'forged with another secret': () => token(AGENT, { secret: 'wrong' }),
  "another agent's payload with this agent's signature": () => `${token(AGENT_B).split('.')[0]}.${token(AGENT).split('.')[1]}`,
  // Correctly signed, but the contents are wrong
  expired: () => token(AGENT, { exp: Date.now() - 1 }),
  'without an expiry': () => signedExp(undefined),
  'with a text expiry': () => signedExp(`"${future()}"`),
  'with a date-text expiry': () => signedExp('"2999-01-01T00:00:00Z"'),
  'with a null expiry': () => signedExp('null'),
  'with a true expiry': () => signedExp('true'),
  'with a list expiry': () => signedExp(`[${future()}]`),
  'with an object expiry': () => signedExp('{}'),
  'with a zero expiry': () => signedExp('0'),
  'with a negative expiry': () => signedExp('-1'),
  'with an expiry in seconds': () => signedExp(String(Math.floor(future() / 1000))),
  'without a user': () => sign(b64({ exp: future() })),
  'with a numeric user': () => sign(b64({ userId: 1, exp: future() })),
  'signed but not JSON': () => sign(b64('nope')),
  'signed null': () => sign(b64('null')),
};
const login = (email, password = PW) => call('login', { email, password });
const bearer = (t) => ({ headers: { authorization: `Bearer ${t}` } });

const tests = [];
const t = (name, fn) => tests.push({ name, fn });
const TEST_LIMIT_MS = 5000;
const settle = () => new Promise((done) => { setTimeout(done, 5); }); // lets a late network attempt show up

// ── The five restricted endpoints ──
const valid = { customerPhone: '5551234567', amountUSD: 100, paymentMethodId: 'pm_fake', paymentType: 'card', zelleConfirmation: 'ABC123' };
async function refusesEverything(name, body, opts) {
  const before = JSON.stringify(db);
  assert.strictEqual((await call(name, body, opts)).status, 503);
  assert.deepStrictEqual(calls, []);
  assert.strictEqual(JSON.stringify(db), before);
}
const SESSION_ENDPOINTS = ['agent-load', 'agent-topup', 'agent-topup-zelle', 'agent-lookup'];
for (const name of SESSION_ENDPOINTS) {
  for (const [label, make] of Object.entries({ 'a valid agent session': () => token(AGENT), 'a customer session': () => token(CUSTOMER), ...BAD_SESSIONS })) {
    t(`${name} is 503, session: ${label}`, () => refusesEverything(name, { ...valid, agentToken: make() }));
  }
  t(`${name} source uses only the shared session check`, async () => { // reads the source: the 503 hides this code
    const src = fs.readFileSync(fnPath(name), 'utf8');
    assert.ok(/verifySessionToken\(agentToken\)/.test(src) && !/createHmac/.test(src));
  });
}
for (const action of ['approve', 'reject', 'other']) {
  for (const [label, adminSecret] of [['correct', 'fake-admin'], ['wrong', 'nope'], ['missing', undefined]]) {
    t(`agent-topup-approve is 503 for ${action}, admin secret ${label}`, () => refusesEverything('agent-topup-approve', { adminSecret, topupId: 't1', action }));
  }
}
for (const name of [...SESSION_ENDPOINTS, 'agent-topup-approve']) {
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) t(`${name} is 503 for ${method}`, () => refusesEverything(name, valid, { method }));
  t(`${name} is 503 for unreadable input`, () => refusesEverything(name, '{bad'));
}

// ── agent-info: access ──
const own = { [AGENT]: { agentId: AGENT, agentName: 'Agent One', floatBalance: 500, status: 'active' }, [AGENT_B]: { agentId: AGENT_B, agentName: 'Agent Two', floatBalance: 77, status: 'active' } };
for (const [me, other] of [[AGENT, AGENT_B], [AGENT_B, AGENT]]) {
  const ids = { agentId: other, agent_id: other, userId: other, id: other };
  t(`agent-info gives ${me} only their own data`, async () => assert.deepStrictEqual((await call('agent-info', { agentToken: token(me) })).body, own[me]));
  t(`agent-info ignores ${other} in the body when ${me} asks`, async () => assert.deepStrictEqual((await call('agent-info', { ...ids, agentToken: token(me) })).body, own[me]));
  t(`agent-info ignores ${other} in the address and headers when ${me} asks`, async () => {
    const r = await call('agent-info', { agentToken: token(me) }, { query: ids, headers: { 'x-agent-id': other, authorization: `Bearer ${token(other)}` } });
    assert.deepStrictEqual(r.body, own[me]);
  });
}
for (const [label, make] of Object.entries(BAD_SESSIONS)) {
  t(`agent-info refuses a session: ${label}`, async () => {
    assert.strictEqual((await call('agent-info', { agentToken: make() })).status, 401);
    assert.deepStrictEqual(calls, []);
  });
}
for (const id of [CUSTOMER, PENDING, SUSPENDED, 'deleted-user']) {
  t(`agent-info refuses ${id}`, async () => {
    const r = await call('agent-info', { agentToken: token(id) });
    assert.strictEqual(r.status, 403);
    assert.deepStrictEqual(Object.keys(r.body), ['error']);
  });
}
t('agent-info refuses every session when SESSION_SECRET is missing', async () => {
  delete process.env.SESSION_SECRET;
  try {
    for (const secret of [SECRET, KEY]) assert.strictEqual((await call('agent-info', { agentToken: token(AGENT, { secret }) })).status, 401);
  } finally { process.env.SESSION_SECRET = SECRET; }
});

// ── agent-info: database errors ──
const FAULTS = {
  'status 401': { status: 401, raw: '{"message":"internal-host-detail"}' },
  'status 500': { status: 500, raw: '{"message":"internal-host-detail"}' },
  'status 500 with a list': { status: 500, raw: '[]' },
  'a web page instead of data': { raw: '<html>internal-host-detail</html>' },
  'an empty reply': { raw: '' },
  'an object instead of a list': { raw: '{"status":"active"}' },
  'a network error': { network: true },
  'a simulated timeout (fired at once, no real wait)': { timeout: true },
};
for (const [label, f] of Object.entries(FAULTS)) {
  for (const table of ['agent_floats', 'users']) {
    t(`agent-info returns a clean 503 on ${label} from ${table}`, async () => {
      fault = { ...f, on: (p) => p.includes(`/${table}?`) };
      const r = await call('agent-info', { agentToken: token(AGENT) });
      assert.strictEqual(r.status, 503);
      assert.deepStrictEqual(r.body, { error: 'Agent information is temporarily unavailable. Please try again.' });
    });
  }
}

t('agent-info asks for a 4 second timeout (checks the setting, not a real wait)', async () => {
  await call('agent-info', { agentToken: token(AGENT) });
  assert.strictEqual(timeoutAsked, 4000);
});

// ── login ──
t('login works, and an approved agent session is accepted', async () => {
  assert.strictEqual((await login('customer@example.test')).status, 200);
  const r = await login(`${AGENT}@example.test`);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual((await call('agent-info', { agentToken: r.body.token })).body, own[AGENT]);
});
t('login: wrong password and unknown user are 401', async () => {
  assert.strictEqual((await login('customer@example.test', 'wrong-password')).status, 401);
  assert.strictEqual((await login('nobody@example.test')).status, 401);
});
t('login: unreadable stored passwords are 401 and never match', async () => {
  for (const email of ['old@example.test', 'none@example.test']) assert.strictEqual((await login(email)).status, 401);
});
t('login: no session is issued when SESSION_SECRET is missing', async () => {
  delete process.env.SESSION_SECRET;
  try {
    const r = await login('customer@example.test');
    assert.strictEqual(r.status, 500);
    assert.ok(!r.body.token);
  } finally { process.env.SESSION_SECRET = SECRET; }
});
t('login: an unapproved agent is refused, and only told why with the right password', async () => {
  const r = await login(`${PENDING}@example.test`);
  assert.strictEqual(r.status, 403);
  assert.ok(!r.body.token);
  assert.strictEqual((await login(`${PENDING}@example.test`, 'wrong-password')).status, 401);
});

// ── agent-register ──
const application = { firstName: 'Jean', lastName: 'Paul', email: 'Jean@Example.test', password: PW, phone: '5550002222', city: 'Miami' };
const signup = { email: 'marie@example.test', password: PW, full_name: 'Marie Joseph', turnstileToken: 'x' };
t('agent-register stores the same password format as register', async () => {
  assert.strictEqual((await call('agent-register', application)).status, 201);
  assert.strictEqual((await call('register', signup)).status, 201);
  for (const { password_hash } of db.users.slice(-2)) {
    assert.match(password_hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
    const [salt, hash] = password_hash.split(':');
    assert.strictEqual(hash, pbkdf2(PW, salt)); // salt and password only: the database key plays no part
  }
});
t('agent-register uses a new salt every time', async () => {
  await call('agent-register', application);
  await call('agent-register', { ...application, email: 'second@example.test' });
  const [a, b] = db.users.slice(-2).map((u) => u.password_hash);
  assert.notStrictEqual(a, b);
});
t('a new agent is pending with no balance, and can sign in only after approval', async () => {
  await call('agent-register', application);
  const user = db.users.at(-1), float = db.agent_floats.at(-1);
  assert.deepStrictEqual([user.agent_status, float.status, float.float_balance], ['pending', 'pending', 0]);
  assert.strictEqual((await login('jean@example.test')).status, 403);
  user.agent_status = 'active';
  assert.strictEqual((await login('jean@example.test')).status, 200);
});

// ── Duplicate emails. "App" is what the function code does. "Fake rule" is the stand-in for the database's unique rule. ──
const VARIANTS = ['CUSTOMER@Example.test', ' customer@example.test '];
const takeover = (email) => ({ ...application, email, password: 'Attacker-pass-1' });
const sameEmail = () => db.users.filter((u) => u.email === 'customer@example.test').length;
t('app: agent-register saves emails in lowercase without outer spaces', async () => {
  assert.strictEqual((await call('agent-register', { ...application, email: ' Jean@Example.TEST ' })).status, 201);
  assert.strictEqual(db.users.at(-1).email, 'jean@example.test');
});
t('app: register saves emails in lowercase', async () => {
  assert.strictEqual((await call('register', { ...signup, email: 'Marie@Example.TEST' })).status, 201);
  assert.strictEqual(db.users.at(-1).email, 'marie@example.test');
});
t('app: login ignores capitals and outer spaces in the typed email', async () => {
  for (const email of VARIANTS) assert.strictEqual((await login(email)).status, 200);
});
t('app: agent-register refuses an exact duplicate itself, without trying to save', async () => {
  uniqueEmailRule = false; // so only the app's own check can refuse
  const before = JSON.stringify(db);
  assert.strictEqual((await call('agent-register', takeover('customer@example.test'))).status, 409);
  assert.deepStrictEqual(calls, ['GET users']);
  assert.strictEqual(JSON.stringify(db), before);
});
for (const email of VARIANTS) {
  t(`fake rule: agent-register's own check misses "${email}", and only the unique rule refuses it`, async () => {
    const before = JSON.stringify(db);
    assert.strictEqual((await call('agent-register', takeover(email))).status, 500);
    assert.deepStrictEqual(calls, ['GET users', 'POST users']);
    assert.strictEqual(JSON.stringify(db), before);
  });
  t(`known gap: with no unique rule, agent-register creates a second account for "${email}"`, async () => {
    uniqueEmailRule = false;
    assert.strictEqual((await call('agent-register', takeover(email))).status, 201);
    assert.strictEqual(sameEmail(), 2);
  });
}
t('fake rule: register has no check of its own, and only the unique rule refuses a duplicate', async () => {
  assert.strictEqual((await call('register', { ...signup, email: 'customer@example.test' })).status, 409);
  assert.deepStrictEqual(calls, ['POST users']);
  assert.strictEqual(sameEmail(), 1);
});
t('known gap: with no unique rule, register creates a second account', async () => {
  uniqueEmailRule = false;
  assert.strictEqual((await call('register', { ...signup, email: 'customer@example.test' })).status, 201);
  assert.strictEqual(sameEmail(), 2);
});

// ── The seven unchanged functions. `made` lists the Supabase requests that must have been accepted. ──
const made = (...want) => assert.deepStrictEqual(calls, want);
t('unchanged: register creates a user', async () => { assert.strictEqual((await call('register', signup)).status, 201); made('POST users'); });
t('unchanged: update-profile changes only the signed-in user', async () => {
  assert.strictEqual((await call('update-profile', { full_name: 'New Name' }, bearer(token(CUSTOMER)))).status, 200);
  made('PATCH users');
  assert.strictEqual(db.users.filter((u) => u.full_name === 'New Name').length, 1);
  assert.strictEqual(db.users[0].full_name, 'New Name');
});
t('unchanged: plaid-link lists only the signed-in user\'s accounts', async () => {
  const r = await call('plaid-link', { action: 'getAccounts' }, bearer(token(CUSTOMER)));
  made('GET plaid_items');
  assert.deepStrictEqual(r.body.accounts.map((a) => a.account_name), ['My Bank']);
});
t('unchanged: plaid-link saves a new bank for the signed-in user (Plaid mocked)', async () => {
  plaidReplies = { '/item/public_token/exchange': { access_token: 'fake-access', item_id: 'item-1' }, '/auth/get': { accounts: [{ type: 'depository', account_id: 'acc-1', name: 'New Bank', mask: '0000' }] } };
  assert.strictEqual((await call('plaid-link', { action: 'exchangeToken', publicToken: 'fake-public' }, bearer(token(CUSTOMER)))).status, 200);
  made('POST plaid_items');
  assert.deepStrictEqual([db.plaid_items.at(-1).user_id, db.plaid_items.at(-1).account_id], [CUSTOMER, 'acc-1']);
});
t('unchanged: plaid-link reads the signed-in user\'s bank for a balance (Plaid mocked)', async () => {
  db.plaid_items[0].account_id = 'acc-1';
  db.plaid_items.unshift({ user_id: AGENT, account_id: 'acc-other' }); // someone else's bank comes first
  plaidReplies = { '/accounts/balance/get': { accounts: [{ account_id: 'acc-1', balances: { available: 12, current: 15, iso_currency_code: 'USD' } }] } };
  const r = await call('plaid-link', { action: 'getBalance' }, bearer(token(CUSTOMER)));
  made('GET plaid_items');
  assert.deepStrictEqual(r.body, { available: 12, current: 15, currency: 'USD' });
});
t('unchanged: admin-users reads the list and the total', async () => {
  const r = await call('admin-users', null, { method: 'GET', headers: { 'x-admin-secret': 'fake-admin' } });
  made('GET users', 'GET users');
  assert.deepStrictEqual([r.body.users.length, r.body.meta.total], [db.users.length, db.users.length]);
});
t('unchanged: send-payment blocks unverified users', async () => {
  const r = await call('send-payment', { amount: 20, sessionToken: token(CUSTOMER) });
  made('GET users');
  assert.deepStrictEqual([r.status, r.body.kyc_status], [403, 'pending']);
});
t('unchanged: send-payment enforces the daily limit, then stays 503', async () => {
  db.users[0].kyc_status = 'approved';
  assert.strictEqual((await call('send-payment', { amount: 20, sessionToken: token(CUSTOMER) })).status, 503);
  made('GET users', 'GET transactions');
  db.transactions.push({ user_id: CUSTOMER, amount_usd: 1990 });
  assert.strictEqual((await call('send-payment', { amount: 20, sessionToken: token(CUSTOMER) })).status, 429);
});
t('unchanged: lithic-card user lookup is accepted (known bug: it never finds the user)', async () => {
  const r = await call('lithic-card', null, bearer(token(CUSTOMER)));
  made('GET users');
  assert.strictEqual(r.status, 404);
});
t('unchanged: wallet-pay stays 503 and touches nothing', () => refusesEverything('wallet-pay', { sessionToken: token(CUSTOMER), amountUSDC: 1 }));

const COVERAGE = `  Simulated Supabase-request coverage of the seven unchanged functions:
    full:          register, update-profile, plaid-link, admin-users, send-payment
    partial:       lithic-card (user lookup only; a known bug stops it reaching its save step)
    disabled-only: wallet-pay (the 503 is tested; its database code does not run)`;

// ── The harness itself ──
const TESTED = [...SESSION_ENDPOINTS, 'agent-topup-approve', 'agent-info', 'agent-register', 'login', 'lib/auth',
  'register', 'update-profile', 'plaid-link', 'admin-users', 'send-payment', 'lithic-card', 'wallet-pay'];
t('tested functions load only modules this harness handles (reads the source)', async () => {
  for (const name of TESTED) {
    const src = fs.readFileSync(fnPath(name), 'utf8');
    const used = [...src.matchAll(/(?:require|import)\(\s*([^)]*?)\s*\)/g)].map((m) => m[1].replace(/^['"](node:)?|['"]$/g, ''));
    const unknown = used.filter((m) => !['crypto', 'https', 'dns', './lib/auth'].includes(m));
    assert.deepStrictEqual(unknown, [], `${name} loads ${unknown}`);
    assert.ok(!/^\s*import\s/m.test(src), `${name} uses import`);
  }
});
const at = (m) => require(m);
const NETWORK_ROUTES = {
  'fetch to another host': () => fetch('https://topups.reloadly.com/x'),
  'https.request to another host': () => at('https').request({ hostname: 'api.stripe.com', path: '/', method: 'GET' }, () => {}).end(),
  'https.get to another host': () => at('https').get({ hostname: 'api.stripe.com', path: '/', method: 'GET' }, () => {}),
  'http.request': () => at('http').request('http://127.0.0.1:9/').on('error', () => {}).end(),
  'http.get': () => at('http').get('http://127.0.0.1:9/').on('error', () => {}),
  'http2.connect': () => at('http2').connect('http://127.0.0.1:9'),
  'net.connect': () => at('net').connect(9, '127.0.0.1'),
  'tls.connect': () => at('tls').connect(9, '127.0.0.1'),
  'udp socket': () => at('dgram').createSocket('udp4'),
  'dns.lookup': () => dns.lookup('x.test', () => {}),
  'dns.promises.resolve4 (register\'s fallback)': () => dns.promises.resolve4('x.test'),
  'dns.Resolver': () => new dns.Resolver(),
  'dns.promises.Resolver': () => new dns.promises.Resolver(),
  WebSocket: () => new WebSocket('ws://127.0.0.1:9'),
  EventSource: () => new EventSource('http://127.0.0.1:9'),
  'worker thread': () => new (at('worker_threads').Worker)('', { eval: true }),
  'child process': () => at('child_process').spawn('true'),
};
for (const [label, attempt] of Object.entries(NETWORK_ROUTES)) {
  t(`harness notices: ${label}`, async () => {
    try { await attempt(); } catch { /* most routes refuse at once */ }
    await settle();
    assert.ok(blocked.length > 0, 'not noticed');
    blocked = [];
  });
}

// ── Run one at a time. Stop at the first test that does not finish, because it could disturb the rest. ──
(async () => {
  let passed = 0, failed = 0, timedOut = 0;
  for (const { name, fn } of tests) {
    reset();
    console.log = console.warn = console.error = () => {};
    let timer;
    const limit = new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error(`did not finish within ${TEST_LIMIT_MS} ms`), { timeout: true })), TEST_LIMIT_MS); });
    let error;
    try {
      await Promise.race([fn(), limit]);
      await settle();
      assert.deepStrictEqual(blocked, [], `tried to reach: ${blocked.join(', ')}`);
      assert.deepStrictEqual(refused, [], `wrong Supabase key on: ${refused.join(', ')}`);
    } catch (e) { error = e; }
    clearTimeout(timer);
    console.log = log;
    if (!error) { passed++; continue; }
    failed++;
    log(`  FAIL ${name}\n       ${error.message.split('\n')[0]}`);
    if (error.timeout) { timedOut++; break; }
  }
  const notRun = tests.length - passed - failed;
  log(`  ${failed ? 'FAIL' : 'ok  '} ${kind} key: ${tests.length} tests, ${passed} passed, ${failed} failed, ${timedOut} timed out, ${notRun} not run`);
  if (kind === 'new' && !failed) log(COVERAGE);
  finished = true;
  process.exit(failed || notRun ? 1 : 0);
})();
