ALTER TABLE public.brain_signals ADD COLUMN strategy text NOT NULL DEFAULT 'swing', ADD COLUMN bar_time bigint;
ALTER TABLE public.brain_signals ADD CONSTRAINT brain_signals_strategy_check CHECK (strategy IN ('swing','scalp'));
DROP INDEX IF EXISTS public.brain_signals_hourly_execution;
CREATE UNIQUE INDEX brain_signals_hourly_execution ON public.brain_signals (symbol, execution_mode, (date_trunc('hour', created_at AT TIME ZONE 'UTC'))) WHERE execution_mode IN ('live','shadow') AND strategy = 'swing';
CREATE UNIQUE INDEX brain_signals_scalp_bar ON public.brain_signals (symbol, execution_mode, bar_time) WHERE strategy = 'scalp';
ALTER TABLE public.brain_signals ADD CONSTRAINT brain_signals_scalp_bar_check CHECK (strategy <> 'scalp' OR bar_time IS NOT NULL);
ALTER TABLE public.mt5_trade_pnl ADD COLUMN strategy text NOT NULL DEFAULT 'swing';
ALTER TABLE public.mt5_trade_pnl ADD CONSTRAINT mt5_trade_pnl_strategy_check CHECK (strategy IN ('swing','scalp'));
ALTER TABLE public.mt5_control ADD COLUMN scalp_enabled boolean NOT NULL DEFAULT false, ADD COLUMN scalp_analysis_status text, ADD COLUMN scalp_analysis_at timestamptz;