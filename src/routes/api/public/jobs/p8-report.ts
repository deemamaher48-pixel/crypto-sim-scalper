import { createFileRoute } from '@tanstack/react-router';
import { authenticateCronRequest } from '@/integrations/supabase/cron-auth';
import { p8Report, sendP8Once } from '@/lib/p8-monitor.server';
export const Route = createFileRoute('/api/public/jobs/p8-report')({
  server: { handlers: { POST: async ({ request }) => {
    const denied = await authenticateCronRequest(request);
    if (denied) return denied;
    const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
    const now = new Date();
    const report = await p8Report(db, now);
    await sendP8Once(db, `weekly-report:${now.toISOString().slice(0, 10)}`, report);
    return Response.json({ ok: true });
  } } },
});
