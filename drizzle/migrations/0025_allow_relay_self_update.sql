ALTER TABLE public.vps_tasks DROP CONSTRAINT vps_tasks_task_check;
ALTER TABLE public.vps_tasks ADD CONSTRAINT vps_tasks_task_check CHECK (task IN ('HEALTH', 'LOGS', 'RESTART_MT5', 'UPDATE_EA', 'UPDATE_RELAY'));
CREATE UNIQUE INDEX vps_tasks_one_disruptive_pending ON public.vps_tasks ((true)) WHERE task IN ('RESTART_MT5', 'UPDATE_EA', 'UPDATE_RELAY') AND status IN ('pending', 'leased');