/** Run: node tests/reloadly-disabled.test.js
 *  Both reloadly.js copies must be identical, refuse every request with 503 and never touch the network. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let networkCalls = 0;
global.fetch = async () => { networkCalls++; throw new Error('network must not be touched'); };
process.env.RELOADLY_CLIENT_ID = 'test-id';
process.env.RELOADLY_CLIENT_SECRET = 'test-secret';

const FILES = ['netlify/functions/reloadly.js', 'website-upload/netlify/functions/reloadly.js'];
const post = (body) => ({ httpMethod: 'POST', headers: { origin: 'https://tchotchopay.com' }, body: JSON.stringify(body) });
const EVENTS = [
  post({ action: 'topup', operatorId: 1, amount: 5, phoneNumber: '50900000000', recipientCountry: 'HT' }),
  post({ action: 'balance', amount: 5 }),
  post({ action: 'operators', country: 'HT' }),
  post({ action: 'denominations', operatorId: 1 }),
  post({ action: 'unknown' }),
  post({}),
  { httpMethod: 'POST', headers: {}, body: '{not json' },
  { httpMethod: 'GET', headers: {} },
  { httpMethod: 'OPTIONS', headers: {} },
  {},
];

(async () => {
  const sources = FILES.map(p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')); // a missing copy fails the test
  assert.ok(sources[0] === sources[1], 'the two reloadly.js copies must be identical');
  for (const [i, p] of FILES.entries()) {
    const code = sources[i].split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
    assert.ok(!/reloadly\.com|RELOADLY_|process\.env|fetch\(|require\(/.test(code), `${p}: stub must hold no live code`);
    const { handler } = require(path.join(__dirname, '..', p));
    for (const event of EVENTS) {
      const r = await handler(event);
      assert.strictEqual(r.statusCode, 503, `${p}: ${event.httpMethod} ${event.body}`);
      assert.strictEqual(JSON.parse(r.body).code, 'TOPUP_DISABLED', p);
    }
    console.log('  ok  ' + p);
  }
  assert.strictEqual(networkCalls, 0, 'network was used');
  console.log('reloadly disabled: all passed');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
