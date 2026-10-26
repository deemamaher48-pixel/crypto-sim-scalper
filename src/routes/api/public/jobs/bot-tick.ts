import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

// Background bot: runs every enabled account's bot (or open trade) even when no page is open.
export const Route = createFileRoute("/api/public/jobs/bot-tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authFailure = await authenticateCronRequest(request);
        if (authFailure) return authFailure;
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { tickUser } = await import("@/functions/bot.functions");
        const { tickBackgroundUser } = await import("@/functions/background.functions");
        const { data: services, error: serviceError } = await supabaseAdmin.from("paper_services").select("user_id,enabled,state");
        if (serviceError) throw serviceError;
        const [{ data: enabled }, { data: open }] = await Promise.all([
          supabaseAdmin.from("bot_settings").select("user_id").eq("enabled", true),
          supabaseAdmin.from("trades").select("user_id").eq("status", "open"),
        ]);
        const managed = new Set((services ?? []).map(s => s.user_id));
        const users = [...new Set([...(enabled ?? []), ...(open ?? [])].map((r) => r.user_id))].filter(u => !managed.has(u));
        const active = (services ?? []).filter(s => s.enabled || (s.state as { trades?: { closedAt?: string }[] }).trades?.some(t => !t.closedAt));
        const { mt5AutoTick } = await import("@/lib/mt5-autobot.server");
        const tasks = [...users.map(u => () => tickUser(u)), ...active.map(s => () => tickBackgroundUser(s.user_id)), () => mt5AutoTick()];
        const results: PromiseSettledResult<unknown>[] = [];
        for (const task of tasks) results.push(...await Promise.allSettled([task()]));
        const { trackLoop } = await import("@/lib/mt5-manager.server");
        await trackLoop(supabaseAdmin).catch(e => console.error("trackLoop", e));
        const { refreshRoadmap } = await import("@/lib/ai-roadmap.server");
        await refreshRoadmap(supabaseAdmin).catch(e => console.error("roadmap", e));
        // VPS heartbeat watchdog: alert once when MT5 updates stop for 3+ min, and once on recovery.
        try {
          const { data: st } = await supabaseAdmin.from("mt5_status").select("updated_at,payload").eq("id", 1).maybeSingle();
          const age = st ? Date.now() - new Date(st.updated_at).getTime() : Infinity;
          const rawDown = age > 3 * 60_000 || (st?.payload as { connected?: boolean } | null)?.connected === false;
          const { data: flag } = await supabaseAdmin.from("mt5_rate_limits").select("hits").eq("bucket", "alert:mt5_down").maybeSingle();
          const wasDown = (flag?.hits ?? 0) > 0;
          // Wine causes short freezes: only alert after the outage lasts 2+ consecutive ticks (~2 min).
          const { data: sus } = await supabaseAdmin.from("mt5_rate_limits").select("window_start").eq("bucket", "alert:mt5_suspect").maybeSingle();
          let down = wasDown ? rawDown : false;
          if (rawDown && !wasDown) {
            if (!sus) await supabaseAdmin.from("mt5_rate_limits").insert({ bucket: "alert:mt5_suspect", hits: 1, window_start: new Date().toISOString() });
            else if (Date.now() - new Date(sus.window_start).getTime() >= 100_000) down = true;
          } else if (!rawDown && sus) {
            await supabaseAdmin.from("mt5_rate_limits").delete().eq("bucket", "alert:mt5_suspect");
          }
          if (down !== wasDown) {
            await supabaseAdmin.from("mt5_rate_limits").delete().eq("bucket", "alert:mt5_suspect");
            await supabaseAdmin.from("mt5_rate_limits").delete().eq("bucket", "alert:mt5_down");
            await supabaseAdmin.from("mt5_rate_limits").insert({ bucket: "alert:mt5_down", hits: down ? 1 : 0, window_start: new Date().toISOString() });
            const { notifyOwners } = await import("@/lib/mt5-telegram.server");
            await notifyOwners(down ? "🚨 تنبيه: السيرفر (VPS) أو الميتاتريدر فاصل! البوت ما رح يقدر ينفذ صفقات لحتى يرجع." : "✅ رجع الاتصال مع الميتاتريدر، البوت شغال طبيعي.");
          }
        } catch (e) { console.error("mt5 watchdog", e); }
        const failed = results.filter((r) => r.status === "rejected").length;
        return Response.json({ users: tasks.length, failed });
      },
    },
  },
});
