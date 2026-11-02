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
        const { mt5AutoTick } = await import("@/lib/mt5-autobot.server");
        const results = await Promise.allSettled([mt5AutoTick()]);
        const { trackLoop } = await import("@/lib/mt5-manager.server");
        await trackLoop(supabaseAdmin).catch(e => console.error("trackLoop", e));
        const { refreshRoadmap } = await import("@/lib/ai-roadmap.server");
        await refreshRoadmap(supabaseAdmin).catch(e => console.error("roadmap", e));
        const { brainShadowTick } = await import("@/lib/brain/brain-shadow.server");
        await brainShadowTick(supabaseAdmin).catch(e => console.error("brain shadow", e));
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
        // Broker candles watchdog: MT5 connected but Inzo candles stale => bot can't analyse; alert once + on recovery.
        try {
          const { data: st } = await supabaseAdmin.from("mt5_status").select("payload").eq("id", 1).maybeSingle();
          const p = (st?.payload ?? {}) as { connected?: boolean; candles_at?: number };
          const stale = p.connected !== false && (!p.candles_at || Date.now() - p.candles_at > 3 * 60_000);
          const { data: flag } = await supabaseAdmin.from("mt5_rate_limits").select("hits").eq("bucket", "alert:candles").maybeSingle();
          const was = (flag?.hits ?? 0) > 0;
          if (stale !== was) {
            await supabaseAdmin.from("mt5_rate_limits").delete().eq("bucket", "alert:candles");
            await supabaseAdmin.from("mt5_rate_limits").insert({ bucket: "alert:candles", hits: stale ? 1 : 0, window_start: new Date().toISOString() });
            const { notifyOwners } = await import("@/lib/mt5-telegram.server");
            await notifyOwners(stale ? "⚠️ شموع إنزو ما عم توصل من الإكسبيرت — البوت واقف عن الدخول لحتى ترجع. تأكدي إن SimpleBridge الجديد شغال." : "✅ رجعت شموع إنزو توصل، البوت عم يحلل طبيعي.");
          }
        } catch (e) { console.error("candles watchdog", e); }
        const failed = results.filter((r) => r.status === "rejected").length;
        return Response.json({ ok: true, failed });
      },
    },
  },
});
