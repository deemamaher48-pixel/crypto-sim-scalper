ALTER TABLE public.mt5_control ADD COLUMN IF NOT EXISTS gold_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE public.mt5_control ADD COLUMN IF NOT EXISTS nas_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE public.mt5_control ADD COLUMN IF NOT EXISTS nas_lot numeric NOT NULL DEFAULT 0.01;