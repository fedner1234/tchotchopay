/** Run: node tests/wallet-pay-disabled.test.js
 *  wallet-pay must refuse every request before auth, DB or RPC. */
const assert = require('assert');
const path = require('path');
let fetchCalls = 0;
global.fetch = async () => { fetchCalls++; throw new Error('network must not be touched'); };
process.env.SESSION_SECRET = 's'; process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_KEY = 'k';
(async () => {
  for (const p of ['netlify/functions/wallet-pay.js', 'website-upload/netlify/functions/wallet-pay.js']) {
    const f = path.join(__dirname, '..', p);
    if (!require('fs').existsSync(f)) continue;
    const { handler } = require(f);
    for (const body of [{}, { sessionToken: 'x', amountUSDC: 1 }]) {
      const r = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify(body) });
      assert.strictEqual(r.statusCode, 503, p);
      assert.ok(/not changed/i.test(r.body));
    }
    const o = await handler({ httpMethod: 'OPTIONS', headers: {} });
    assert.strictEqual(o.statusCode, 200);
    console.log('  ok  ' + p);
  }
  assert.strictEqual(fetchCalls, 0);
  console.log('wallet-pay disabled: all passed');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
