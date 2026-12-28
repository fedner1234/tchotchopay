# circle-wallet.js — Security Patch Report

> **Notice (2026-12-28): `netlify-cli-deploy.command` is retired and must not be used.** It no longer deploys anything. Production releases go only through pull request, Netlify Deploy Preview check, and merge to `main`. Any instruction below that mentions running that script is historical.

Branch: `feature/ai-transfer-operations-agent` · Scope: `netlify/functions/circle-wallet.js` + its tests only.
Not deployed. Not pushed. No environment, production or staging change. No real Circle credentials or funds were used.
Full unified diff: `docs/circle-wallet-security-patch.diff`. Emergency containment (separate): `docs/EMERGENCY-circle-containment.md`.

## 0. Two facts you must read first
1. **My earlier statement that `sendUsdc` is "unused by clients" was wrong.** `tchotchopay-app/src/screens/SendMoneyScreen.js` (line 99) calls it for the "USD wallet-to-wallet" send. See compatibility below.
2. **There are two copies of this function in the repo, and two deploy scripts that deploy different ones.** `deploy.command` deploys `netlify/functions` (the copy I patched). `netlify-cli-deploy.command` deploys `website-upload/netlify/functions`, whose `circle-wallet.js` is an **older version with no authentication at all** (no session check on any action, including `sendUsdc` and `listWallets`). I have **not** touched that copy (outside the authorised path). If production was last deployed with the second script, the live function is fully open. See the emergency document.

## 1. Discovery: every consumer of the actions (whole repo searched, excluding `node_modules`)
| Action | Callers found | Notes |
|---|---|---|
| `getBalance` | `tchotchopay-app/src/services/api.js` (`getWalletBalance`, and the alias `getWallet`) → HomeScreen, SendMoneyScreen, TopUpScreen, WalletScreen; `wallet-dashboard.html` (+ `website-upload/` copy) | App sends `Authorization: Bearer <session>` (axios interceptor). `wallet-dashboard.html` is a prototype page that sends **no** token and a hard-coded wallet id: it already receives 401 today. Several screens call `getWallet()` with **no walletId**, which used to fail with "walletId is required" (500). |
| `getWallet` (action) | `wallet-dashboard.html` only (no token, already 401) | The app's JS function named `getWallet` actually sends action `getBalance`. |
| `sendUsdc` | `SendMoneyScreen.js:99` (provider "wallet": USD wallet-to-wallet to an on-chain address) | Live user feature. Sends `walletId`, `destinationAddress`, `amount`, `userId`. |
| `listWallets`, `getTransaction`, `createWalletSet`, `createWallet`, `initEntitySecret` | **none** (only docs/audit reports and the stale copy) | No client or server code depends on them. `register.js`, `migrate-wallets.js`, `treasury-admin.js` and the deposit webhook call Circle directly; none goes through this function. |
| `listTransactions` | `api.js` `getTransactions` → `WalletScreen.js:106` | **This action never existed in `circle-wallet.js`**: it has always returned 400 "Unknown action" and WalletScreen's transaction list never loaded from here. Unchanged by the patch (still 400). |

## 2. What changed (summary of `docs/circle-wallet-security-patch.diff`: 166 insertions, 303 deletions)
Rewritten as a **read-only** gateway. Action policy table (anything else → 400 "Unknown action."):

| Action | Before | After |
|---|---|---|
| `getBalance` | any valid session, **any** walletId from the request | valid session; wallet **derived server-side** from the caller's own `users.circle_wallet_id`; omitted walletId = own wallet; any other walletId (another user's, treasury, junk, arrays, path tricks) → 403 and nothing is sent to Circle |
| `getWallet` | same flaw; returned the entire Circle wallet object | same ownership rule; returns only `id, address, blockchain, state, createDate` in the **same nested shape** (`wallet.wallet.address`) |
| `listWallets` | any session → **every wallet in the account** | **admin only** (ADMIN_SECRET); must name a UUID `walletSetId`; treasury wallet removed; only `id, blockchain, state, accountType, createDate, refId` (no addresses) |
| `getTransaction` | any session, any id | **admin only**; UUID only; trimmed fields (no source/destination addresses); treasury transactions → 404 |
| `sendUsdc` | any session, any wallet → any address, no ledger | **DISABLED**: returns 503 "Wallet-to-wallet transfers are temporarily unavailable. Your balance was not changed." Code **removed**. |
| `createWalletSet`, `createWallet`, `initEntitySecret` | **no authentication** (rate limit only) | **DISABLED** (403). Code **removed**. |

Other changes: the entity secret is no longer read or used anywhere in the file (it cannot sign anything); the only function that calls Circle is `circleGet`, which issues GETs; every dangerous action is refused **before** auth, lookups or Circle; errors to clients are generic (502 "Wallet service error"), logs are redacted of every secret value; `x-admin`-style flags, `isAdmin`, `role`, body `userId` are ignored entirely; admin secret compared by SHA-256 digests with `timingSafeEqual` and an unset/empty `ADMIN_SECRET` always denies; admin and disabled actions use the strict 5/min rate-limit bucket.

## 3. Security reasoning
1. **Why `sendUsdc` is disabled instead of fixed.** The ledger (`users.usdc_balance`) and the on-chain Circle wallet are two different balances. A send from the Circle wallet that doesn't debit the ledger lets a user keep spending the same money in-app. A correct send must: verify ownership; take a ledger hold (`ledger_hold_debit`, type `transfer_out`, idempotency key); call Circle with an idempotency key equal to the ledger transaction id; then `ledger_finalize_debit` with Circle's id, or `ledger_release_hold` only when Circle definitively rejected it; and an unknown/timed-out Circle response must **not** release the hold (it stays `processing` and reconciliation flags it). That is new money-moving functionality with irreversible on-chain effects and cannot be proven against a mock, so per your rule ("if it cannot be safely enforced, disable") it is disabled. Re-enabling is a feature for after staging, with its own approval.
2. **Ownership is derived, never accepted.** A walletId in the request is only compared to the value read from the caller's own database row using the service key; it is never interpolated into a Circle URL unless it equals that value. This removes IDOR and path-injection.
3. **Admin is a secret, not a claim.** No role/flag in the body, headers or session token is honoured. Admin actions are read-only and scoped (UUID inputs, treasury excluded).
4. **Fail closed.** Ownership lookup failure → 503 without calling Circle; missing wallet → 404; treasury-mapped row → 404.
5. **Least capability by deletion.** The removed code paths cannot be reached by any future bug; a source-level test fails if POSTs, `/developer/`, `/transfer`, entity-secret handling or idempotency-key generation reappear.
6. **No leakage.** Responses omit wallet-set ids, custody type, internal user ids, treasury id/address; logs pass through `redact()` which replaces the API key, entity secret, treasury id, admin/session/service secrets.

## 4. Compatibility impact (you should accept or reject this)
- **Breaks (intentionally): the app's USD wallet-to-wallet send** (SendMoneyScreen provider "wallet"). The user sees "Transfer Failed: Wallet-to-wallet transfers are temporarily unavailable. Your balance was not changed." Nothing is debited (the old flow never debited the ledger either). No app change was made (outside scope); the message comes from the server. MonCash/NatCash are untouched and remain "coming soon".
- **Works as before:** balance fetch for the signed-in user (same JSON shape: `walletId`, `usdcBalance`, `allBalances`); improvement: screens that call it without a walletId now get the caller's own balance instead of a 500.
- **Unchanged/pre-existing:** `listTransactions` still 400; `wallet-dashboard.html` prototype still 401 (it sends no token); some screens read `data.balance` while the API returns `usdcBalance` (pre-existing mismatch, not touched).
- **Deploy-order note:** none needed; no DB migration; env needs unchanged. Entity-secret variable is simply no longer used by this function (other functions still use it).

## 5. Test results (`tests/circle/circle-wallet.test.js`, real handler + real ledger SQL behind a Supabase emulator + mock Circle that records every request)
**19 passed, 0 failed.** Covers: unauthenticated access to all 8 actions (0 Circle calls, 0 database calls); forged/expired/malformed tokens; ordinary user own wallet OK (GET only); other user's wallet, treasury wallet, path injection, arrays/objects/UUID-that-isn't-theirs → 403 with zero Circle calls; no-wallet user and a row pointing at treasury → 404; lookup outage fails closed (503); fake admin flags/roles/wrong or empty secrets/headers → 403; **all disabled actions refused for everyone including a valid session and the admin secret, with 0 Circle and 0 database calls**; **transfer attempts leave the funded user's ledger balance, transaction rows and event rows unchanged and reconciliation clean**; admin list/get with validation (UUID-only, no path injection), treasury excluded, no addresses; unset/empty `ADMIN_SECRET` never matches; across a full battery **every Circle request is a GET to a read path and the only database access is reads of `users`**; no secret/treasury id/treasury address in any response or log (including a Circle error whose message contains the API key); rate limit returns 429; protocol hygiene; source guard.
Mutation checks (re-introducing each flaw must fail the tests): removing the ownership check, removing the admin check, re-enabling `sendUsdc`, un-filtering the treasury wallet, returning raw error text → **each was caught** (1, 3, 2, 2 and 1 failing tests respectively). Existing suites unaffected (handlers 50/50).
**Honest limits:** tests use a mock Circle, not Circle's real responses/sandbox; the response shape of Circle's real `/wallets/{id}` and `/transactions/{id}` is assumed from the code's previous usage; no Netlify runtime was used (event shape assumed from existing handlers).

## 6. Remaining risks
1. **The stale function copy (see section 0 and the emergency document) is unpatched and may be what is live.**
2. Other stale copies of older functions live in `website-upload/netlify/functions/` (register, deposit, wallet-pay, stripe webhook, ...) and are served as public static files; if the CLI script deploys them, earlier hardening and the ledger are not in effect.
3. `treasury-admin.js` (withdraw), `register.js`, `migrate-wallets.js` still hard-code Circle mainnet, are not ledger-gated, and share one `ADMIN_SECRET` that now also guards the admin actions here. Treat `ADMIN_SECRET` as a high-value secret; rotate if ever exposed.
4. Admin secret travels in the JSON body and rate limiting falls back to per-instance memory if Upstash is not configured (weaker brute-force protection); no per-admin identity or audit trail.
5. `getBalance` shows the **on-chain** wallet balance, not the ledger balance `users.usdc_balance` that is the source of truth; users may see a number that differs from what they can spend.
6. Historical exposure: if a vulnerable version was live, past misuse would not be visible in this repo; check Circle's transaction history (emergency document).
7. The disabled wallet-to-wallet send removes a feature until a ledger-integrated version is built and staged.
8. Not exercised against real Circle (sandbox) yet.
