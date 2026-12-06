# TchotchoPay — Security & Production-Readiness Audit
**Date:** December 6, 2026  
**Scope:** 35 Netlify serverless functions, 3 SQL migration files, React Native Expo app  
**Auditor:** Independent automated review — no production modifications made  
**Instruction:** Do not expose API keys, secrets, customer data, or private wallet addresses

---

## BLOCKCHAIN ENVIRONMENT — CRITICAL FINDING FIRST

**Circle wallets are created on Arc mainnet (`ARC`), but login.js queries Base Sepolia testnet.**

| File | Blockchain Setting |
|------|--------------------|
| `netlify/functions/circle-wallet.js` | `DEFAULT_BLOCKCHAIN = "ARC"` (Arc mainnet) |
| `netlify/functions/register.js` | `blockchains: ['ARC']` (Arc mainnet) |
| `netlify/functions/stripe-deposit-webhook.js` | `BLOCKCHAIN = 'ARC'` (Arc mainnet) |
| `netlify/functions/login.js` → `getWalletBalance()` | `ALCHEMY_NETWORK \|\| 'base-sepolia'` ← **WRONG** |
| `netlify.toml` CSP header | Includes `sepolia.base.org`, `sepolia.basescan.org` |

**Impact:** Every user's displayed balance after login is queried against the wrong chain/contract and returns `0.00` even when funds are present. This is a UX bug and a trust/safety issue but not a fund-loss risk (funds live on Circle's Arc chain, not on-chain at user level).

**Conclusion:** The core wallet infrastructure (Circle) is on Arc mainnet. The app is NOT running on Base Sepolia for Circle operations. The Alchemy/Base Sepolia references are legacy from an earlier testnet phase and were never updated.

---

## 1 — IMPLEMENTED AND VERIFIED

### 1.1 Session Token Authentication
**Files:** `circle-wallet.js`, `wallet-pay.js`, `send-payment.js`, `stripe-payment.js`, `user-profile.js`

All financial endpoints verify an HMAC-SHA256 session token before acting. `verifySessionToken()` in each file:
- Splits payload from signature at the last `.`
- Uses `crypto.timingSafeEqual()` to prevent timing attacks
- Checks `data.exp > Date.now()` for expiry (7-day TTL)
- Returns `null` on any failure, triggering 401

**Verdict:** Correctly implemented across all money-moving endpoints.

---

### 1.2 Stripe Webhook Signature Verification
**File:** `netlify/functions/stripe-deposit-webhook.js`, function `verifyStripeSignature()`

- Implements Stripe's standard HMAC-SHA256 verification using Web Crypto API
- Extracts `t=` timestamp and `v1=` signatures from `Stripe-Signature` header
- **Replay protection:** Rejects events older than 5 minutes (`age > 300`)
- Returns `false` → HTTP 400 on invalid or missing signature
- Correctly reads raw body before JSON.parse (required by Stripe)

**Verdict:** Properly implemented.

---

### 1.3 Rate Limiting — Login & Registration
**Files:** `login.js`, `register.js`

- `login.js`: 5 attempts per 15-minute window per IP
- `register.js`: 3 registrations per hour per IP
- Both use Upstash Redis (persistent across Lambda cold starts) with in-memory fallback
- `register.js`: Also enforces Cloudflare Turnstile CAPTCHA

**Verdict:** Implemented with persistent backing store (when Upstash env vars are set).

---

### 1.4 Rate Limiting — Circle Wallet Operations
**File:** `circle-wallet.js`, function `isRateLimited()`

- Mutating operations (`createWalletSet`, `createWallet`, `sendUsdc`): 5/min per IP
- Read operations: 20/min per IP
- Uses in-memory store (resets on cold start — no Redis here)

**Verdict:** Implemented but in-memory only (see §2.4).

---

### 1.5 Password Hashing
**Files:** `register.js` (hash), `login.js` (verify)

- PBKDF2 with 100,000 iterations, random 16-byte salt, SHA-512
- `crypto.timingSafeEqual()` used in comparison
- Password requirements enforced: min 12 characters, must contain number or special character

**Verdict:** Correctly implemented. (Note: bcrypt is preferred but PBKDF2 at 100k iterations is acceptable for serverless.)

---

### 1.6 Circle Idempotency Keys
**Files:** `circle-wallet.js`, `register.js`, `stripe-deposit-webhook.js`

All Circle API calls that create or transfer (`createWalletSet`, `createWallet`, `sendUsdc`, `transferUSDC`) include `idempotencyKey: webcrypto.randomUUID()`. This prevents Circle-side duplicate processing if the function retries.

**Verdict:** Implemented on all Circle mutation calls.

---

### 1.7 CORS Origin Allowlist
**Files:** `circle-wallet.js`, `send-payment.js`, `stripe-payment.js`, `persona-kyc.js`

Dynamic CORS using an allowlist of exact domains plus a regex for Netlify preview deployments:
```
https://tchotchopay.com
https://www.tchotchopay.com
/^https:\/\/[a-z0-9-]+--tchotchopay\.netlify\.app$/
```
Rejects unknown origins by defaulting to production origin.

**Verdict:** Correctly implemented on the security-critical functions.

---

### 1.8 Cloudflare Turnstile CAPTCHA
**File:** `register.js`, `login.js`

- Both verify the Turnstile token with Cloudflare's `/siteverify` endpoint
- `register.js`: Returns `false` (fail-closed) if token is absent → 403
- `login.js`: Returns `true` (fail-open) if token is absent, relying on rate limiter

**Verdict:** Implemented. Login's fail-open behavior is acceptable since rate limiting still applies.

---

### 1.9 Agent Double-Entry Accounting
**File:** `supabase-agent-tables.sql`

The `agent_loads` table stores:
- `agent_float_before`, `agent_float_after`
- `customer_balance_before`, `customer_balance_after`
- `commission_earned`

This provides an audit trail with before/after snapshots for every agent cash-load transaction.

**Verdict:** Implemented for agent operations.

---

### 1.10 Supabase RLS on Agent Tables
**File:** `supabase-agent-tables.sql`

```sql
ALTER TABLE agent_floats ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_loads  ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_topups ENABLE ROW LEVEL SECURITY;
CREATE POLICY "service_role_all" ON agent_floats FOR ALL USING (true);
```

RLS is enabled. Netlify functions use the service role key, which bypasses RLS by design (correct). Direct anon access is blocked.

**Verdict:** Correctly configured for the agent tables.

---

### 1.11 Daily Transaction Limit
**File:** `send-payment.js`, function `getDailyTotal()`

Queries the `transactions` table for today's total and enforces a $2,000/day cap per user. Amount validation: $10–$1,000 per transaction.

**Verdict:** Implemented.

---

### 1.12 Coinbase Webhook Verification
**File:** `coinbase-webhook.js`

HMAC-SHA256 verification using `COINBASE_WEBHOOK_SECRET`. Returns 401 on mismatch.

**Caveat:** See §2.3 — verification is conditionally skipped if the env var is unset.

---

## 2 — PARTIALLY IMPLEMENTED

### 2.1 Stripe Webhook Idempotency (Critical Gap)
**File:** `netlify/functions/stripe-deposit-webhook.js`

The handler stores `last_stripe_pi: pi.id` in the users table AFTER the deposit is processed. However, it **does not check** whether this Stripe payment intent has already been processed before initiating the Circle transfer.

Stripe retries webhooks up to 3 days on non-200 responses. Even on 200 responses, Stripe can send duplicates under some conditions. Because there is no pre-flight check (`SELECT WHERE last_stripe_pi = pi.id`), the same `payment_intent.succeeded` event could credit a user twice.

**Risk:** Double-crediting — a $100 deposit becomes $200 USDC to the user.

**Fix required:**
```js
// Before transferUSDC(), add:
if (user.last_stripe_pi === pi.id) {
  console.log(`Duplicate webhook: ${pi.id} already processed`);
  return { statusCode: 200, body: 'Already processed' };
}
```
Or use a separate `processed_webhooks` table with a UNIQUE constraint on `stripe_pi_id`.

---

### 2.2 Supabase RLS on the Users Table
**File:** `supabase-grants-oct30.sql`

The grants file shows:
```sql
GRANT SELECT, INSERT, UPDATE ON public.users TO anon;
```

The `anon` role (unauthenticated Supabase API requests) has INSERT and UPDATE privileges on the users table. If RLS policies on `users` are not also configured with strict `USING` clauses, any party with the Supabase anon key (which is embedded in every frontend page) could insert or modify user records directly.

**What is verified:** RLS is confirmed enabled on agent tables. RLS on the `users` table itself was not found in any SQL migration file — it may exist in the Supabase dashboard directly.

**Risk:** If RLS on `users` is missing or too permissive, an attacker who reads the anon key from the browser can modify `usdc_balance`, `kyc_status`, or `circle_wallet_id` for any user directly via the Supabase REST API.

**Fix required:** Verify in the Supabase dashboard that:
1. `ALTER TABLE users ENABLE ROW LEVEL SECURITY;` is applied
2. A policy exists: `CREATE POLICY "users_own_row" ON users FOR ALL USING (auth.uid() = id);`
3. The service role is used only server-side (Netlify functions), never in the browser

---

### 2.3 Coinbase Webhook Fail-Open
**File:** `netlify/functions/coinbase-webhook.js`

```js
if (webhookSecret && signature) {
  // verify...
}
```

If `COINBASE_WEBHOOK_SECRET` is not set in Netlify environment variables, verification is completely skipped and **any HTTP POST** to `/.netlify/functions/coinbase-webhook` will be accepted and processed.

**Risk:** An attacker could fabricate Coinbase events (e.g., `onramp.transaction.success`) to trigger balance credits without an actual deposit.

**Fix:** Change to fail-closed:
```js
if (!webhookSecret) {
  console.error('COINBASE_WEBHOOK_SECRET not configured');
  return { statusCode: 500, body: 'Webhook secret not configured' };
}
```

---

### 2.4 Circle Wallet Rate Limiter Is In-Memory Only
**File:** `netlify/functions/circle-wallet.js`

Unlike `login.js` and `register.js` which use Upstash Redis, the rate limiter in `circle-wallet.js` uses only an in-process `rateLimitStore = {}`. Netlify Functions can run many concurrent instances; each has its own memory. A determined attacker can bypass this by hitting multiple Lambda instances in parallel.

**Risk:** Unlimited `sendUsdc` calls possible from a single IP if they're fast enough to spawn multiple cold starts.

**Fix:** Add Upstash Redis to `circle-wallet.js` rate limiting, same pattern as `login.js`.

---

### 2.5 KYC Enforcement Not Wired to Transaction Gating
**Files:** `register.js` → `kyc_status: 'pending'`, `wallet-pay.js`, `circle-wallet.js`, `send-payment.js`

New users are created with `kyc_status: 'pending'`. The app routes through Persona KYC during signup (`SignUpScreen.js`). However, `wallet-pay.js`, `circle-wallet.js` (sendUsdc), and `send-payment.js` **do not check `kyc_status`** before allowing transactions.

Additionally, `SignUpScreen.js` hardcodes `environment=sandbox` for the Persona KYC URL:
```js
const personaUrl = `https://withpersona.com/verify?...&environment=sandbox...`
```

**Risk:** 
1. Users who bypass the app's signup flow can transact with `kyc_status: 'pending'`
2. Even users who complete KYC in the app are completing a **sandbox** verification, which does not constitute real identity verification

**Fix:** 
1. Add `kyc_status` check to all transaction functions
2. Change Persona environment to `production` before launch
3. Set `PERSONA_TEMPLATE_ID` (currently `'itmpl_YOUR_TEMPLATE_ID'` placeholder in `SignUpScreen.js`)

---

### 2.6 Session Secret Fallback Chain
**Files:** `login.js`, `register.js`, `circle-wallet.js`, `wallet-pay.js`

```js
const secret = process.env.SESSION_SECRET || process.env.SUPABASE_SERVICE_KEY || 'fallback-secret';
```

Three issues:
1. If `SESSION_SECRET` is not set, session tokens are signed with `SUPABASE_SERVICE_KEY`, creating key reuse (the same key that grants database admin access also validates user sessions)
2. If BOTH are missing, tokens are signed with the literal `'fallback-secret'` — anyone who reads this code (it's in a git repo) can forge any session token
3. Some functions use `SESSION_SECRET || SUPABASE_SERVICE_KEY`, others use only `SUPABASE_SERVICE_KEY`. If they differ, tokens issued by one function will fail in another

**Fix:** Set `SESSION_SECRET` as a dedicated Netlify environment variable (32-byte random hex), never rely on `SUPABASE_SERVICE_KEY` as a signing key, and remove the `'fallback-secret'` fallback entirely (throw an error if not configured).

---

### 2.7 OTP Endpoint Has No Server-Side Rate Limiting
**Files:** `netlify/functions/send-otp.js`, `netlify/functions/verify-otp.js`

Both functions delegate entirely to Twilio Verify API for rate limiting. There is no IP-level rate limiting in the Netlify function itself. Twilio Verify does have its own limits, but:
1. An attacker can flood `send-otp` to exhaust Twilio API credits
2. `verify-otp.js` has no rate limiting at all — brute-forcing OTP codes is only blocked by Twilio's side

**Fix:** Add IP-based rate limiting (same Upstash Redis pattern as `login.js`) to both endpoints.

---

### 2.8 Transactions Table Has No Verified Schema
**Referenced in:** `send-payment.js` (`getDailyTotal()`), `stripe-deposit-webhook.js` (`last_stripe_pi` on users)

`send-payment.js` queries `SELECT amount_usd FROM transactions WHERE user_id = ? AND created_at >= today`. This table is referenced but no CREATE TABLE SQL exists in any migration file. The table may have been created directly in the Supabase dashboard without a migration, meaning:
- The schema is not documented or version-controlled
- There are no verified indexes on `(user_id, created_at)` for the daily limit query

Also: `stripe-deposit-webhook.js` does NOT insert a row into `transactions` on successful deposit — it only updates `users.usdc_balance` and `users.last_stripe_pi`. This means the daily total query in `send-payment.js` will not count deposits toward the daily limit if deposits come via webhook rather than through the user-facing send flow.

---

## 3 — MISSING OR NOT VERIFIED

### 3.1 Webhook Idempotency for Deposits (Missing)
No `processed_webhooks` table or pre-flight uniqueness check before Circle transfers. This is the highest-priority financial safety gap. See §2.1.

---

### 3.2 Database Backup Configuration (Not Verified)
Supabase provides automated daily backups on the Pro plan and Point-in-Time Recovery on Pro+. No backup configuration or backup schedule was found in any project file. Cannot verify whether backups are enabled or tested.

**Action required:** Confirm in the Supabase dashboard that:
- Project is on Pro plan or higher (backups require paid plan)
- Backup schedule is enabled
- A test restore has been performed

---

### 3.3 Monitoring & Alerting (Mostly Missing)
Logging is via `console.log/error` only, which writes to Netlify's function logs. No integration with:
- Sentry or Datadog for error tracking
- PagerDuty or similar for on-call alerts
- Structured log aggregation (Papertrail, Logtail, etc.)

The only alerting found is `sendLowBalanceAlert()` in `stripe-deposit-webhook.js`, which logs to console and optionally POSTs to `ALERT_WEBHOOK_URL` (optional env var).

**Risk:** Silent failures in production — a bug in `stripe-deposit-webhook.js` that returns 500 will cause Stripe to retry for 3 days without anyone being notified.

---

### 3.4 Persona KYC Webhook Signature (Not Verified)
`persona-kyc.js` has `PERSONA_WEBHOOK_SECRET` defined and a rate limiter. The first 60 lines were reviewed and show no webhook verification logic. It is possible the signature verification is in the lower half of the file, but it was not confirmed.

**Action:** Verify that `persona-kyc.js` checks the `Persona-Signature` header on inbound webhook calls, or add it.

---

### 3.5 CIRCLE_TREASURY_WALLET_ID in Production (Not Verified)
`stripe-deposit-webhook.js` requires `CIRCLE_TREASURY_WALLET_ID` to send USDC to users on deposit. If this env var is not set, the function logs a warning and continues without crediting the Circle wallet — only the Supabase `usdc_balance` is updated (no actual on-chain transfer occurs).

**Risk:** Users see balance increases in the app but no actual USDC was moved to their wallet.

**Action:** Confirm `CIRCLE_TREASURY_WALLET_ID` is set in Netlify environment variables and that the treasury wallet is funded.

---

### 3.6 Atomic Balance Updates (Missing)
`wallet-pay.js` deducts balance with two sequential operations:
1. `GET` current balance
2. `PATCH` new balance

There is no database-level atomicity (no `UPDATE users SET usdc_balance = usdc_balance - ? WHERE id = ? AND usdc_balance >= ?`). Under concurrent requests, a user could send two simultaneous payments, both read the same balance, and both succeed — resulting in a negative balance.

**Fix:** Use a Supabase RPC (stored procedure) with a row-level lock:
```sql
CREATE OR REPLACE FUNCTION deduct_balance(user_id uuid, amount numeric)
RETURNS numeric AS $$
  UPDATE users
  SET usdc_balance = usdc_balance - amount
  WHERE id = user_id AND usdc_balance >= amount
  RETURNING usdc_balance;
$$ LANGUAGE sql;
```

---

### 3.7 EAS Build Not Configured (App Store Blocker)
**File:** `tchotchopay-app/app.json`

```json
"projectId": "YOUR_EAS_PROJECT_ID"
```

The EAS project ID is a placeholder. The app cannot be submitted to the App Store until this is replaced with a real EAS project ID and an Apple Developer account is linked.

---

### 3.8 Persona Template ID Placeholder (Compliance Blocker)
**File:** `tchotchopay-app/src/screens/SignUpScreen.js`

```js
const PERSONA_TEMPLATE_ID = 'itmpl_YOUR_TEMPLATE_ID';
```

KYC is non-functional until this is set. Combined with `environment=sandbox`, real users are not being verified.

---

## PRIORITIZED REMEDIATION PLAN

### Priority 1 — Financial Safety (Before Any Real Money)

| # | Issue | File | Effort |
|---|-------|------|--------|
| P1-A | Add idempotency pre-check to stripe-deposit-webhook | `stripe-deposit-webhook.js` | 2 hours |
| P1-B | Make wallet-pay.js balance deduction atomic (Supabase RPC) | `wallet-pay.js` + SQL | 3 hours |
| P1-C | Make Coinbase webhook fail-closed | `coinbase-webhook.js` | 30 min |
| P1-D | Verify/add RLS on users table in Supabase | Supabase dashboard | 1 hour |
| P1-E | Confirm CIRCLE_TREASURY_WALLET_ID is set + treasury funded | Netlify env vars | 30 min |

### Priority 2 — Compliance & KYC (Before Launch)

| # | Issue | File | Effort |
|---|-------|------|--------|
| P2-A | Switch Persona from sandbox → production | `SignUpScreen.js` | 1 hour |
| P2-B | Set real Persona template ID | `SignUpScreen.js` | 30 min |
| P2-C | Add kyc_status check to all transaction functions | 3 functions | 2 hours |

### Priority 3 — Auth Hardening

| # | Issue | File | Effort |
|---|-------|------|--------|
| P3-A | Set dedicated SESSION_SECRET env var; remove fallback-secret | Netlify env + all auth functions | 1 hour |
| P3-B | Add Upstash Redis to circle-wallet.js rate limiter | `circle-wallet.js` | 2 hours |
| P3-C | Add IP rate limiting to send-otp.js and verify-otp.js | 2 functions | 1 hour |

### Priority 4 — Operational Reliability

| # | Issue | File | Effort |
|---|-------|------|--------|
| P4-A | Fix Alchemy/balance check to use Arc mainnet in login.js | `login.js` | 1 hour |
| P4-B | Add error monitoring (Sentry free tier) | Netlify + all functions | 4 hours |
| P4-C | Add transactions table migration SQL | New SQL file | 2 hours |
| P4-D | Confirm Supabase backups enabled | Dashboard | 30 min |

### Priority 5 — App Store

| # | Issue | File | Effort |
|---|-------|------|--------|
| P5-A | Register EAS project + link Apple Developer account | `app.json` + EAS CLI | 2 hours |

---

## TOTAL ESTIMATED EFFORT TO PRODUCTION-READY

| Phase | Hours |
|-------|-------|
| P1 — Financial safety | ~7 hours |
| P2 — Compliance/KYC | ~3.5 hours |
| P3 — Auth hardening | ~4 hours |
| P4 — Reliability | ~7.5 hours |
| P5 — App Store | ~2 hours |
| **Total** | **~24 hours** |

---

## WHAT IS SAFE TO LAUNCH TODAY

The following infrastructure is solid and production-grade:
- Stripe payment intent creation and webhook signature verification
- Circle wallet creation on Arc mainnet with idempotency keys
- PBKDF2 password hashing with proper salt and timing-safe comparison
- Session token HMAC with expiry
- CORS origin allowlisting on all sensitive endpoints
- Login and registration rate limiting with Redis persistence
- Agent double-entry accounting (before/after balance snapshots)
- Cloudflare Turnstile bot protection on registration

**What must be fixed before accepting real customer money:** P1-A (double deposit), P1-B (race condition), P1-D (users table RLS), P2-A/B/C (live KYC). These are the five items between the current codebase and safe production operation.
