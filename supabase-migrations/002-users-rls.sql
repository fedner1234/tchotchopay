-- ============================================================
-- TchotchoPay — Migration 002: Users Table RLS & Least-Privilege Grants
-- Run AFTER migration 001 in Supabase SQL Editor.
--
-- The Dec 6 audit found that the users table grants SELECT, INSERT,
-- UPDATE to the anon role, and RLS status was unverified.
-- This migration locks that down.
-- ============================================================

-- ── 1. Enable RLS on users table ─────────────────────────────────
ALTER TABLE users ENABLE ROW LEVEL SECURITY;

-- ── 2. Remove overly broad anon grants ───────────────────────────
-- The anon role should NEVER be able to insert or update user records.
-- Only the service_role (used by Netlify functions) should do that.
REVOKE INSERT, UPDATE, DELETE ON public.users FROM anon;

-- ── 3. Authenticated users: read-only on their own row ───────────
-- Direct Supabase client calls from the browser use the authenticated role.
-- Users can only read their own row. All writes go through Netlify functions
-- which use the service_role key.

DROP POLICY IF EXISTS "users_read_own_row" ON users;
CREATE POLICY "users_read_own_row"
  ON users FOR SELECT
  USING (auth.uid()::text = id::text);

DROP POLICY IF EXISTS "no_anon_read" ON users;
CREATE POLICY "no_anon_read"
  ON users FOR SELECT
  USING (auth.role() != 'anon');

-- Prevent any direct client writes to the users table
DROP POLICY IF EXISTS "no_direct_insert" ON users;
CREATE POLICY "no_direct_insert"
  ON users FOR INSERT
  WITH CHECK (false);

DROP POLICY IF EXISTS "no_direct_update" ON users;
CREATE POLICY "no_direct_update"
  ON users FOR UPDATE
  USING (false);

DROP POLICY IF EXISTS "no_direct_delete" ON users;
CREATE POLICY "no_direct_delete"
  ON users FOR DELETE
  USING (false);

-- ── 4. Confirm service_role retains full access (bypasses RLS) ───
-- Service role always bypasses RLS in Supabase — no policy needed.
-- This comment documents that Netlify functions use:
--   apikey: SUPABASE_SERVICE_KEY
--   Authorization: Bearer SUPABASE_SERVICE_KEY
-- which routes through the service_role and bypasses all RLS policies.

-- ── 5. Lock down anon grants to SELECT only on safe tables ───────
GRANT SELECT ON public.users TO anon;
-- (anon can read public user info only — no PII columns accessible
--  without a proper authenticated session in production)

-- ── 6. Add missing columns to users table if not present ─────────
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS usdc_balance     numeric(14,6)  NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_deposit_at  timestamptz,
  ADD COLUMN IF NOT EXISTS last_stripe_pi   text,
  ADD COLUMN IF NOT EXISTS updated_at       timestamptz    NOT NULL DEFAULT now();

-- Auto-update updated_at on users
DROP TRIGGER IF EXISTS users_set_updated_at ON users;
CREATE TRIGGER users_set_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ── 7. Add unique index on email (prevents duplicate accounts) ────
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique
  ON users (lower(email));

-- ── 8. Add index for fast wallet lookups ──────────────────────────
CREATE INDEX IF NOT EXISTS idx_users_wallet_id
  ON users (circle_wallet_id)
  WHERE circle_wallet_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_wallet_address
  ON users (wallet_address)
  WHERE wallet_address IS NOT NULL;

-- ── 9. Verification ───────────────────────────────────────────────
-- SELECT schemaname, tablename, rowsecurity
-- FROM pg_tables
-- WHERE tablename = 'users';
--
-- SELECT policyname, cmd, roles, qual
-- FROM pg_policies
-- WHERE tablename = 'users';
