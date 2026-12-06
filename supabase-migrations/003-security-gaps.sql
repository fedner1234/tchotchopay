-- Migration 003: Security gap fixes
-- Run AFTER 001 and 002.
--
-- Fixes two gaps identified in Phase 2 audit:
--   1. deduct_balance_atomic had no idempotency pre-check (could double-deduct on retry)
--   2. transactions RLS was missing UPDATE and DELETE policies (clients could patch/delete rows)

-- ─────────────────────────────────────────────────────────────────
-- 1. Add UPDATE and DELETE RLS policies to transactions
--    Service role already has full access (bypasses RLS).
--    These block any authenticated or anon client from modifying
--    or deleting transaction rows directly.
-- ─────────────────────────────────────────────────────────────────
CREATE POLICY "no_client_update"
  ON public.transactions
  FOR UPDATE
  USING (false);

CREATE POLICY "no_client_delete"
  ON public.transactions
  FOR DELETE
  USING (false);

-- ─────────────────────────────────────────────────────────────────
-- 2. Replace deduct_balance_atomic with idempotency-safe version
--
--    Original: no idempotency pre-check — if the same idempotency_key
--    was submitted twice (e.g. a network retry), the balance would be
--    deducted twice.
--
--    Fixed: check for existing idempotency_key first. If found,
--    return { duplicate: true } without touching the balance — same
--    behaviour as credit_balance_atomic.
-- ─────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.deduct_balance_atomic(
  p_user_id        UUID,
  p_amount         NUMERIC,
  p_idempotency_key TEXT,
  p_description    TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_balance_before NUMERIC;
  v_balance_after  NUMERIC;
BEGIN
  -- Idempotency pre-check: return early if already processed
  IF EXISTS (
    SELECT 1 FROM transactions
    WHERE idempotency_key = p_idempotency_key
  ) THEN
    RETURN jsonb_build_object('duplicate', true);
  END IF;

  -- Row-level lock on the user row to prevent concurrent double-deduct
  SELECT usdc_balance INTO v_balance_before
  FROM users
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found: %', p_user_id;
  END IF;

  IF v_balance_before < p_amount THEN
    RAISE EXCEPTION 'Insufficient balance: have %, need %', v_balance_before, p_amount;
  END IF;

  v_balance_after := v_balance_before - p_amount;

  -- Deduct balance
  UPDATE users
  SET usdc_balance = v_balance_after,
      updated_at   = NOW()
  WHERE id = p_user_id;

  -- Write audit row
  INSERT INTO transactions (
    user_id,
    amount_usdc,
    type,
    description,
    idempotency_key,
    balance_before,
    balance_after,
    created_at
  ) VALUES (
    p_user_id,
    -p_amount,
    'debit',
    COALESCE(p_description, 'Debit'),
    p_idempotency_key,
    v_balance_before,
    v_balance_after,
    NOW()
  );

  RETURN jsonb_build_object(
    'duplicate',       false,
    'balance_before',  v_balance_before,
    'balance_after',   v_balance_after
  );
END;
$$;

-- Grant execute to service_role only (same as 001)
REVOKE EXECUTE ON FUNCTION public.deduct_balance_atomic FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.deduct_balance_atomic TO service_role;
