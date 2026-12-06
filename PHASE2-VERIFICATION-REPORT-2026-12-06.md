# TchotchoPay — Phase 2 Independent Verification Report
**Branch:** `stabilization/security-hardening-2026-12-06`
**Verification Date:** December 6, 2026
**Scope:** Independent review before merge/deploy — do not merge without approval.

---

## 1. Issues Verified as Fixed

The following items from the stabilization branch were independently confirmed:

**SESSION_SECRET hardening** — `lib/auth.js` requires `SESSION_SECRET`. `verifySessionToken()` returns null and logs an error if unset; `generateSessionToken()` throws. No fallback to `SUPABASE_SERVICE_KEY` or any hardcoded string. All 11 functions confirmed using this shared module.

**Race condition in `wallet-pay.js`** — Uses `deduct_balance_atomic()` Postgres RPC with `SELECT … FOR UPDATE` row lock. Concurrent debits on the same account are serialized at the database level. Confirmed in code.

**Stripe double-deposit** — `stripe-deposit-webhook.js` calls `credit_balance_atomic()` which checks `idempotency_key` before crediting. Duplicate webhook returns `{duplicate: true}`. The UNIQUE index on `idempotency_key` enforces this even under concurrent delivery. Confirmed.

**Coinbase webhook fail-open → fail-closed** — Confirmed: returns 500 if `COINBASE_WEBHOOK_SECRET` is unset; 401 if signature missing or invalid.

**OTP rate limiting** — `send-otp.js` (5 req / 10 min) and `verify-otp.js` (10 req / 10 min) now use shared `lib/rate-limit.js` with Upstash Redis + in-memory fallback. Confirmed.

**Circle wallet rate limiting persistent** — Replaced in-memory limiter in `circle-wallet.js` with Redis-backed shared limiter. Confirmed.

**KYC enforcement** — `wallet-pay.js` checks `user.kyc_status !== 'approved'` before deduction. `send-payment.js` checks the same before Stripe PI creation. Confirmed.

**Persona webhook timing-safe** — `persona-kyc.js` uses `crypto.timingSafeEqual()` with explicit length check. Fail-closed if `PERSONA_WEBHOOK_SECRET` unset. Confirmed.

**Balance source corrected** — `login.js` reads balance from `users.usdc_balance` (Supabase ledger) instead of Alchemy / Base Sepolia. `alchemy.js` default network changed to `base-mainnet`. Confirmed.

**Arc wallet creation unchanged** — `register.js` still creates wallets with `blockchains: ['ARC']` and wallet set `d86762dc-fa22-585a-9dda-c2825f19ef99`. No design files modified.

---

## 2. Issues Still Needing Correction

### CRITICAL — Block all payments / data integrity at risk

**[P0] KYC status mismatch — ALL PAYMENTS ARE BLOCKED**
- `persona-kyc.js` webhook (lines 142, 266) sets `kyc_status: 'verified'`
- Payment functions (`wallet-pay.js` line 95, `send-payment.js` line 122) check `kyc_status !== 'approved'`
- These values are different. No code anywhere sets status to `'approved'`.
- Result: Every real user who completes Persona verification will be permanently blocked from making payments.
- Fix: In `persona-kyc.js`, change `kyc_status: 'verified'` to `kyc_status: 'approved'` in both the webhook handler and `checkInquiry` path.

**[P0] `deposit.js` accepts an arbitrary `userId` with no authentication**
- `deposit.js` line 80 reads `userId` directly from the POST body with no session verification.
- Any client can forge `userId` to any value. The Stripe webhook will then credit that forged user.
- This endpoint creates the PaymentIntent; the webhook credits whoever `metadata.userId` says.
- Fix: Either add session authentication (read `userId` from verified session token), or disable `deposit.js` and route all deposits through the authenticated `add-funds.js` endpoint.
- Note: The mobile app (api.js line 44) calls `add-funds.js` — but `deposit.js` is still deployed and callable.

**[P0] Mobile app Persona template ID is hardcoded as a placeholder**
- File: `tchotchopay-app/src/screens/SignUpScreen.js` line 12
- Value: `const PERSONA_TEMPLATE_ID = 'itmpl_YOUR_TEMPLATE_ID';`
- Line 82: `environment=sandbox` is also hardcoded in the Persona URL
- The Netlify env var `PERSONA_TEMPLATE_ID` only affects the server-side function. The mobile app always sends `itmpl_YOUR_TEMPLATE_ID` to Persona, which will return an error.
- Fix: Replace `'itmpl_YOUR_TEMPLATE_ID'` with the real Persona template ID and change `environment=sandbox` to `environment=production` before any real user testing.

### HIGH — Need to fix before internal testing

**[P1] `deduct_balance_atomic` has no idempotency pre-check**
- `credit_balance_atomic` checks if the idempotency key exists before crediting — good.
- `deduct_balance_atomic` has NO such check. If the same idempotency key is submitted twice (e.g., network retry), it will deduct twice. The UNIQUE constraint will catch the second INSERT and throw an exception, but the balance deduction has already happened at that point.
- Fix: Add an idempotency pre-check at the start of `deduct_balance_atomic`, matching the pattern in `credit_balance_atomic`.

**[P1] Missing RLS policies for UPDATE and DELETE on `transactions` table**
- Migration 001 creates a `no_client_write` policy that blocks INSERT (`WITH CHECK (false)`).
- There is no corresponding policy blocking UPDATE or DELETE from authenticated clients.
- An authenticated Supabase client call could UPDATE or DELETE transaction rows directly.
- Fix: Add `CREATE POLICY "no_client_update" ON transactions FOR UPDATE USING (false)` and `CREATE POLICY "no_client_delete" ON transactions FOR DELETE USING (false)`.

**[P1] `send-payment.js` KYC check silently skipped if env vars missing**
- Lines 114-115: `if (supabaseUrl && supabaseKey)` wraps the KYC check.
- If either env var is unset, the KYC check is entirely skipped and payments proceed without verification.
- Fix: Remove the `if (supabaseUrl && supabaseKey)` guard and let it fail explicitly.

**[P1] `persona-kyc.js` rate limiter is in-memory, not Redis-backed**
- Uses `rateLimitStore` as a plain JavaScript object — resets on cold start.
- KYC is an expensive API operation and a common fraud target.
- Fix: Replace with `limiters` from `lib/rate-limit.js`.

**[P1] `moncash-transfer.js` has no session authentication**
- Accepts `paymentIntentId` from the client and verifies it with Stripe directly.
- Does not verify that the caller is the same user who initiated the payment.
- An attacker who obtains a valid Stripe PI ID (even their own, then cancelled) could potentially trigger a transfer to a different phone number.
- Fix: Require a valid session token; verify that the PI's `metadata.userId` matches the authenticated user.

---

## 3. Database Migration Risks

**Migration 001 (`001-transactions-ledger.sql`)**
- Uses `CREATE TABLE IF NOT EXISTS` and `CREATE OR REPLACE FUNCTION` — safe to re-run.
- **Dependency order risk:** The stored procedures reference `users.usdc_balance`, which is only added in migration 002. Run 001 first, then 002 immediately. Do not run 001 and then delay 002.
- Enabling RLS on `transactions` has no immediate impact on existing server-side code (service_role bypasses RLS).
- The `GRANT SELECT ON transactions TO authenticated` enables direct client reads through the RLS policy (users can only see their own rows — correct).

**Migration 002 (`002-users-rls.sql`)**
- `REVOKE INSERT, UPDATE, DELETE ON public.users FROM anon` — will immediately break any code using the anon key to write users. The `register.js` function uses service_role, so it is not affected.
- `ALTER TABLE users ENABLE ROW LEVEL SECURITY` — any existing anon-key reads of users that are not filtered by `auth.uid()` will start returning empty results. Confirm no frontend code queries `users` directly with the anon key.
- **Line 57: `GRANT SELECT ON public.users TO anon`** — This is inconsistently documented. The comment says "no PII columns accessible without authentication" but there is no column-level security. The `no_anon_read` RLS policy does prevent this via policy, but granting then restricting is confusing and the anon SELECT grant should be `REVOKE`d instead. Leave as is for now but document as a cleanup item.
- `ADD COLUMN IF NOT EXISTS usdc_balance` — safe; default value of 0 means no existing rows break.
- `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique` — will fail if there are duplicate emails in the existing dataset. Query first: `SELECT lower(email), count(*) FROM users GROUP BY lower(email) HAVING count(*) > 1;`

---

## 4. Actual Integration Tests Performed

**What was tested:** 33 unit tests via `node tests/security.test.js` — all passed.

**What these tests actually are:** JavaScript simulations. They test the logic of functions isolated from any real database or API. Specifically:

| Test | What it actually does |
|---|---|
| Session token tests | Exercises a local copy of the HMAC token logic — not the deployed function |
| Rate limiting tests | Exercises the in-memory Map fallback — not Upstash Redis |
| Webhook signature tests | Exercises a local HMAC function — not the actual webhook handler |
| Stripe idempotency | Uses a JavaScript Set — not a Postgres UNIQUE index |
| Concurrent payment race | Uses a JavaScript mutex — not `SELECT … FOR UPDATE` |
| KYC gating | Tests a simple `=== 'approved'` comparison |
| Phone validation | Tests a regex |

**No live database was tested.** No actual Postgres stored procedures were called. No staging Supabase instance was used. No real Circle API calls were made. No Stripe webhooks were fired. The tests confirm the application logic is correct in isolation, not that the production database integration works end-to-end.

---

## 5. Ledger Accounting Verification

**Classification: Single-entry transaction log with balance snapshots — not true double-entry.**

A true double-entry system requires that every transaction creates at least two ledger entries that balance to zero (debits = credits across a chart of accounts). The current implementation does not meet that definition:

| Criterion | Required | Implemented |
|---|---|---|
| Offsetting entries per transaction | Two rows per event | One row per event |
| Accounts (assets, liabilities, equity) | Required | None |
| Sum of all entries = 0 | Required | Not enforced |
| Immutable records | Required | ✅ No UPDATE/DELETE from app code (see P1 above re: missing RLS) |
| Audit trail per change | Required | Partial — `created_at` only |
| Refunds create new entries | Required | ✅ Design supports via `related_transaction_id` |
| Fees accounted separately | Required | Partial — stored in same row as parent transaction |

**What the system does provide:** Every balance change must go through a stored procedure. Each procedure records `balance_before`, `balance_after`, `type`, `status`, `idempotency_key`, and provider reference. This is sufficient for basic reconciliation: `SELECT SUM(net_amount_usd) FROM transactions WHERE user_id = X AND type IN ('deposit', 'transfer_in') MINUS SUM(net_amount_usd) FROM transactions WHERE type IN ('withdrawal', 'transfer_out')` should equal `users.usdc_balance`.

**Gap for regulatory purposes:** Any financial regulator requiring GAAP-compliant double-entry accounting will find this insufficient. For the current stage (pre-license internal testing), it is acceptable, but a proper accounting ledger will be needed before BRH license application.

---

## 6. Exact Manual Actions Needed

### Before internal testing (all blocking)

1. **Fix KYC status in `persona-kyc.js`** — Change `kyc_status: 'verified'` to `kyc_status: 'approved'` on lines 142 and 266. Without this, no user can ever make a payment.

2. **Fix `deposit.js`** — Add session authentication (copy the session verification pattern from `add-funds.js`) or disable the endpoint by returning 410 Gone. While not called by the mobile app, it is deployed and exploitable.

3. **Fix mobile app Persona** — In `tchotchopay-app/src/screens/SignUpScreen.js`:
   - Line 12: Replace `'itmpl_YOUR_TEMPLATE_ID'` with the real Persona template ID
   - Line 82: Change `environment=sandbox` to `environment=production`

4. **Apply SQL migrations in order** — In Supabase SQL Editor:
   - Run `001-transactions-ledger.sql` first
   - Run `002-users-rls.sql` second (adds `usdc_balance` column)
   - Before running 002: check for duplicate emails: `SELECT lower(email), count(*) FROM users GROUP BY lower(email) HAVING count(*) > 1;`

5. **Set `SESSION_SECRET` in Netlify** — 32+ character random string; must NOT match `SUPABASE_SERVICE_KEY`.

6. **Set `PERSONA_TEMPLATE_ID` in Netlify** — The real Persona template ID (e.g., `tmpl_xxx`).

### Before internal testing (high priority)

7. **Add idempotency pre-check to `deduct_balance_atomic`** in migration SQL — Add the same `SELECT id INTO v_tx_id FROM transactions WHERE idempotency_key = p_idempotency` pre-check that `credit_balance_atomic` already has.

8. **Add UPDATE and DELETE RLS policies on transactions** — In Supabase SQL Editor after migrations:
   ```sql
   DROP POLICY IF EXISTS "no_client_update" ON transactions;
   CREATE POLICY "no_client_update" ON transactions FOR UPDATE USING (false);
   DROP POLICY IF EXISTS "no_client_delete" ON transactions;
   CREATE POLICY "no_client_delete" ON transactions FOR DELETE USING (false);
   ```

9. **Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in Netlify** — Without these, all rate limiting resets on cold start.

### Before accepting real customer funds

10. **Disable or configure `COINBASE_WEBHOOK_SECRET`** — Currently returns 500 on every request. Either set the secret or return 404 to suppress log noise.

11. **Switch Plaid to production** — Set `PLAID_ENV=production` and get Plaid production approval (currently sandbox only; ACH deposits will not work for real users).

12. **Set `CIRCLE_TREASURY_WALLET_ID` in Netlify** — Without this, Stripe deposits credit the Supabase balance but no on-chain USDC transfer occurs. The webhook logs a warning but returns 200.

13. **Run `npm audit --audit-level=high`** from `netlify/functions/` — Network was blocked during this review. Run manually and patch any high-severity packages.

14. **Fix `send-payment.js` KYC guard** — Remove the `if (supabaseUrl && supabaseKey)` wrapper around the KYC check so it always runs.

15. **Replace `moncash-transfer.js` in-memory rate limiter** — Use `lib/rate-limit.js` consistent with all other functions.

16. **EAS project ID** — Set `YOUR_EAS_PROJECT_ID` in `app.json` before App Store submission.

---

## 7. Can We Safely Begin Internal Testing?

**No — not yet. Two blockers prevent any useful testing:**

**Blocker 1 — KYC status mismatch:** Every user who completes Persona identity verification will get `kyc_status = 'verified'`. Every payment attempt will return 403 "Identity verification required." The app is completely non-functional end-to-end until this is fixed (manual action item #1).

**Blocker 2 — Mobile app Persona placeholder:** The mobile app will fail when it tries to open the Persona verification screen because `itmpl_YOUR_TEMPLATE_ID` is not a valid template ID. KYC verification cannot be completed on mobile until manual action item #3 is applied.

**After fixing items #1–#6 above**, internal testing can begin with the following caveats:
- Use Stripe test mode (not live cards)
- Use Persona sandbox template for initial testing, then switch to production
- Do not perform real Circle wallet transfers until `CIRCLE_TREASURY_WALLET_ID` is set
- Upstash Redis must be configured before testing rate limiting under load

---

## 8. What Remains Before Accepting Real Customer Funds

In priority order:

1. **Fix KYC status mismatch** (item #1 above) — Hard blocker.
2. **Fix `deposit.js` unauthenticated userId** (item #2) — P0 fraud vector.
3. **Fix mobile app Persona template + environment** (item #3) — KYC cannot complete.
4. **Apply SQL migrations** (item #4) — Atomic balance functions are not deployed until migrations run.
5. **Set `SESSION_SECRET` in Netlify** (item #5) — All session tokens fail without it.
6. **Add deduction idempotency** (item #7) — Prevents double-deduction on retry.
7. **Add UPDATE/DELETE RLS on transactions** (item #8) — Prevents ledger tampering.
8. **Set Upstash Redis env vars** (item #9) — Rate limiting is non-persistent without it.
9. **Configure `CIRCLE_TREASURY_WALLET_ID`** (item #12) — On-chain USDC transfers do not occur without it; users receive Supabase balance but no actual USDC.
10. **Switch Plaid to production** (item #11) — ACH deposits non-functional for real users.
11. **Run npm audit and patch high-severity packages** (item #13).
12. **BRH or FinCEN compliance review** — The current ledger is a transaction log, not GAAP double-entry. A compliance review is required before accepting real funds from US residents.
13. **End-to-end test on staging** with real credentials — Full flow: register → KYC → deposit via test card → verify balance → send to MonCash → verify receipt.

---

## Appendix: SignUpScreen.js Path Discrepancy (Resolved)

The earlier report referenced two paths. The correct, single path is:

```
tchotchopay-app/src/screens/SignUpScreen.js
```

There is no `tchotchopay-app/screens/SignUpScreen.js`. The `src/` subdirectory is the correct location for all app screen files. The earlier report's reference to a path without `src/` was an error.

---

## Appendix: Environment Variable Status

Based on stabilization report and code inspection (values not displayed):

| Variable | Status |
|---|---|
| `SUPABASE_URL` | ✅ Set |
| `SUPABASE_SERVICE_KEY` | ✅ Set |
| `CIRCLE_API_KEY` | ✅ Set |
| `CIRCLE_ENTITY_SECRET` | ✅ Set |
| `STRIPE_SECRET_KEY` | ✅ Set |
| `STRIPE_WEBHOOK_SECRET` | ✅ Set |
| `TWILIO_ACCOUNT_SID` | ✅ Set |
| `TWILIO_AUTH_TOKEN` | ✅ Set |
| `TWILIO_VERIFY_SID` | ✅ Set |
| `PERSONA_API_KEY` | ✅ Set |
| `PERSONA_WEBHOOK_SECRET` | ✅ Set |
| `SESSION_SECRET` | ❌ Not set — must be set before deploy |
| `PERSONA_TEMPLATE_ID` | ❌ Not set — must be set before deploy |
| `UPSTASH_REDIS_REST_URL` | ❌ Not set — rate limiting falls back to in-memory |
| `UPSTASH_REDIS_REST_TOKEN` | ❌ Not set — rate limiting falls back to in-memory |
| `CIRCLE_TREASURY_WALLET_ID` | ❌ Not set — on-chain USDC transfers disabled |
| `COINBASE_WEBHOOK_SECRET` | ❌ Not set — webhook returns 500 for all requests |
| `MONCASH_CLIENT_ID` / `_SECRET` | ⚠️ Unknown — MonCash runs in sandbox if not set |
| `LITHIC_API_KEY` | ⚠️ Unknown — virtual cards disabled if not set |

---

*This report was produced by independent code review. No production database was modified. No migrations were applied. No customer data was accessed. Merge approval required.*
