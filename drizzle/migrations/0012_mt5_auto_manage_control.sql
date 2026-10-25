ALTER TABLE public.mt5_control
  ADD COLUMN IF NOT EXISTS auto_manage boolean NOT NULL DEFAULT true;