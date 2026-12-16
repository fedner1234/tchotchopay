// Offline tests for the KYC polling code in website-upload/dashboard.html (real source is extracted and run in a vm).
// Run (repo root): node tests/persona-kyc/dashboard-kyc-poll.test.js   — no network, no browser.
// Tests the dashboard.html in THIS checkout (the PR version when run from the PR branch). DASHBOARD_HTML may override the path.
const fs = require('fs'), path = require('path'), vm = require('vm');
const htmlPath = process.env.DASHBOARD_HTML || path.resolve(__dirname, '../../website-upload/dashboard.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const blobSha = require('crypto').createHash('sha1').update(Buffer.concat([Buffer.from('blob ' + Buffer.byteLength(html) + '\0'), Buffer.from(html)])).digest('hex');
console.log('  testing ' + path.relative(process.cwd(), htmlPath) + '  (git blob ' + blobSha + ')');
const a = html.indexOf('function kycPollIsTerminal');
const refreshA = html.indexOf('async function refreshKYCStatus');
const b = html.indexOf('// ── Load profile');
if (a < 0 || refreshA < 0 || b < 0) throw new Error('could not locate KYC polling code in dashboard.html');
const code = html.slice(refreshA, b) + '\n' + html.slice(a, refreshA).replace(/^[\s\S]*?(?=function kycPollIsTerminal)/, '');
let pass = 0, fail = 0;
const eq = (x, y, m) => { if (x !== y) throw new Error(`${m || 'expected'}: got ${x}, want ${y}`); };
async function t(name, fn) { try { await fn(); console.log('  ✅', name); pass++; } catch (e) { console.log('  ❌', name, '\n     ', e.message); fail++; } }

// Run startKYCPolling against a scripted sequence of server responses; timers fire immediately.
async function runPolling(responses) {
  const calls = []; let loads = 0, i = 0; const timers = [];
  const ctx = {
    _kycInquiryId: 'inq_TESTTESTTEST1', sessionToken: 'tok', console,
    document: { getElementById: () => ({ style: {}, innerHTML: '', disabled: false }) },
    showToast() {}, loadProfile: async () => { loads++; },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    fetch: async (url, opts) => {
      calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
      const r = responses[Math.min(i++, responses.length - 1)];
      if (r.throw) throw new Error('network');
      return { ok: (r.http || 200) < 400, status: r.http || 200, json: async () => r.body };
    },
  };
  vm.createContext(ctx); vm.runInContext(code.replace(/\blet _kycInquiryId[^;]*;/, '') , ctx);
  ctx.startKYCPolling();
  let guard = 0; while (timers.length && guard++ < 60) { const fn = timers.shift(); await fn(); }
  return { polls: calls.length, loads, calls };
}

(async () => {
  await t('terminal-status helper: only approved and failed are final', async () => {
    const ctx = {}; vm.createContext(ctx); vm.runInContext(html.slice(a, html.indexOf('let _kycPollTimer', a)), ctx);
    const f = ctx.kycPollIsTerminal;
    for (const s of ['approved', 'failed']) eq(f(s), true, s);
    for (const s of ['completed', 'pending', 'needs_review', 'created', 'expired', 'declined', 'weird', '', null, undefined, 0, {}, ['approved']]) eq(f(s), false, String(s));
  });
  await t('completed does NOT stop polling (awaiting decision); stops when approved arrives', async () => {
    const r = await runPolling([{ body: { status: 'completed' } }, { body: { status: 'completed' } }, { body: { status: 'approved' } }]);
    eq(r.polls, 3); eq(r.loads, 1);
  });
  await t('pending keeps polling until the attempt cap (20), then stops by itself', async () => {
    const r = await runPolling([{ body: { status: 'pending' } }]); eq(r.polls, 20); eq(r.loads, 0);
  });
  await t('needs_review keeps polling (manual review can take a while)', async () => {
    const r = await runPolling([{ body: { status: 'needs_review' } }, { body: { status: 'needs_review' } }, { body: { status: 'approved' } }]);
    eq(r.polls, 3); eq(r.loads, 1);
  });
  await t('approved stops immediately and reloads the profile once', async () => {
    const r = await runPolling([{ body: { status: 'approved' } }]); eq(r.polls, 1); eq(r.loads, 1);
  });
  await t('failed stops immediately and reloads the profile once', async () => {
    const r = await runPolling([{ body: { status: 'failed' } }]); eq(r.polls, 1); eq(r.loads, 1);
  });
  await t('unexpected statuses / malformed bodies are handled safely: keep polling, never treated as final, no crash', async () => {
    const r = await runPolling([{ body: { status: 'weird' } }, { body: {} }, { body: { status: null } }, { throw: true }, { body: { status: 'approved' } }]);
    eq(r.polls, 5); eq(r.loads, 1);
  });
  await t('401/403 stop polling at once (expired session / inquiry not ours) and do not treat the body as final', async () => {
    for (const http of [401, 403]) { const r = await runPolling([{ http, body: { status: 'approved' } }]); eq(r.polls, 1, 'http ' + http); eq(r.loads, 0, 'http ' + http); }
  });
  await t('every poll sends the Authorization header and the action/inquiryId body', async () => {
    const r = await runPolling([{ body: { status: 'completed' } }, { body: { status: 'approved' } }]);
    for (const c of r.calls) { eq(c.headers.Authorization, 'Bearer tok'); eq(c.body.action, 'checkInquiry'); eq(c.body.inquiryId, 'inq_TESTTESTTEST1'); }
  });
  await t('source: no remaining place treats "completed" as final in dashboard.html', async () => {
    if (/status\s*===\s*'completed'/.test(html)) throw new Error("dashboard still tests status === 'completed'");
  });
  await t('source: every checkInquiry fetch sends the Authorization bearer header', async () => {
    const calls = html.match(/fetch\([^)]*persona-kyc[^)]*\{[\s\S]*?\}\s*\)/g) || [];
    const chk = calls.filter(c => /checkInquiry/.test(c));
    if (chk.length < 2) throw new Error('expected >=2 checkInquiry fetches, found ' + chk.length);
    for (const c of chk) if (!/Authorization'?\s*:\s*`Bearer \$\{sessionToken\}`/.test(c)) throw new Error('checkInquiry fetch without Authorization header');
  });
  console.log(`\n==== DASHBOARD KYC POLL TESTS: ${pass} passed, ${fail} failed (${pass + fail} total) ====`);
  process.exit(fail ? 1 : 0);
})();
