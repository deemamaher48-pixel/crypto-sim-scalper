CREATE TABLE public.channel_signals (
  ticket bigint PRIMARY KEY,
  symbol text NOT NULL,
  side text NOT NULL CHECK (side IN ('BUY','SELL')),
  strategy text NOT NULL DEFAULT 'swing',
  lot numeric,
  entry numeric NOT NULL,
  sl numeric,
  current_sl numeric,
  tp numeric,
  sl_pts numeric,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','secured','closed')),
  message_id bigint,
  last_broadcast_r numeric NOT NULL DEFAULT 0,
  close_price numeric,
  realized_pnl numeric,
  r_multiple numeric,
  close_kind text CHECK (close_kind IN ('tp','sl','be','trail','manual')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE INDEX channel_signals_open_idx ON public.channel_signals (symbol) WHERE status <> 'closed';
GRANT ALL ON public.channel_signals TO service_role;
REVOKE ALL ON public.channel_signals FROM anon, authenticated;
ALTER TABLE public.channel_signals ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.channel_signal_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket bigint NOT NULL REFERENCES public.channel_signals(ticket) ON DELETE CASCADE,
  event_key text NOT NULL,
  status text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','sent','failed')),
  message_id bigint,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT channel_signal_events_ticket_event_key UNIQUE (ticket, event_key)
);
GRANT ALL ON public.channel_signal_events TO service_role;
REVOKE ALL ON public.channel_signal_events FROM anon, authenticated;
ALTER TABLE public.channel_signal_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.mt5_control ADD COLUMN channel_broadcast_enabled boolean NOT NULL DEFAULT false;