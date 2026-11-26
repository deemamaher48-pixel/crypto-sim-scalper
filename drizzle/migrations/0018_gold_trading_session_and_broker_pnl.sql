ALTER TABLE public.mt5_control ADD COLUMN trading_started_at timestamptz, ADD COLUMN starting_balance numeric;
ALTER TABLE public.brain_signals ADD COLUMN execution_mode text NOT NULL DEFAULT 'legacy', ADD COLUMN command_id uuid, ADD COLUMN broker_ticket bigint, ADD COLUMN realized_pnl numeric;
CREATE TABLE public.mt5_trade_pnl (session_started_at timestamptz NOT NULL, ticket bigint NOT NULL, day date NOT NULL, profit numeric NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (session_started_at,ticket,day));
GRANT ALL ON public.mt5_trade_pnl TO service_role;
REVOKE ALL ON public.mt5_trade_pnl FROM anon, authenticated;
ALTER TABLE public.mt5_trade_pnl ENABLE ROW LEVEL SECURITY;