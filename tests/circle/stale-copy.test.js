// The stale copy under website-upload must be a fail-closed stub: no Circle code, no network, always 503.
const fs = require('fs'), path = require('path');
const P = path.join(__dirname, '../../website-upload/netlify/functions/circle-wallet.js');
const src = fs.readFileSync(P, 'utf8'); let bad = 0;
const ok = (c, m) => { console.log((c ? '  ✅ ' : '  ❌ ') + m); if (!c) bad++; };
(async () => {
  let called = 0; global.fetch = async () => { called++; throw new Error('network must not be used'); };
  const { handler } = require(P);
  const cases = [{ httpMethod: 'POST', body: JSON.stringify({ action: 'sendUsdc', walletId: 'x', destinationAddress: '0x1', amount: '5' }) },
                 { httpMethod: 'POST', body: JSON.stringify({ action: 'listWallets' }) }, { httpMethod: 'GET' }, { httpMethod: 'OPTIONS' }, {}];
  for (const e of cases) { const r = await handler({ headers: {}, ...e }); ok(r.statusCode === 503 && !/wallet|circle/i.test(r.body.replace('Please update the app.', '')), `refuses ${e.httpMethod || 'empty'} ${(e.body || '').slice(0, 30)}`); }
  ok(called === 0, 'no outgoing network call');
  const code = src.split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
  ok(!/api\.circle\.com|CIRCLE_|entitySecret|process\.env|fetch\(|require\(/.test(code), 'no Circle code, secrets, env or network in the stub');
  process.exit(bad ? 1 : 0);
})();
