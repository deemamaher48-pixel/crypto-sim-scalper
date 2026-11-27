CREATE TABLE public.vps_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task text NOT NULL CHECK (task IN ('HEALTH','LOGS','RESTART_MT5','UPDATE_EA')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','leased','done','failed','expired')),
  result text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '5 minutes',
  leased_at timestamptz,
  reported_at timestamptz
);
CREATE INDEX vps_tasks_status_idx ON public.vps_tasks (status, created_at);
GRANT ALL ON public.vps_tasks TO service_role;
REVOKE ALL ON public.vps_tasks FROM anon, authenticated;
ALTER TABLE public.vps_tasks ENABLE ROW LEVEL SECURITY;