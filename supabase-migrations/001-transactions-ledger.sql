-- ============================================================
-- TchotchoPay — Migration 001: Double-Entry Transactions Ledger
-- Run in Supabase SQL Editor:
--   Dashboard → SQL Editor → New query → paste → Run
--
-- This migration creates the central financial ledger.
-- Every money movement (deposit, withdrawal, transfer, fee, refund)
-- must write a row here. The users.usdc_balance column is a cache;
-- this table is the source of truth for reconciliation.
-- ============================================================

-- ── 1. TRANSACTIONS table ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS transactions (
  id                  uuid        DEFAULT gen_random_uuid() PRIMARY KEY,

  -- Who initiated this transaction
  user_id             uuid        NOT NULL REFERENCES users(id) ON DELETE RESTRICT,

  -- Transaction classification
  type                text        NOT NULL,
  -- Allowed values:
  --   'deposit'        — funds loaded from card/bank into TchotchoPay wallet
  --   'withdrawal'     — funds sent out (MonCash, NatCash, bank transfer)
  --   'transfer_out'   — P2P send to another TchotchoPay user
  --   'transfer_in'    — P2P receive from another TchotchoPay user
  --   'topup'          — mobile top-up (Digicel/Natcom)
  --   'fee'            — platform or provider fee
  --   'refund'         — reversal of a previous transaction
  --   'adjustment'     — manual correction by admin

  status              text        NOT NULL DEFAULT 'pending',
  -- Allowed values: 'pending' | 'processing' | 'completed' | 'failed' | 'reversed'

  -- Amount in USD (always positive; direction is implied by type)
  amount_usd          numeric(14, 6) NOT NULL CHECK (amount_usd >= 0),

  -- Fee charged on this transaction (may be 0)
  fee_usd             numeric(14, 6) NOT NULL DEFAULT 0 CHECK (fee_usd >= 0),

  -- Net amount credited/debited to user (amount_usd minus fee for outbound,
  -- amount_usd minus fee for deposits, etc.)
  net_amount_usd      numeric(14, 6) NOT NULL CHECK (net_amount_usd >= 0),

  -- Balance snapshot — required for double-entry audit trail
  balance_before      numeric(14, 6) NOT NULL,  -- user's usdc_balance before this tx
  balance_after       numeric(14, 6) NOT NULL,  -- user's usdc_balance after this tx

  -- External provider references (at least one should be non-null for real transactions)
  stripe_payment_intent_id  text UNIQUE,         -- Stripe PI id (pi_xxx)
  circle_transaction_id     text,                -- Circle transfer/transaction id
  circle_wallet_id          text,                -- Source or destination Circle wallet
  twilio_service_sid        text,                -- Twilio Verify SID (OTP flows)

  -- For withdrawals/transfers: where money went
  recipient_phone     text,                      -- MonCash/NatCash phone
  recipient_wallet    text,                      -- Destination wallet address
  recipient_user_id   uuid REFERENCES users(id), -- For internal P2P transfers

  -- For deposits: provider used
  payment_method      text,                      -- 'card' | 'ach' | 'wire' | 'agent_cash'

  -- Human-readable description shown to user
  description         text,

  -- Linked transaction (for refunds, transfer pairs, fee rows)
  related_transaction_id  uuid REFERENCES transactions(id),

  -- Idempotency — prevents double-processing the same external event
  idempotency_key     text UNIQUE,               -- e.g. "stripe:{pi.id}" or "circle:{transfer.id}"

  -- Metadata for reconciliation
  provider_data       jsonb,                     -- Raw provider response (redact PII before storing)
  error_message       text,                      -- Failure reason if status = 'failed'
  processed_by        text,                      -- 'webhook' | 'manual' | 'migration'

  -- Timestamps
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  failed_at           timestamptz
);

-- ── 2. Indexes ────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_transactions_user_created
  ON transactions (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_type_status
  ON transactions (type, status);

CREATE INDEX IF NOT EXISTS idx_transactions_stripe_pi
  ON transactions (stripe_payment_intent_id)
  WHERE stripe_payment_intent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_idempotency
  ON transactions (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_created_at
  ON transactions (created_at DESC);

-- ── 3. Auto-update updated_at ──────────────────────────────────────
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS transactions_set_updated_at ON transactions;
CREATE TRIGGER transactions_set_updated_at
  BEFORE UPDATE ON transactions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ── 4. Row Level Security ──────────────────────────────────────────
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;

-- Users can only read their own transactions (via authenticated Supabase client)
-- Netlify functions use service_role key which bypasses RLS (correct behavior)
DROP POLICY IF EXISTS "users_read_own_transactions" ON transactions;
CREATE POLICY "users_read_own_transactions"
  ON transactions FOR SELECT
  USING (auth.uid()::text = user_id::text);

-- No direct INSERT/UPDATE/DELETE from client — only via service_role (functions)
DROP POLICY IF EXISTS "no_client_write" ON transactions;
CREATE POLICY "no_client_write"
  ON transactions FOR INSERT
  WITH CHECK (false);

-- ── 5. Atomic balance deduction function ──────────────────────────
-- Call this instead of doing a SELECT then PATCH in application code.
-- Returns the new balance, or raises an exception if insufficient funds.
-- The caller (Netlify function) passes the transaction details and this
-- function atomically deducts, inserts the ledger row, and returns the result.
CREATE OR REPLACE FUNCTION deduct_balance_atomic(
  p_user_id       uuid,
  p_amount        numeric,
  p_fee           numeric,
  p_type          text,
  p_description   text,
  p_idempotency   text,
  p_recipient_phone  text DEFAULT NULL,
  p_provider_data    jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_current   numeric;
  v_new       numeric;
  v_net       numeric;
  v_tx_id     uuid;
BEGIN
  -- Lock the user row for the duration of this transaction
  SELECT usdc_balance INTO v_current
  FROM users
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found: %', p_user_id;
  END IF;

  v_net := p_amount + p_fee;

  IF v_current < v_net THEN
    RAISE EXCEPTION 'Insufficient balance: has %, needs %', v_current, v_net;
  END IF;

  v_new := v_current - v_net;

  -- Update user balance
  UPDATE users SET usdc_balance = v_new, updated_at = now()
  WHERE id = p_user_id;

  -- Insert ledger row
  INSERT INTO transactions (
    user_id, type, status, amount_usd, fee_usd, net_amount_usd,
    balance_before, balance_after, description, idempotency_key,
    recipient_phone, provider_data, processed_by, completed_at
  ) VALUES (
    p_user_id, p_type, 'completed', p_amount, p_fee, v_net,
    v_current, v_new, p_description, p_idempotency,
    p_recipient_phone, p_provider_data, 'function', now()
  ) RETURNING id INTO v_tx_id;

  RETURN jsonb_build_object(
    'transactionId', v_tx_id,
    'balanceBefore', v_current,
    'balanceAfter',  v_new,
    'deducted',      v_net
  );
END;
$$;

-- ── 6. Atomic balance credit function ─────────────────────────────
-- Used by stripe-deposit-webhook.js after successful payment.
CREATE OR REPLACE FUNCTION credit_balance_atomic(
  p_user_id           uuid,
  p_amount            numeric,
  p_fee               numeric,
  p_type              text,
  p_description       text,
  p_idempotency_key   text,
  p_stripe_pi_id      text DEFAULT NULL,
  p_circle_tx_id      text DEFAULT NULL,
  p_provider_data     jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_current   numeric;
  v_net       numeric;
  v_new       numeric;
  v_tx_id     uuid;
BEGIN
  -- Check idempotency FIRST — if we already processed this, return early
  SELECT id INTO v_tx_id
  FROM transactions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    -- Already processed — return existing result
    SELECT balance_after INTO v_new FROM transactions WHERE id = v_tx_id;
    RETURN jsonb_build_object(
      'transactionId', v_tx_id,
      'duplicate',     true,
      'balanceAfter',  v_new
    );
  END IF;

  -- Lock the user row
  SELECT usdc_balance INTO v_current
  FROM users
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found: %', p_user_id;
  END IF;

  v_net := p_amount - p_fee;
  IF v_net < 0 THEN v_net := 0; END IF;
  v_new := v_current + v_net;

  -- Update user balance
  UPDATE users
  SET usdc_balance    = v_new,
      last_deposit_at = now(),
      last_stripe_pi  = COALESCE(p_stripe_pi_id, last_stripe_pi),
      updated_at      = now()
  WHERE id = p_user_id;

  -- Insert ledger row
  INSERT INTO transactions (
    user_id, type, status, amount_usd, fee_usd, net_amount_usd,
    balance_before, balance_after,
    stripe_payment_intent_id, circle_transaction_id,
    description, idempotency_key, provider_data,
    processed_by, completed_at
  ) VALUES (
    p_user_id, p_type, 'completed', p_amount, p_fee, v_net,
    v_current, v_new,
    p_stripe_pi_id, p_circle_tx_id,
    p_description, p_idempotency_key, p_provider_data,
    'webhook', now()
  ) RETURNING id INTO v_tx_id;

  RETURN jsonb_build_object(
    'transactionId', v_tx_id,
    'duplicate',     false,
    'balanceBefore', v_current,
    'balanceAfter',  v_new,
    'credited',      v_net
  );
END;
$$;

-- ── 7. Grant permissions ───────────────────────────────────────────
GRANT SELECT ON public.transactions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.transactions TO service_role;

-- ── 8. Verification query (run after migration) ────────────────────
-- SELECT table_name, row_security
-- FROM information_schema.tables
-- WHERE table_name = 'transactions' AND table_schema = 'public';
--
-- SELECT routine_name FROM information_schema.routines
-- WHERE routine_schema = 'public'
--   AND routine_name IN ('deduct_balance_atomic', 'credit_balance_atomic');
