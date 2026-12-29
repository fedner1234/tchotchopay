/** Run: node tests/deposits-disabled.test.js
 *  deposit.js, add-funds.js and stripe-payment.js must refuse every request with 503, without reading it and
 *  without any network use.
 *  Also runs the real dashboard payment code against that answer, with a fake page and a fake Stripe.
 *  Limits: this checks these three files only. It does not cover other payment functions, old Netlify deploys,
 *  or the mobile app's screens, and blocking the common network routes is not full isolation. */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');

let finished = false;
process.on('exit', () => { if (!finished) { process.exitCode = 1; console.log('FAIL the run stopped before every test finished'); } });

// Settings that would let the old code work, so only the stub can explain a refusal.
Object.assign(process.env, { STRIPE_SECRET_KEY: 'fake-stripe', SESSION_SECRET: 'fake-session', SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_SERVICE_KEY: 'fake-db' });
const payload = Buffer.from(JSON.stringify({ userId: 'u1', exp: Date.now() + 600000 })).toString('base64');
const session = `Bearer ${payload}.${crypto.createHmac('sha256', 'fake-session').update(payload).digest('hex')}`;

let network = [];
const block = (obj, name, label) => { obj[name] = function () { network.push(label); throw new Error(`network blocked: ${label}`); }; };
global.fetch = async (url) => { network.push(`fetch ${url}`); throw new Error('network blocked: fetch'); };
block(require('net').Socket.prototype, 'connect', 'socket');
block(require('tls'), 'connect', 'tls');
block(require('http2'), 'connect', 'http2');
for (const m of ['http', 'https']) for (const n of ['request', 'get']) block(require(m), n, `${m}.${n}`);
block(require('dgram'), 'createSocket', 'udp');
block(require('worker_threads'), 'Worker', 'worker thread');
for (const n of ['spawn', 'spawnSync', 'exec', 'execFile', 'fork']) block(require('child_process'), n, `child_process.${n}`);
for (const n of ['WebSocket', 'EventSource']) Object.defineProperty(global, n, { value: function () { network.push(n); throw new Error(`network blocked: ${n}`); } });
block(require('dns'), 'Resolver', 'dns.Resolver');
block(require('dns').promises, 'Resolver', 'dns.promises.Resolver');
for (const n of ['lookup', 'resolve', 'resolve4']) { block(require('dns'), n, `dns.${n}`); block(require('dns').promises, n, `dns.promises.${n}`); }

const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const load = (name) => require(path.join(root, 'netlify/functions', `${name}.js`)).handler;

// For each endpoint: requests the old code accepted and turned into a card payment, plus bad ones.
const PAYMENTS = {
  deposit: ['{"amount":50}', '{"amount":2000}'],
  'add-funds': ['{"amount":50,"currency":"usd"}', '{"amount":5000}'],
  'stripe-payment': ['{"amount":20,"carrier":"digicel","phoneNumber":"50912345678"}', '{"amount":100,"carrier":"natcom","phoneNumber":"50912345678"}'],
};
const BAD_BODIES = ['{bad', '', undefined, null, '[]', 'null', '{"amount":-1}', '{"amount":"50","DEPOSITS_ENABLED":true}', 'x'.repeat(5000)];
const METHODS = ['POST', 'GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT', 'post', '', undefined];
const signedIn = { authorization: session, origin: 'https://tchotchopay.com' };
const HEADERS = {
  'no headers': {},
  'no headers object': undefined,
  'a bad session': { authorization: 'Bearer nope' },
  'another website': { ...signedIn, origin: 'https://evil.test' },
  'a method override': { ...signedIn, 'x-http-method-override': 'POST' },
  'made-up switches': { ...signedIn, 'x-admin-secret': 'x', 'x-enable-deposits': 'true', cookie: 'deposits=on' },
  'a webhook signature': { ...signedIn, 'stripe-signature': 't=1,v1=x' },
};
async function refuses(name, request) {
  const read = [];
  const spy = (target) => new Proxy(target, {
    get(o, k) { read.push(String(k)); return o[k]; },
    has(o, k) { read.push(String(k)); return k in o; },
    ownKeys(o) { read.push('keys'); return Reflect.ownKeys(o); },
  });
  const r = await load(name)(spy(request), spy({}));
  const answer = JSON.parse(r.body);
  assert.strictEqual(r.statusCode, 503);
  assert.strictEqual(answer.code, 'DEPOSITS_TEMPORARILY_DISABLED');
  assert.deepStrictEqual(Object.keys(answer).sort(), ['code', 'error']); // nothing a page could use to pay
  assert.deepStrictEqual(read, [], 'the request must not be read');
}
const short = (body) => (typeof body === 'string' && body.length > 60 ? `${body.slice(0, 20)}... (${body.length} characters)` : String(body));
for (const [name, payments] of Object.entries(PAYMENTS)) {
  for (const httpMethod of METHODS) t(`${name}: ${httpMethod === undefined ? 'no method' : `method "${httpMethod}"`}`, () => refuses(name, { httpMethod, headers: signedIn, body: payments[0] }));
  for (const body of [...payments, ...BAD_BODIES]) t(`${name}: body ${short(body)}`, () => refuses(name, { httpMethod: 'POST', headers: signedIn, body }));
  for (const [label, headers] of Object.entries(HEADERS)) t(`${name}: ${label}`, () => refuses(name, { httpMethod: 'POST', headers, body: payments[0] }));
  // Checks the network only, whatever the answer is. The old code fails here by trying to create a card payment.
  payments.forEach((body, i) => t(`${name}: real payment request ${i + 1} reaches nothing (network check only)`, async () => {
    // Its own visitor address each time: the old deposit.js blocked repeat visitors before reaching Stripe.
    await load(name)({ httpMethod: 'POST', headers: { ...signedIn, 'x-nf-client-connection-ip': `10.9.${i}.1` }, body });
  }));
  t(`${name}: the message says nothing was charged or added`, async () => {
    const { error } = JSON.parse((await load(name)({})).body);
    assert.match(error, /not charged/);
    assert.match(error, /no money was added/);
  });
  t(`${name}: the file holds no live code (reads the source)`, async () => {
    const code = fs.readFileSync(path.join(root, 'netlify/functions', `${name}.js`), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/stripe|supabase|process|global|fetch|require|import|event|=>[^(]*\{\s*$/i.test(code.replace('exports.handler = async () => ({', '')));
    assert.match(code.trim(), /^exports\.handler = async \(\) => \(\{[\s\S]*\}\);$/);
  });
}

t('dashboard: the real payment code shows the message, never confirms a card and never claims success', async () => {
  const html = fs.readFileSync(path.join(root, 'website-upload/dashboard.html'), 'utf8');
  const source = html.match(/^ {2}async function submitDeposit\(\) \{[\s\S]*?^ {2}\}$/m)[0];
  const el = {};
  const seen = { url: null, confirmed: 0, toasts: [], closed: 0 };
  const page = {
    document: { getElementById: (id) => (el[id] = el[id] || { style: {}, value: id === 'deposit-amount' ? '50' : '' }) },
    sessionToken: 'fake', cardElement: {}, setTimeout: () => {}, loadProfile: () => {}, parseFloat, JSON, Error,
    showToast: (m) => seen.toasts.push(m), closeFundModal: () => { seen.closed++; },
    stripeInstance: { confirmCardPayment: async () => { seen.confirmed++; return { paymentIntent: { status: 'succeeded' } }; } },
    fetch: async (url, o) => {
      seen.url = url;
      const r = await load('deposit')({ httpMethod: o.method, headers: o.headers, body: o.body });
      return { ok: r.statusCode < 300, status: r.statusCode, json: async () => JSON.parse(r.body) };
    },
  };
  vm.runInNewContext(`${source}; globalThis.run = submitDeposit;`, page);
  await page.run();
  assert.strictEqual(seen.url, '/.netlify/functions/deposit');
  assert.deepStrictEqual([seen.confirmed, seen.toasts, seen.closed], [0, [], 0]);
  assert.match(el['deposit-error'].textContent, /^Deposits are temporarily unavailable/);
  assert.strictEqual(el['deposit-error'].style.display, 'block');
});

(async () => {
  let passed = 0, failed = 0, timedOut = 0;
  for (const [name, fn] of tests) {
    network = [];
    let timer;
    try {
      await Promise.race([fn(), new Promise((_, no) => { timer = setTimeout(() => { timedOut++; no(new Error('did not finish within 5 seconds')); }, 5000); })]);
      await new Promise((done) => { setTimeout(done, 2); });
      assert.deepStrictEqual(network, [], `used the network: ${network.join(', ')}`);
      passed++;
    } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${String((e && e.message) || e).split('\n')[0]}`); }
    clearTimeout(timer);
  }
  console.log(`deposits disabled: ${tests.length} tests, ${passed} passed, ${failed} failed, ${timedOut} timed out, ${tests.length - passed - failed} not run`);
  finished = true;
  process.exit(failed ? 1 : 0);
})();
