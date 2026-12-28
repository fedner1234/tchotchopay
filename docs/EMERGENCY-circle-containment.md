# EMERGENCY — Circle wallet production containment (recommendation only)

> **Notice (2026-12-28): `netlify-cli-deploy.command` is retired and must not be used.** It no longer deploys anything. Production releases go only through pull request, Netlify Deploy Preview check, and merge to `main`. Any instruction below that mentions running that script is historical.

Status: **nothing here has been done.** I took no production action, ran no request against production, and changed no environment or deploy. Every step below needs your explicit approval and is performed by you in the Netlify / Circle dashboards (or by you running a command I have approved).

## Why this is urgent
Your Circle API key and entity secret control every developer-controlled wallet (the treasury and every user wallet). The `circle-wallet` function is internet-facing and holds both. Reading the code shows:
- **Hardened-folder version** (`netlify/functions`, what `deploy.command` ships): any registered user (open registration, no KYC) could list all wallets and send USDC out of any wallet; `createWalletSet`/`createWallet`/`initEntitySecret` needed no login.
- **Stale-folder version** (`website-upload/netlify/functions`, what `netlify-cli-deploy.command` ships): **no authentication at all**; anyone on the internet could do the above.
Which one is live is **unknown to me**. The patch in this branch fixes only the first.

## Step 1 — Find out which version is live (no code, no requests to production)
In Netlify (site id `030f5b79-…` in the repo's scripts): **Deploys** → the current *Published* production deploy.
- Deploy message `Deploy via CLI - website-upload with all functions` ⇒ it came from `netlify-cli-deploy.command` ⇒ the **stale, unauthenticated** `circle-wallet` is live.
- A Git-triggered deploy (shows a commit) or a CLI deploy without that message ⇒ most likely `netlify/functions` (the authenticated-but-flawed version).
Also open **Functions → circle-wallet** and note the deploy/created time. Tell me what you see. (An optional harmless confirmation test, **only with your approval and run by you**: POST `{"action":"getBalance"}` with no token to the production function URL. Hardened-folder version answers `401 Authentication required`; stale version answers `500 walletId is required`. Neither reaches Circle because no wallet id is supplied.)

## Step 2 — Look for abuse (read-only, in Circle Console and Netlify)
1. Circle Console → transactions/transfers: look for **outbound** transfers you did not initiate, from the treasury and from user wallets, since the earliest deploy of `circle-wallet`. The old code tagged transfers with the note `TchotchoPay transfer by <userId>`: search for it. Any transfer to an address you don't recognise is an incident.
2. Circle Console → wallets/wallet sets: look for wallets or wallet sets you did not create (the `createWallet*` actions were unauthenticated).
3. Netlify → Functions → circle-wallet → logs: search for `sendUsdc`, `listWallets`, `createWallet`. **Export/save the logs now**: retention is limited.

## Step 3 — Immediate containment options (choose with me; ordered from least to most disruptive)
**A. Reduce what can be stolen (safe, do regardless).** Move treasury USDC above your operating need to a wallet that is **not** in this Circle entity (cold storage / your own custody). User wallets hold only what deposits delivered; consider the same for large balances. Nothing in the app depends on a large treasury float except on-chain delivery of deposits (ledger credits still work).
**B. Revoke the credential (decisive, instant at Circle).** Create a **new** Circle API key in the Circle Console and delete/disable the old one. The vulnerable function stops working immediately (its calls to Circle fail). Effects while the new key is not yet in Netlify: on-chain delivery after deposits fails (the deposit is still credited in the ledger and the failure is recorded for reconciliation), wallet creation at signup fails (signup degrades gracefully), treasury tools fail, balance display fails. After the patched code is deployed, set the new key in Netlify env and redeploy. **Recommended if Step 1 shows the stale unauthenticated version is live, or if Step 2 finds anything suspicious.**
**C. Entity secret rotation.** Much heavier (affects all developer-controlled wallets and needs Circle's recovery-file process). Only if there is evidence the entity secret itself was exposed. Do not do this without Circle's guidance.
**D. Environment-only block without code (uncertain).** Clearing `CIRCLE_ENTITY_SECRET`/`CIRCLE_API_KEY` in Netlify makes both versions answer "credentials not configured". **I am not certain whether Netlify applies a changed variable to already-deployed functions without a new deploy; verify before relying on it.** B is more reliable.
**E. Stop the wrong pipeline.** Until reviewed, do **not** run `netlify-cli-deploy.command` (it ships the stale folder). Use only `deploy.command` / Git deploys of `netlify/functions`. In Netlify, restrict who can trigger deploys and keep "Branches: production only" so no branch deploy ever carries production secrets.

## Step 4 — Deploying the fix (only after you approve)
1. You review `docs/circle-wallet-security-patch.md` and the diff.
2. (Needs your separate approval; outside the authorised scope today) neutralise the stale copy `website-upload/netlify/functions/circle-wallet.js`. The simplest safe form is a fail-closed stub, so that even the wrong pipeline can never expose Circle:
   ```js
   // website-upload/netlify/functions/circle-wallet.js  (proposed replacement; NOT applied)
   exports.handler = async () => ({ statusCode: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
     body: JSON.stringify({ error: "This endpoint has moved. Please update the app." }) });
   ```
   (Longer term: delete the whole `website-upload/netlify/functions/` folder, which is also published as public static files, and retire `netlify-cli-deploy.command`.)
3. Deploy with `deploy.command`-style (functions = `netlify/functions`) from the branch only after you approve; confirm with the Step 1 check that the published deploy is the new one.
4. Rotate `ADMIN_SECRET` (it now guards the admin actions here and the treasury withdraw tool) to a long random value if there is any chance it was ever shared or logged.
5. Re-run the Step 2 review one week after.

## What I recommend you do first (my judgement, not an action)
1. Step 1 today. 2. Step 3A today (low cost). 3. If the stale version is live or anything looks off: Step 3B immediately. 4. Then approve the patch deployment (Step 4) so the app regains balance display with the new key.

---
## Update: stale copy neutralised in the repo (not deployed)
`website-upload/netlify/functions/circle-wallet.js` is now a fail-closed stub (always 503; no Circle code, secrets or network), verified by `tests/circle/stale-copy.test.js`. This changes the repository only. **Production is unchanged until you deploy.** Deploy only with `deploy.command` (functions = `netlify/functions`) after review, then re-run the Step 1 check to confirm the published deploy is the new one. If the stub were ever the function that gets deployed, the app's balance display would fail (503) but no funds could move.
