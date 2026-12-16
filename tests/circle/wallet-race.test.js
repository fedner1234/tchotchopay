// Offline tests (fake Supabase + fake Circle, no network): concurrent ensureWalletForUser must never misreport or silently orphan.
// Run (repo root): node tests/circle/wallet-race.test.js
const path = require('path');
process.env.SUPABASE_URL = 'https://db.test'; process.env.SUPABASE_SERVICE_KEY = 'svc'; process.env.CIRCLE_API_KEY = 'k'; process.env.CIRCLE_ENTITY_SECRET = 'ab'.repeat(32);
const { generateKeyPairSync } = require('crypto');
const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' });
const mod = require(path.resolve(__dirname, '../../netlify/functions/lib/circle-wallet-create.js'));
const U = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', V = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
let row, circleCreates, keys, circleDedupes, patchFails, orphanLogs;
const byKey = {};
global.fetch = async (url, o = {}) => {
  const j = (c, b) => ({ ok: c < 400, status: c, json: async () => b, text: async () => JSON.stringify(b) });
  await new Promise(r => setTimeout(r, 5));
  if (url.includes('/config/entity/publicKey')) return j(200, { data: { publicKey: pem } });
  if (url.includes('/developer/wallets')) {
    const b = JSON.parse(o.body); keys.push(b.idempotencyKey);
    if (circleDedupes && byKey[b.idempotencyKey]) return j(200, { data: { wallets: [byKey[b.idempotencyKey]] } });
    circleCreates++; const w = { id: 'w' + circleCreates, walletSetId: 's', address: '0x' + circleCreates, blockchain: 'ARC' }; byKey[b.idempotencyKey] = w; return j(201, { data: { wallets: [w] } });
  }
  if (url.startsWith('https://db.test')) {
    if (!o.method) return j(200, [row]);
    if (patchFails) return j(500, {});
    if (row.circle_wallet_id == null) { Object.assign(row, JSON.parse(o.body)); return j(200, [row]); }
    return j(200, []);                       // 0 rows matched (PostgREST with return=representation)
  }
  throw new Error('UNEXPECTED NETWORK CALL ' + url);
};
const origErr = console.error; console.error = (...a) => { if (String(a[0]).includes('ORPHAN_WALLET')) orphanLogs++; };
let pass = 0, fail = 0;
async function t(name, fn) {
  row = { id: U, kyc_status: 'approved', circle_wallet_id: null, wallet_address: null };
  circleCreates = 0; keys = []; circleDedupes = false; patchFails = false; orphanLogs = 0; for (const k in byKey) delete byKey[k];
  try { await fn(); console.log('  ✅', name); pass++; } catch (e) { console.log('  ❌', name, '\n     ', e.message); fail++; }
}
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'expected'}: got ${a}, want ${b}`); };
(async () => {
  await t('idempotency key is deterministic per user, UUID-shaped, and differs between users', async () => {
    const k1 = mod.walletIdempotencyKey(U), k2 = mod.walletIdempotencyKey(U), k3 = mod.walletIdempotencyKey(V);
    eq(k1, k2); if (k1 === k3) throw new Error('same key for different users');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/.test(k1)) throw new Error('not UUID-shaped: ' + k1);
  });
  await t('concurrent calls send the SAME idempotency key to Circle', async () => {
    await Promise.all([mod.ensureWalletForUser(U), mod.ensureWalletForUser(U)]); eq(new Set(keys).size, 1);
  });
  await t('Circle dedupes on the key: 1 wallet, exactly one {created:true}, no orphan, stored wallet is that one', async () => {
    circleDedupes = true;
    const res = await Promise.all([mod.ensureWalletForUser(U), mod.ensureWalletForUser(U)]);
    eq(circleCreates, 1); eq(res.filter(r => r.created).length, 1); eq(orphanLogs, 0); eq(row.circle_wallet_id, 'w1');
  });
  await t('Circle does NOT dedupe: loser is NOT reported as created and the orphan is flagged loudly', async () => {
    const res = await Promise.all([mod.ensureWalletForUser(U), mod.ensureWalletForUser(U)]);
    eq(res.filter(r => r.created).length, 1, 'created count'); eq(row.circle_wallet_id, 'w1');
    const loser = res.find(r => !r.created); eq(loser.reason, 'lost_race_orphan'); eq(orphanLogs, 1);
  });
  await t('already has a wallet -> no Circle call', async () => {
    row.circle_wallet_id = 'w0'; const r = await mod.ensureWalletForUser(U); eq(r.reason, 'already_has_wallet'); eq(circleCreates, 0);
  });
  await t('KYC not approved (pending/completed/failed) -> no wallet, no Circle call', async () => {
    for (const s of ['pending', 'completed', 'failed', null]) { row.kyc_status = s; const r = await mod.ensureWalletForUser(U); eq(r.created, false); eq(r.reason, 'kyc_not_approved'); }
    eq(circleCreates, 0);
  });
  await t('DB write failure after Circle succeeded -> throws (caller logs); retry reuses the same key so Circle can return the same wallet', async () => {
    circleDedupes = true; patchFails = true;
    let threw = false; try { await mod.ensureWalletForUser(U); } catch (_) { threw = true; } eq(threw, true);
    patchFails = false; const r = await mod.ensureWalletForUser(U); eq(r.created, true); eq(circleCreates, 1); eq(row.circle_wallet_id, 'w1');
  });
  await t('single sequential call still works end to end', async () => {
    const r = await mod.ensureWalletForUser(U); eq(r.created, true); eq(row.wallet_address, '0x1');
  });
  console.error = origErr;
  console.log(`\n==== WALLET RACE TESTS: ${pass} passed, ${fail} failed (${pass + fail} total) ====`);
  process.exit(fail ? 1 : 0);
})();
