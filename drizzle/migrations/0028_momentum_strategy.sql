ALTER TABLE public.mt5_control ADD COLUMN IF NOT EXISTS momentum_enabled boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS momentum_analysis_status text, ADD COLUMN IF NOT EXISTS momentum_analysis_at timestamptz;
ALTER TABLE public.brain_signals DROP CONSTRAINT IF EXISTS brain_signals_strategy_check;
ALTER TABLE public.brain_signals ADD CONSTRAINT brain_signals_strategy_check CHECK (strategy = ANY (ARRAY['swing','scalp','momentum']));
ALTER TABLE public.brain_signals DROP CONSTRAINT IF EXISTS brain_signals_scalp_bar_check;
ALTER TABLE public.brain_signals ADD CONSTRAINT brain_signals_scalp_bar_check CHECK (strategy = 'swing' OR bar_time IS NOT NULL);
ALTER TABLE public.mt5_trade_pnl DROP CONSTRAINT IF EXISTS mt5_trade_pnl_strategy_check;
ALTER TABLE public.mt5_trade_pnl ADD CONSTRAINT mt5_trade_pnl_strategy_check CHECK (strategy = ANY (ARRAY['swing','scalp','momentum']));
CREATE UNIQUE INDEX IF NOT EXISTS brain_signals_momentum_bar ON public.brain_signals (symbol, execution_mode, bar_time) WHERE strategy = 'momentum';