ALTER TABLE public.mt5_control ADD COLUMN IF NOT EXISTS brain_mode text NOT NULL DEFAULT 'shadow';
CREATE TABLE public.brain_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  symbol text NOT NULL, side text NOT NULL, type text NOT NULL, regime text NOT NULL,
  entry numeric NOT NULL, stop numeric NOT NULL, target numeric NOT NULL, sl_pts numeric NOT NULL,
  score int NOT NULL, lot numeric NOT NULL, why text NOT NULL DEFAULT '',
  outcome text, resolved_at timestamptz
);
GRANT SELECT ON public.brain_signals TO authenticated;
GRANT ALL ON public.brain_signals TO service_role;
ALTER TABLE public.brain_signals ENABLE ROW LEVEL SECURITY;
CREATE POLICY "signed in read brain signals" ON public.brain_signals FOR SELECT TO authenticated USING (true);