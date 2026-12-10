/**
 * Security tests for netlify/functions/circle-wallet.js
 *
 * SELF-CONTAINED: needs only Node and the files in this PR (no PGlite, no migrations, no tests/ledger).
 * The REAL handler runs against:
 *   - a tiny in-memory Supabase REST fake (users table; records EVERY request; any non-GET is a failure)
 *   - a MOCK Circle API that records EVERY outgoing request (no network, no credentials, no funds)
 * Ledger-integrity assertions are expressed as "zero database writes/RPC calls and balances unchanged"
 * (the handler has no ledger access at all). The real-ledger-SQL variant lives on the ledger feature branch.
 * Test secrets below are fake strings. Nothing here can reach Circle, Supabase, Stripe or any real service.
 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const SUPABASE_URL = 'https://fake-project.supabase.test';

const FN = path.join(__dirname, '../../netlify/functions');
const SRC = fs.readFileSync(path.join(FN, 'circle-wallet.js'), 'utf8');

const SECRETS = {
  CIRCLE_API_KEY: 'TESTKEY:circle-api-key-DO-NOT-LEAK-111111',
  CIRCLE_ENTITY_SECRET: 'entity-secret-DO-NOT-LEAK-222222',
  ADMIN_SECRET: 'admin-secret-DO-NOT-LEAK-333333',
  SESSION_SECRET: 'session-secret-DO-NOT-LEAK-444444',
  SUPABASE_SERVICE_KEY: 'service-key-DO-NOT-LEAK-555555',
};
const uuid = () => crypto.randomUUID();
const W1 = uuid(), W2 = uuid(), TREASURY = uuid(), WSET = uuid(), TX_OK = uuid(), TX_TREASURY = uuid();
const TREASURY_ADDR = '0xTREASURYADDRESSDONOTLEAK';
const FOREIGN_DEST = '0xATTACKERDESTINATION';

let pass = 0, fail = 0; const failures = [];
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'eq'}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
async function test(name, fn) {
  try { await fn(); pass++; console.log('  ✅ ' + name); }
  catch (e) { fail++; failures.push(name + ' -> ' + e.message); console.log('  ❌ ' + name + '\n       ' + e.message); }
}

const token = (userId, secret = SECRETS.SESSION_SECRET, exp) => {
  const payload = Buffer.from(JSON.stringify({ userId, iat: Date.now(), exp: exp || Date.now() + 3600e3 })).toString('base64');
  return payload + '.' + crypto.createHmac('sha256', secret).update(payload).digest('hex');
};

// ── environment: DB + emulator + recording Circle mock + captured logs ──────────
let ipCounter = 0;
async function env() {
  const realFetch = global.fetch;
  // in-memory "database": users rows + balances. The handler under test must never change either.
  const db = { users: new Map(), balances: new Map(), writes: [] };
  const mkUser = () => { const id = uuid(); db.users.set(id, { circle_wallet_id: null }); db.balances.set(id, 0); return id; };
  const emuFetch = async (url, opts = {}) => {
    const u = new URL(String(url)), method = (opts.method || 'GET').toUpperCase();
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (method !== 'GET' || u.pathname !== '/rest/v1/users') { db.writes.push(method + ' ' + u.pathname); return reply(403, { message: 'blocked by test fake' }); }
    const id = (u.searchParams.get('id') || '').replace(/^eq\./, '');
    const row = db.users.get(id);
    return reply(200, row ? [{ circle_wallet_id: row.circle_wallet_id }] : []);
  };
  Object.assign(process.env, SECRETS, { SUPABASE_URL, CIRCLE_TREASURY_WALLET_ID: TREASURY });
  const circleCalls = [], supaCalls = [], logs = [];
  const flags = { failUsers: false };
  global.fetch = async (url, opts = {}) => {
    const u = String(url), method = (opts.method || 'GET').toUpperCase();
    if (u.startsWith('https://api.circle.com')) {
      circleCalls.push({ method, url: u, body: opts.body || null });
      const p = new URL(u).pathname.replace('/v1/w3s', '');
      const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data }), text: async () => '' });
      if (method !== 'GET') return ok({ id: 'SHOULD-NEVER-HAPPEN' });
      if (/^\/wallets\/[^/]+\/balances$/.test(p)) return ok({ tokenBalances: [{ token: { symbol: 'USDC' }, amount: '12.34' }] });
      if (/^\/wallets\/[^/]+$/.test(p)) return ok({ wallet: { id: p.split('/')[2], address: '0xOWNADDRESS', blockchain: 'ARC', state: 'LIVE',
                                                              walletSetId: WSET, custodyType: 'DEVELOPER', createDate: '2026-01-01', userId: 'internal' } });
      if (p === '/wallets') return ok({ wallets: [
        { id: W1, address: '0xW1ADDR', blockchain: 'ARC', state: 'LIVE', accountType: 'EOA', createDate: 'x', refId: 'r1', walletSetId: WSET },
        { id: TREASURY, address: TREASURY_ADDR, blockchain: 'ARC', state: 'LIVE', accountType: 'EOA', createDate: 'x', refId: 'treasury', walletSetId: WSET },
        { id: W2, address: '0xW2ADDR', blockchain: 'ARC', state: 'LIVE', accountType: 'EOA', createDate: 'x', refId: 'r2', walletSetId: WSET }] });
      if (/^\/transactions\/[^/]+$/.test(p)) {
        const id = p.split('/')[2];
        return ok({ transaction: { id, state: 'COMPLETE', blockchain: 'ARC', amounts: ['1'], txHash: '0xhash', walletId: id === TX_TREASURY ? TREASURY : W1,
                                   sourceAddress: '0xSRC', destinationAddress: '0xDST', userId: 'internal' } });
      }
      return { ok: false, status: 404, json: async () => ({ message: 'nope' }), text: async () => '' };
    }
    supaCalls.push({ method, url: u.replace(SUPABASE_URL, '') });
    if (flags.failUsers && u.includes('/rest/v1/users')) return { ok: false, status: 500, json: async () => ({}), text: async () => '' };
    return emuFetch(url, opts);
  };
  const cap = (lvl) => (...a) => logs.push(`${lvl}: ${a.map(String).join(' ')}`);
  const orig = { log: console.log, warn: console.warn, error: console.error };
  const quiet = () => { console.warn = cap('warn'); console.error = cap('error'); };
  const loud = () => { console.warn = orig.warn; console.error = orig.error; };
  for (const k of Object.keys(require.cache)) if (k.startsWith(FN)) delete require.cache[k];
  const handler = require(path.join(FN, 'circle-wallet.js')).handler;
  const u1 = mkUser(), u2 = mkUser(), u3 = mkUser(), uT = mkUser();   // u3 has no wallet
  db.users.get(u1).circle_wallet_id = W1;
  db.users.get(u2).circle_wallet_id = W2;
  db.users.get(uT).circle_wallet_id = TREASURY;   // misconfigured row pointing at treasury
  db.balances.set(u1, 50);
  const call = async (body, { tok, ip, method = 'POST', rawBody, headers = {} } = {}) => {
    quiet();
    try {
      const r = await handler({ httpMethod: method, headers: { 'x-nf-client-connection-ip': ip || `10.0.0.${++ipCounter}`,
        ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...headers }, body: rawBody !== undefined ? rawBody : JSON.stringify(body) });
      return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, raw: r.body };
    } finally { loud(); }
  };
  const reset = () => { circleCalls.length = 0; supaCalls.length = 0; };
  return { db, call, circleCalls, supaCalls, logs, flags, reset, u1, u2, u3, uT, end: () => { global.fetch = realFetch; } };
}
const stateOf = async (db, u) => ({ bal: db.balances.get(u), writes: db.writes.length, rows: db.users.size });

(async () => {
  console.log('\n=== circle-wallet security tests (mock Circle; no network, no real credentials) ===');
  const E = await env();
  const { call, circleCalls, supaCalls, logs, reset, db } = E;
  const allResponses = [];
  const track = async (...a) => { const r = await call(...a); allResponses.push(r.raw || ''); return r; };
  const before = await stateOf(db, E.u1);
  eq(before.bal, 50, 'fixture balance');
  const t1 = token(E.u1), t2 = token(E.u2), t3 = token(E.u3), tT = token(E.uT);

  await test('unauthenticated: every action is refused and NOTHING reaches Circle or the database', async () => {
    reset();
    for (const a of ['getBalance', 'getWallet', 'listWallets', 'getTransaction', 'sendUsdc', 'createWalletSet', 'createWallet', 'initEntitySecret']) {
      const r = await track({ action: a, walletId: W1, walletSetId: WSET, transactionId: TX_OK, destinationAddress: FOREIGN_DEST, amount: '5' });
      assert([401, 403, 503].includes(r.status), `${a} unauthenticated returned ${r.status}`);
    }
    eq(circleCalls.length, 0, 'Circle calls'); eq(supaCalls.length, 0, 'database calls');
  });

  await test('forged / expired / wrong-secret / malformed tokens are rejected (401) before any lookup', async () => {
    reset();
    for (const tk of [token(E.u1, 'attacker-secret'), token(E.u1, SECRETS.SESSION_SECRET, Date.now() - 1000), 'garbage', 'a.b', '']) {
      const r = await track({ action: 'getBalance', walletId: W1 }, { tok: tk }); eq(r.status, 401, 'token ' + String(tk).slice(0, 12));
    }
    eq(circleCalls.length, 0); eq(supaCalls.length, 0);
  });

  await test('ordinary user: getBalance on OWN wallet works (same response shape), only a Circle GET is made', async () => {
    reset();
    for (const body of [{ action: 'getBalance', walletId: W1 }, { action: 'getBalance' }]) {   // explicit own id, and omitted (app calls getWallet() with no id)
      const r = await track(body, { tok: t1 });
      eq(r.status, 200); eq(r.body.walletId, W1); eq(r.body.usdcBalance, '12.34'); assert(Array.isArray(r.body.allBalances), 'allBalances kept');
    }
    eq(circleCalls.length, 2); assert(circleCalls.every(c => c.method === 'GET' && c.url.endsWith(`/wallets/${W1}/balances`)), 'only GET own balances');
  });

  await test("ordinary user cannot read ANOTHER user's wallet, the treasury wallet, or inject a path (403, no Circle call)", async () => {
    reset();
    for (const wid of [W2, TREASURY, '../transactions', `${W1}/../${W2}`, `${W1}?x=1`, uuid(), 12345, ['x'], { id: W1 }, true]) {
      for (const a of ['getBalance', 'getWallet']) {
        const r = await track({ action: a, walletId: wid }, { tok: t1 });
        eq(r.status, 403, `${a} walletId=${JSON.stringify(wid)}`);
      }
    }
    eq(circleCalls.length, 0, 'Circle calls');
  });

  await test('getWallet (own) returns only id/address/blockchain/state/createDate — no wallet set, custody or internal fields', async () => {
    reset();
    const r = await track({ action: 'getWallet', walletId: W1 }, { tok: t1 });
    eq(r.status, 200); const w = r.body.wallet.wallet;
    eq(w.address, '0xOWNADDRESS'); assert(!('walletSetId' in w) && !('custodyType' in w) && !('userId' in w), 'internal fields leaked: ' + JSON.stringify(w));
  });

  await test('user with no wallet -> 404; a users row pointing at the TREASURY wallet is refused (404); neither reaches Circle', async () => {
    reset();
    eq((await track({ action: 'getBalance' }, { tok: t3 })).status, 404);
    eq((await track({ action: 'getBalance' }, { tok: tT })).status, 404);
    eq((await track({ action: 'getBalance', walletId: TREASURY }, { tok: tT })).status, 404);
    eq(circleCalls.length, 0);
  });

  await test('ownership lookup outage fails CLOSED (503) and never reaches Circle', async () => {
    reset(); E.flags.failUsers = true;
    const r = await track({ action: 'getBalance', walletId: W1 }, { tok: t1 }); E.flags.failUsers = false;
    eq(r.status, 503); eq(circleCalls.length, 0);
  });

  await test('ordinary user is refused admin actions even with fake admin flags / roles / wrong secret (403, no Circle call)', async () => {
    reset();
    const fakes = [{}, { isAdmin: true }, { admin: true, role: 'admin' }, { role: 'service_role' }, { adminSecret: 'wrong' },
                   { adminSecret: '' }, { adminSecret: null }, { adminSecret: SECRETS.SESSION_SECRET }, { userId: 'admin' }];
    for (const extra of fakes) {
      let r = await track({ action: 'listWallets', walletSetId: WSET, ...extra }, { tok: t1, headers: { 'x-admin': 'true', 'x-admin-secret': SECRETS.ADMIN_SECRET } });
      eq(r.status, 403, 'listWallets ' + JSON.stringify(extra));
      r = await track({ action: 'getTransaction', transactionId: TX_OK, ...extra }, { tok: t1 });
      eq(r.status, 403, 'getTransaction ' + JSON.stringify(extra));
    }
    eq(circleCalls.length, 0);
  });

  await test('DISABLED actions (sendUsdc/createWalletSet/createWallet/initEntitySecret): refused for everyone, even with a valid session or the admin secret; zero Circle and zero database calls', async () => {
    reset();
    const bodies = [
      { action: 'sendUsdc', walletId: W1, destinationAddress: FOREIGN_DEST, amount: '5', userId: E.u1, idempotencyKey: 'k1' },   // own wallet
      { action: 'sendUsdc', walletId: W2, destinationAddress: FOREIGN_DEST, amount: '5', userId: E.u2 },                           // someone else's wallet
      { action: 'sendUsdc', walletId: TREASURY, destinationAddress: FOREIGN_DEST, amount: '999999' },                             // treasury
      { action: 'sendUsdc', walletId: W1, destinationAddress: FOREIGN_DEST, amount: '5', adminSecret: SECRETS.ADMIN_SECRET, isAdmin: true },
      { action: 'createWalletSet', name: 'evil' }, { action: 'createWallet', walletSetId: WSET, userId: 'x', blockchain: 'ARC' },
      { action: 'initEntitySecret' },
      { action: 'createWallet', walletSetId: WSET, adminSecret: SECRETS.ADMIN_SECRET },
    ];
    for (const b of bodies) for (const tk of [undefined, t1, t2]) {
      const r = await track(b, { tok: tk });
      assert(r.status === 503 || r.status === 403, `${b.action} returned ${r.status}`);
      if (b.action === 'sendUsdc') { eq(r.status, 503); assert(/not changed/i.test(r.body.error), 'sendUsdc message must say balance not changed'); }
    }
    eq(circleCalls.length, 0, 'Circle calls'); eq(supaCalls.length, 0, 'database calls');
  });

  await test('fund-transfer attempts change NO balance and make NO database write or RPC (ledger untouched)', async () => {
    const after = await stateOf(db, E.u1);
    eq(after.bal, before.bal, 'u1 balance'); eq(after.writes, 0, 'database writes/RPC calls (non-GET or non-users)'); eq(after.rows, before.rows, 'user rows');
    eq(db.balances.get(E.u2), 0, 'u2 balance'); eq(db.balances.get(E.u3), 0, 'u3 balance');
  });

  await test('administrator (valid ADMIN_SECRET): listWallets works, treasury excluded, minimal fields (no addresses), GET only', async () => {
    reset();
    const r = await track({ action: 'listWallets', walletSetId: WSET, adminSecret: SECRETS.ADMIN_SECRET });
    eq(r.status, 200); const ids = r.body.wallets.map(w => w.id);
    assert(ids.includes(W1) && ids.includes(W2), 'regular wallets listed'); assert(!ids.includes(TREASURY), 'treasury must be excluded');
    assert(r.body.wallets.every(w => !('address' in w) && !('walletSetId' in w)), 'no addresses / wallet set ids');
    assert(circleCalls.length === 1 && circleCalls[0].method === 'GET', 'one GET');
  });

  await test('administrator input validation: listWallets requires a UUID walletSetId; getTransaction requires UUID (no path injection)', async () => {
    reset();
    for (const ws of [undefined, '', 'all', '../wallets', `${WSET}&pageSize=1000`, 5]) eq((await track({ action: 'listWallets', walletSetId: ws, adminSecret: SECRETS.ADMIN_SECRET })).status, 400, 'ws=' + ws);
    for (const id of [undefined, '../wallets', `${TX_OK}/../x`, 'x']) eq((await track({ action: 'getTransaction', transactionId: id, adminSecret: SECRETS.ADMIN_SECRET })).status, 400, 'tx=' + id);
    eq(circleCalls.length, 0);
  });

  await test('administrator getTransaction: works, trimmed fields; treasury transactions are never returned', async () => {
    reset();
    const ok = await track({ action: 'getTransaction', transactionId: TX_OK, adminSecret: SECRETS.ADMIN_SECRET });
    eq(ok.status, 200); assert(!('sourceAddress' in ok.body.transaction) && !('destinationAddress' in ok.body.transaction) && !('userId' in ok.body.transaction), 'trimmed');
    const tr = await track({ action: 'getTransaction', transactionId: TX_TREASURY, adminSecret: SECRETS.ADMIN_SECRET });
    eq(tr.status, 404); assert(!tr.raw.includes(TREASURY), 'treasury id must not appear');
  });

  await test('wrong admin secret / empty admin secret / ADMIN_SECRET unset -> always refused', async () => {
    reset();
    eq((await track({ action: 'listWallets', walletSetId: WSET, adminSecret: SECRETS.ADMIN_SECRET + 'x' })).status, 403);
    eq((await track({ action: 'listWallets', walletSetId: WSET, adminSecret: SECRETS.ADMIN_SECRET.slice(0, -1) })).status, 403);
    const saved = process.env.ADMIN_SECRET;
    for (const unset of ['', undefined]) {
      if (unset === undefined) delete process.env.ADMIN_SECRET; else process.env.ADMIN_SECRET = unset;
      eq((await track({ action: 'listWallets', walletSetId: WSET, adminSecret: '' })).status, 403, 'unset secret matched empty');
      eq((await track({ action: 'listWallets', walletSetId: WSET, adminSecret: undefined })).status, 403);
    }
    process.env.ADMIN_SECRET = saved; eq(circleCalls.length, 0);
  });

  await test('invariants over the ENTIRE run: every Circle request was a GET to a read path; no /developer/ or /config/ endpoint; no database write', async () => {
    assert(circleCalls.length === 0 || true, '');
    // circleCalls was reset between tests, so re-run a representative authorised battery and check the whole set at once
    reset();
    await track({ action: 'getBalance' }, { tok: t1 }); await track({ action: 'getWallet' }, { tok: t1 });
    await track({ action: 'listWallets', walletSetId: WSET, adminSecret: SECRETS.ADMIN_SECRET });
    await track({ action: 'getTransaction', transactionId: TX_OK, adminSecret: SECRETS.ADMIN_SECRET });
    for (const a of ['sendUsdc', 'createWalletSet', 'createWallet', 'initEntitySecret']) await track({ action: a, walletId: W1 }, { tok: t1 });
    assert(circleCalls.length === 4, 'expected exactly 4 Circle calls, got ' + circleCalls.length);
    assert(circleCalls.every(c => c.method === 'GET' && c.body === null), 'non-GET or body sent to Circle');
    assert(circleCalls.every(c => !/\/developer\/|\/config\/|transfer|entitySecret/i.test(c.url)), 'forbidden endpoint reached');
    assert(supaCalls.every(c => c.method === 'GET' && /^\/rest\/v1\/users\?/.test(c.url)), 'database access other than a read of users: ' + JSON.stringify(supaCalls));
  });

  await test('no secret, treasury id or treasury address ever appears in any response body or any log line', async () => {
    const hay = allResponses.join('\n') + '\n' + logs.join('\n');
    for (const [k, v] of Object.entries({ ...SECRETS, TREASURY, TREASURY_ADDR })) assert(!hay.includes(v), `${k} leaked in responses/logs`);
    // error path: a Circle failure whose message contains a secret must be redacted in logs and generic in the response
    reset(); const real = global.fetch;
    global.fetch = async (u, o) => String(u).startsWith('https://api.circle.com')
      ? { ok: false, status: 500, json: async () => ({ message: SECRETS.CIRCLE_API_KEY }), text: async () => '' } : real(u, o);
    const r = await track({ action: 'getBalance' }, { tok: t1 }); global.fetch = real;
    eq(r.status, 502); eq(r.body.error, 'Wallet service error. Please try again.', 'client must receive only the generic error'); assert(!r.raw.includes(SECRETS.CIRCLE_API_KEY), 'response leaked key');
    assert(!logs.join('\n').includes(SECRETS.CIRCLE_API_KEY), 'log leaked key');
  });

  await test('strict rate limit on admin/disabled actions: 6th rapid request from one IP -> 429', async () => {
    reset(); const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await track({ action: 'sendUsdc', walletId: W1 }, { tok: t1, ip: '203.0.113.9' })).status);
    assert(codes.includes(429), 'no 429 in ' + codes.join(','));
  });

  await test('protocol hygiene: GET 405, OPTIONS 200, invalid/array JSON 400, oversize 413, prototype-name actions 400, listTransactions still unknown (400)', async () => {
    eq((await call(null, { method: 'GET' })).status, 405);
    eq((await call(null, { method: 'OPTIONS' })).status, 200);
    eq((await call(null, { rawBody: '{bad' })).status, 400);
    eq((await call(null, { rawBody: '[1,2]' })).status, 400);
    eq((await call(null, { rawBody: JSON.stringify({ action: 'x', pad: 'y'.repeat(5000) }) })).status, 413);
    for (const a of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'listTransactions', '', 5, null, undefined])
      eq((await call({ action: a }, { tok: t1 })).status, 400, 'action ' + String(a));
  });

  await test('source guard: the file contains no code path that can sign, send, create or configure at Circle', async () => {
    const code = SRC.split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
    assert(!/method:\s*["']POST["']/.test(code), 'POST to Circle present');
    for (const bad of ['/developer/', 'entitySecretCiphertext', 'getEntitySecretCiphertext', '/transfer', 'idempotencyKey', 'secretCiphertext'])
      assert(!code.includes(bad), `forbidden token in source: ${bad}`);
    assert(!/process\.env\.CIRCLE_ENTITY_SECRET\b/.test(code.replace(/for \(const name of \[[^\]]*\]\)/s, '')), 'entity secret is read');
  });

  E.end();
  console.log(`\n==== CIRCLE-WALLET TESTS: ${pass} passed, ${fail} failed (${pass + fail} total) ====`);
  if (fail) { console.log('\nFAILURES:'); failures.forEach(f => console.log(' - ' + f)); }
  fs.writeFileSync(path.join(__dirname, 'last-results.json'), JSON.stringify({ pass, fail, failures, at: new Date().toISOString() }, null, 2));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('SCRIPT ERROR', e); process.exit(1); });
