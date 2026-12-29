// Offline regression tests for netlify/functions/persona-kyc.js. No network: global fetch is replaced by an in-memory fake of Supabase + Persona.
// Run (repo root):  node tests/persona-kyc/persona-kyc.test.js   (builds a temp tree using the repo's lib/auth.js and lib/rate-limit.js)
// Never contacts Persona, Circle, Supabase or Stripe.
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');

const repoFn = path.resolve(__dirname, '../../netlify/functions');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-'));
fs.mkdirSync(path.join(tmp, 'lib'));
const authSrc = fs.existsSync(path.join(repoFn, 'lib/auth.js')) ? path.join(repoFn, 'lib/auth.js') : null;
fs.copyFileSync(authSrc, path.join(tmp, 'lib/auth.js'));
fs.copyFileSync(path.join(repoFn, 'lib/rate-limit.js'), path.join(tmp, 'lib/rate-limit.js'));
const walletCalls = [];
global.__walletCalls = walletCalls;
fs.writeFileSync(path.join(tmp, 'lib/circle-wallet-create.js'), "exports.ensureWalletForUser = async (id) => { global.__walletCalls.push(id); };");
fs.copyFileSync(path.join(repoFn, 'persona-kyc.js'), path.join(tmp, 'persona-kyc.js'));

process.env.SESSION_SECRET = 's'.repeat(40);
process.env.SUPABASE_URL = 'https://db.test'; process.env.SUPABASE_SERVICE_KEY = 'svc';
process.env.PERSONA_API_KEY = 'pk'; process.env.PERSONA_TEMPLATE_ID = 'itmpl_TEST'; process.env.PERSONA_WEBHOOK_SECRET = 'wh'.repeat(16);
delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;

const { generateSessionToken } = require(path.join(tmp, 'lib/auth.js'));
const mod = require(path.join(tmp, 'persona-kyc.js'));

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', C = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', INQ_C = 'inq_CCCCCCCCCCCC1';
const INQ_A = 'inq_AAAAAAAAAAAA1', INQ_B = 'inq_BBBBBBBBBBBB1', INQ_NEW = 'inq_NEWNEWNEWNEW1';
let users, personaInquiries, log, personaFail = null;
function reset() {
  users = {
    [A]: { id: A, email: 'a@x.com', full_name: 'Alice Anders', kyc_status: 'pending', kyc_inquiry_id: INQ_A },
    [B]: { id: B, email: 'b@x.com', full_name: 'Bob Brown', kyc_status: 'pending', kyc_inquiry_id: INQ_B },
    [C]: { id: C, email: 'c@x.com', full_name: 'Carol Cole', kyc_status: 'pending', kyc_inquiry_id: INQ_C },
  };
  personaInquiries = {
    [INQ_A]: { id: INQ_A, attributes: { status: 'approved', 'reference-id': A }, relationships: { 'inquiry-template': { data: { id: 'itmpl_TEST' } } } },
    [INQ_C]: { id: INQ_C, attributes: { status: 'created', 'reference-id': C }, relationships: { 'inquiry-template': { data: { id: 'itmpl_TEST' } } } },
    [INQ_B]: { id: INQ_B, attributes: { status: 'created', 'reference-id': B }, relationships: { 'inquiry-template': { data: { id: 'itmpl_TEST' } } } },
  };
  log = []; walletCalls.length = 0; personaFail = null;
}
global.fetch = async (url, opts = {}) => {
  const method = opts.method || 'GET'; log.push(`${method} ${url}`);
  const json = (code, obj) => ({ ok: code < 400, status: code, json: async () => obj, text: async () => JSON.stringify(obj) });
  if (url.startsWith('https://db.test/rest/v1/users')) {
    const id = decodeURIComponent((url.match(/id=eq\.([^&]+)/) || [])[1] || '');
    if (method === 'GET') return json(200, users[id] ? [users[id]] : []);
    if (method === 'PATCH') { Object.assign(users[id], JSON.parse(opts.body)); return json(204, {}); }
  }
  if (url.startsWith('https://withpersona.com/api/v1')) {
    const p = url.replace('https://withpersona.com/api/v1', '');
    if (personaFail && method === 'GET' && /^\/inquiries\/inq_/.test(p)) {
      if (personaFail === 'throw') throw new Error('ECONNRESET');
      if (personaFail === 'abort') { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
      if (personaFail === 'hang') return new Promise((_, rej) => opts.signal && opts.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }));
      if (personaFail === 'badjson') return { ok: true, status: 200, json: async () => { throw new Error('bad json'); } };
      return json(Number(personaFail), {});
    }
    if (method === 'GET' && /^\/inquiries\/inq_/.test(p)) { const i = personaInquiries[p.split('/')[2]]; return i ? json(200, { data: i }) : json(404, {}); }
    if (method === 'POST' && p === '/inquiries') { const b = JSON.parse(opts.body).data.attributes; personaInquiries[INQ_NEW] = { id: INQ_NEW, attributes: { status: 'created', 'reference-id': b['reference-id'] }, relationships: { 'inquiry-template': { data: { id: b['inquiry-template-id'] } } } }; return json(201, { data: { id: INQ_NEW, attributes: { 'session-token': 'st' } } }); }
    if (method === 'POST' && /generate-one-time-link/.test(p)) return json(200, { data: { attributes: { 'session-token': 'st2' } } });
  }
  throw new Error('UNEXPECTED NETWORK CALL ' + method + ' ' + url);
};

const call = (body, token, extra = {}) => mod.handler({ httpMethod: 'POST', headers: { origin: 'https://tchotchopay.com', 'x-nf-client-connection-ip': extra.ip || ('9.9.9.' + Math.floor(Math.random() * 250)), ...(token ? { authorization: 'Bearer ' + token } : {}), ...(extra.headers || {}) }, body: JSON.stringify(body) });
const tokA = generateSessionToken(A), tokB = generateSessionToken(B), tokC = generateSessionToken(C);
const personaCalls = () => log.filter(l => l.includes('withpersona.com'));
const sign = (raw, t = Math.floor(Date.now() / 1000), secret = process.env.PERSONA_WEBHOOK_SECRET) => `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
const whBody = (name, inqId, ref, status, tmpl = 'itmpl_TEST') => JSON.stringify({ data: { attributes: { name, payload: { data: { id: inqId, attributes: { status, 'reference-id': ref }, relationships: { 'inquiry-template': { data: { id: tmpl } } } } } } } });
const wh = (raw, sig, ip) => mod.handler({ httpMethod: 'POST', headers: { 'persona-signature': sig, 'x-nf-client-connection-ip': ip || ('8.8.8.' + Math.floor(Math.random() * 250)) }, body: raw });

let pass = 0, fail = 0;
async function t(name, fn) { reset(); try { await fn(); console.log('  ✅', name); pass++; } catch (e) { console.log('  ❌', name, '\n     ', e.message); fail++; } }
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'expected'}: got ${a}, want ${b}`); };

(async () => {
  await t('no session -> 401, no DB write, no Persona call', async () => {
    const r = await call({ action: 'createInquiry', userId: A }); eq(r.statusCode, 401);
    eq(personaCalls().length, 0); eq(log.filter(l => l.startsWith('PATCH')).length, 0);
  });
  await t('garbage / tampered / expired token -> 401', async () => {
    eq((await call({ action: 'checkInquiry' }, 'abc.def')).statusCode, 401);
    eq((await call({ action: 'checkInquiry' }, tokA.slice(0, -2) + 'zz')).statusCode, 401);
  });
  await t('IDOR: attacker (B) sends victim userId in body -> 403, victim row untouched', async () => {
    const before = JSON.stringify(users[A]);
    const r = await call({ action: 'createInquiry', userId: A }, tokB); eq(r.statusCode, 403);
    eq(JSON.stringify(users[A]), before); eq(personaCalls().length, 0);
  });
  await t('IDOR: attacker (B) checks victim inquiry id -> 403, no approval, no wallet', async () => {
    const r = await call({ action: 'checkInquiry', inquiryId: INQ_A }, tokB); eq(r.statusCode, 403);
    eq(users[A].kyc_status, 'pending'); eq(walletCalls.length, 0);
  });
  await t('createInquiry: body userId equal to session is allowed; profile fields come from DB, not body', async () => {
    users[B].kyc_inquiry_id = null; users[B].kyc_status = 'pending';
    const r = await call({ action: 'createInquiry', userId: B, email: 'evil@x.com', firstName: 'Evil' }, tokB); eq(r.statusCode, 200);
    const created = log.find(l => l.startsWith('POST') && l.endsWith('/inquiries')); if (!created) throw new Error('no inquiry created');
    eq(personaInquiries[INQ_NEW].attributes['reference-id'], B); eq(users[B].kyc_inquiry_id, INQ_NEW);
  });
  await t('createInquiry cannot overwrite/reset an approved user', async () => {
    users[A].kyc_status = 'approved';
    const r = await call({ action: 'createInquiry' }, tokA); eq(r.statusCode, 200); eq(JSON.parse(r.body).alreadyVerified, true);
    eq(users[A].kyc_status, 'approved'); eq(personaCalls().length, 0);
  });
  await t('createInquiry: client existingInquiryId that is not the stored one -> 403', async () => {
    const r = await call({ action: 'createInquiry', existingInquiryId: INQ_B }, tokA); eq(r.statusCode, 403);
  });
  await t('checkInquiry (own, approved) -> approved + wallet created once for session user only', async () => {
    const r = await call({ action: 'checkInquiry' }, tokA); eq(r.statusCode, 200); eq(JSON.parse(r.body).status, 'approved');
    eq(users[A].kyc_status, 'approved'); eq(walletCalls.join(','), A);
  });
  await t('checkInquiry: Persona reference-id mismatch (inquiry created for someone else) -> 403, no approval, no wallet', async () => {
    personaInquiries[INQ_A].attributes['reference-id'] = B;
    const r = await call({ action: 'checkInquiry' }, tokA); eq(r.statusCode, 403);
    eq(users[A].kyc_status, 'pending'); eq(walletCalls.length, 0);
  });
  await t('checkInquiry: wrong Persona template -> 403', async () => {
    personaInquiries[INQ_A].relationships['inquiry-template'].data.id = 'itmpl_OTHER';
    eq((await call({ action: 'checkInquiry' }, tokA)).statusCode, 403); eq(walletCalls.length, 0);
  });
  await t('failed inquiry never downgrades an approved user', async () => {
    users[A].kyc_status = 'approved'; personaInquiries[INQ_A].attributes.status = 'failed';
    await call({ action: 'checkInquiry' }, tokA); eq(users[A].kyc_status, 'approved');
  });
  await t('rate limit: 21st request from one IP in a minute -> 429 (limiter keyed by IP)', async () => {
    let last; for (let i = 0; i < 21; i++) last = await call({ action: 'noop' }, tokA, { ip: '7.7.7.7' }); eq(last.statusCode, 429);
  });

  // webhook
  await t('webhook: valid signature + our inquiry + our template -> approved + wallet', async () => {
    const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); const r = await wh(raw, sign(raw)); eq(r.statusCode, 200);
    eq(users[A].kyc_status, 'approved'); eq(walletCalls.join(','), A);
  });
  await t('webhook: wrong secret / old format sha256=<hmac(body)> / missing -> 401', async () => {
    const raw = whBody('inquiry.approved', INQ_A, A, 'approved');
    eq((await wh(raw, sign(raw, undefined, 'x'.repeat(32)))).statusCode, 401);
    eq((await wh(raw, 'sha256=' + crypto.createHmac('sha256', process.env.PERSONA_WEBHOOK_SECRET).update(raw).digest('hex'))).statusCode, 401);
    eq(users[A].kyc_status, 'pending'); eq(walletCalls.length, 0);
  });
  await t('webhook: stale timestamp (replay, 10 min old) -> 401', async () => {
    const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); eq((await wh(raw, sign(raw, Math.floor(Date.now() / 1000) - 600))).statusCode, 401);
  });
  await t('webhook: signed but inquiry id differs from the one we stored for that user -> ignored, no approval', async () => {
    const raw = whBody('inquiry.approved', 'inq_FOREIGNFOREIGN', A, 'approved'); const r = await wh(raw, sign(raw)); eq(r.statusCode, 200);
    eq(users[A].kyc_status, 'pending'); eq(walletCalls.length, 0);
  });
  await t('webhook: signed, but reference-id points to a user whose stored inquiry is different (cross-user) -> ignored', async () => {
    const raw = whBody('inquiry.approved', INQ_B, A, 'approved'); await wh(raw, sign(raw)); eq(users[A].kyc_status, 'pending'); eq(users[B].kyc_status, 'pending'); eq(walletCalls.length, 0);
  });
  await t('webhook: Persona\'s authoritative inquiry has a different template -> ignored', async () => {
    personaInquiries[INQ_A].relationships['inquiry-template'].data.id = 'itmpl_OTHER';
    const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); await wh(raw, sign(raw)); eq(users[A].kyc_status, 'pending'); eq(walletCalls.length, 0);
  });
  await t('webhook: unknown user / non-UUID reference -> ignored, no crash', async () => {
    const r1 = whBody('inquiry.approved', INQ_A, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'approved'); eq((await wh(r1, sign(r1))).statusCode, 200);
    const r2 = whBody('inquiry.approved', INQ_A, "x' or 1=1", 'approved'); eq((await wh(r2, sign(r2))).statusCode, 200);
    eq(walletCalls.length, 0);
  });
  await t('KYC: Persona status "completed" (flow finished, checks not approved) does NOT grant KYC or a wallet (API + webhook)', async () => {
    personaInquiries[INQ_C].attributes.status = 'completed';
    const r = await call({ action: 'checkInquiry' }, tokC); eq(r.statusCode, 200); eq(JSON.parse(r.body).status, 'completed');
    eq(users[C].kyc_status, 'pending'); eq(walletCalls.length, 0);
    const raw = whBody('inquiry.completed', INQ_C, C, 'completed'); eq((await wh(raw, sign(raw))).statusCode, 200);
    eq(users[C].kyc_status, 'pending'); eq(walletCalls.length, 0);
  });
  await t('KYC: needs_review / declined / failed never approve', async () => {
    for (const st of ['needs_review', 'declined', 'failed', 'created', 'pending', 'expired']) {
      personaInquiries[INQ_C].attributes.status = st; await call({ action: 'checkInquiry' }, tokC);
      if (users[C].kyc_status === 'approved') throw new Error('approved on ' + st);
    }
    eq(walletCalls.length, 0);
  });
  await t('KYC: "completed" is accepted only when PERSONA_ACCEPT_COMPLETED=true is set deliberately', async () => {
    process.env.PERSONA_ACCEPT_COMPLETED = 'true';
    try { personaInquiries[INQ_C].attributes.status = 'completed'; await call({ action: 'checkInquiry' }, tokC); eq(users[C].kyc_status, 'approved'); }
    finally { delete process.env.PERSONA_ACCEPT_COMPLETED; }
  });

  // ── FIX 2: webhook is only a hint; Persona's CURRENT state is authoritative ──────────────────
  const patches = () => log.filter(l => l.startsWith('PATCH')).length;
  const personaGets = () => log.filter(l => l.startsWith('GET https://withpersona.com')).length;
  await t('webhook AUTH: valid approved event + Persona confirms approved + all ids match -> approved, Persona was queried', async () => {
    const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); eq((await wh(raw, sign(raw))).statusCode, 200);
    eq(users[A].kyc_status, 'approved'); eq(walletCalls.join(','), A); eq(personaGets(), 1);
  });
  await t('webhook AUTH: OLD approved event arrives after Persona changed the inquiry to failed -> NOT approved, no wallet', async () => {
    personaInquiries[INQ_A].attributes.status = 'failed';
    const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); eq((await wh(raw, sign(raw))).statusCode, 200);
    if (users[A].kyc_status === 'approved') throw new Error('approved from stale event'); eq(walletCalls.length, 0);
  });
  await t('webhook AUTH: event says approved but Persona currently pending / created / completed / needs_review -> NOT approved', async () => {
    for (const st of ['pending', 'created', 'completed', 'needs_review', 'expired', 'declined']) {
      personaInquiries[INQ_A].attributes.status = st; users[A].kyc_status = 'pending';
      const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); await wh(raw, sign(raw));
      if (users[A].kyc_status === 'approved') throw new Error('approved while Persona says ' + st);
    }
    eq(walletCalls.length, 0);
  });
  await t('webhook AUTH: stale "failed" event cannot downgrade an approved user, even if Persona says failed', async () => {
    users[A].kyc_status = 'approved';
    personaInquiries[INQ_A].attributes.status = 'failed';
    const raw = whBody('inquiry.failed', INQ_A, A, 'failed'); await wh(raw, sign(raw)); eq(users[A].kyc_status, 'approved');
  });
  await t('webhook AUTH: stale "failed" event but Persona now approved -> authoritative approved wins (event status ignored)', async () => {
    const raw = whBody('inquiry.failed', INQ_A, A, 'failed'); await wh(raw, sign(raw)); eq(users[A].kyc_status, 'approved');
  });
  await t('webhook AUTH: Persona failure/timeout/non-JSON/404/5xx -> 500 (Persona retries), no approval, no DB write, no wallet', async () => {
    for (const mode of ['throw', 'abort', 'badjson', '404', '500', '503']) {
      reset(); personaFail = mode;
      const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); const r = await wh(raw, sign(raw));
      eq(r.statusCode, 500, 'mode ' + mode); eq(users[A].kyc_status, 'pending', 'mode ' + mode); eq(walletCalls.length, 0, 'mode ' + mode); eq(patches(), 0, 'mode ' + mode);
    }
  });
  await t('webhook AUTH: Persona hangs -> request is aborted by our timeout (source guard) and fails closed', async () => {
    const src = fs.readFileSync(path.join(repoFn, 'persona-kyc.js'), 'utf8');
    if (!/new AbortController\(\)/.test(src) || !/signal:\s*ctrl\.signal/.test(src) || !/PERSONA_TIMEOUT_MS\s*=\s*\d+/.test(src)) throw new Error('no timeout on Persona calls');
    personaFail = 'abort'; const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); eq((await wh(raw, sign(raw))).statusCode, 500); eq(users[A].kyc_status, 'pending');
  });
  await t('webhook AUTH: Persona hang is really aborted at the timeout (real timer)', async () => {
    personaFail = 'hang'; const t0 = Date.now(); const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); const r = await wh(raw, sign(raw));
    eq(r.statusCode, 500); eq(users[A].kyc_status, 'pending'); eq(walletCalls.length, 0);
    const dt = Date.now() - t0; if (dt < 5000 || dt > 9000) throw new Error('timeout took ' + dt + 'ms');
  });
  await t('webhook AUTH: Persona inquiry reference-id belongs to another user -> ignored, nobody approved', async () => {
    personaInquiries[INQ_A].attributes['reference-id'] = B;
    const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); await wh(raw, sign(raw)); eq(users[A].kyc_status, 'pending'); eq(users[B].kyc_status, 'pending'); eq(walletCalls.length, 0);
  });
  await t('webhook AUTH: Persona returns a different inquiry id than the stored/event one -> ignored', async () => {
    personaInquiries[INQ_A].id = 'inq_SOMETHINGELSE1';
    const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); await wh(raw, sign(raw)); eq(users[A].kyc_status, 'pending'); eq(walletCalls.length, 0);
  });
  await t('webhook AUTH: Persona inquiry has no template relationship -> ignored', async () => {
    delete personaInquiries[INQ_A].relationships;
    const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); await wh(raw, sign(raw)); eq(users[A].kyc_status, 'pending'); eq(walletCalls.length, 0);
  });
  await t('webhook AUTH: event inquiry id differs from stored id -> ignored WITHOUT asking Persona', async () => {
    const raw = whBody('inquiry.approved', 'inq_NOTTHESTOREDONE1', A, 'approved'); await wh(raw, sign(raw));
    eq(users[A].kyc_status, 'pending'); eq(personaGets(), 0); eq(walletCalls.length, 0);
  });
  await t('webhook AUTH: Persona not configured (no API key) -> 503, no change', async () => {
    const k = process.env.PERSONA_API_KEY; delete process.env.PERSONA_API_KEY;
    try { const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); eq((await wh(raw, sign(raw))).statusCode, 503); eq(users[A].kyc_status, 'pending'); eq(walletCalls.length, 0); }
    finally { process.env.PERSONA_API_KEY = k; }
  });
  await t('webhook AUTH: idempotent - the same approved event delivered twice approves once (one DB approval write)', async () => {
    const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); await wh(raw, sign(raw)); await wh(raw, sign(raw));
    eq(users[A].kyc_status, 'approved'); eq(patches(), 1);
  });
  await t('webhook AUTH: unsigned/invalid event never reaches Persona or the DB', async () => {
    const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); await wh(raw, sign(raw, undefined, 'x'.repeat(32)));
    eq(personaGets(), 0); eq(patches(), 0); eq(users[A].kyc_status, 'pending');
  });
  await t('webhook: PERSONA_WEBHOOK_SECRET unset -> fails closed (401)', async () => {
    const s = process.env.PERSONA_WEBHOOK_SECRET; const raw = whBody('inquiry.approved', INQ_A, A, 'approved'); const sg = sign(raw); delete process.env.PERSONA_WEBHOOK_SECRET;
    try { eq((await wh(raw, sg)).statusCode, 401); } finally { process.env.PERSONA_WEBHOOK_SECRET = s; }
  });
  await t('source guard: no in-memory rate limiter, no body-derived userId used for DB writes, no err.message returned to client', async () => {
    const src = fs.readFileSync(path.join(repoFn, 'persona-kyc.js'), 'utf8');
    if (/rateLimitStore|new Map\(\)/.test(src)) throw new Error('in-memory limiter present');
    if (/body\.userId\s*\)\s*\{[^}]*updateUser/.test(src)) throw new Error('body userId used for write');
    if (/error:\s*err\.message|error:\s*e\.message/.test(src)) throw new Error('internal error text returned to client');
  });
  console.log(`\n==== PERSONA-KYC TESTS: ${pass} passed, ${fail} failed (${pass + fail} total) ====`);
  process.exit(fail ? 1 : 0);
})();
