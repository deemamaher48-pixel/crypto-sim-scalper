import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import { candleWatchdogState } from "@/lib/candle-watchdog";

// Background bot: runs every enabled account's bot (or open trade) even when no page is open.
export const Route = createFileRoute("/api/public/jobs/bot-tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authFailure = await authenticateCronRequest(request);
        if (authFailure) return authFailure;
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        // MT5 X DIAB is the only entry system; the old TURBO/SWING engines and AI roadmap no longer run.
        const { brainShadowTick } = await import("@/lib/brain/brain-shadow.server");
        const { scalpTick } = await import("@/lib/brain/scalp.server");
        const { momentumTick } = await import("@/lib/brain/momentum.server");
        const { newsTick } = await import("@/lib/brain/news.server");
        const { newsProtectionTick } = await import("@/lib/brain/news-protocol.server");
        try { await (supabaseAdmin.rpc as any)("mt5_expire_commands"); }
        catch (e) { console.error("expire commands", e); }
        // Safety precedes all entry runners, and remains active when news entries are switched off.
        try { await newsProtectionTick(supabaseAdmin); }
        catch (e) { console.error("news protection", e); }
        // Swing, scalp and momentum run independently: one failing never stops the others.
        const results = await Promise.allSettled([
          brainShadowTick(supabaseAdmin),
          scalpTick(supabaseAdmin),
          momentumTick(supabaseAdmin),
          newsTick(supabaseAdmin),
        ]);
        // VPS heartbeat watchdog: alert once when MT5 updates stop for 3+ min, and once on recovery.
        try {
          const { data: st } = await supabaseAdmin
            .from("mt5_status")
            .select("updated_at,payload")
            .eq("id", 1)
            .maybeSingle();
          const age = st ? Date.now() - new Date(st.updated_at).getTime() : Infinity;
          const rawDown =
            age > 3 * 60_000 ||
            (st?.payload as { connected?: boolean } | null)?.connected === false;
          const { data: flag } = await supabaseAdmin
            .from("mt5_rate_limits")
            .select("hits")
            .eq("bucket", "alert:mt5_down")
            .maybeSingle();
          const wasDown = (flag?.hits ?? 0) > 0;
          // Wine causes short freezes: only alert after the outage lasts 2+ consecutive ticks (~2 min).
          const { data: sus } = await supabaseAdmin
            .from("mt5_rate_limits")
            .select("window_start")
            .eq("bucket", "alert:mt5_suspect")
            .maybeSingle();
          let down = wasDown ? rawDown : false;
          if (rawDown && !wasDown) {
            if (!sus)
              await supabaseAdmin.from("mt5_rate_limits").insert({
                bucket: "alert:mt5_suspect",
                hits: 1,
                window_start: new Date().toISOString(),
              });
            else if (Date.now() - new Date(sus.window_start).getTime() >= 100_000) down = true;
          } else if (!rawDown && sus) {
            await supabaseAdmin.from("mt5_rate_limits").delete().eq("bucket", "alert:mt5_suspect");
          }
          if (down !== wasDown) {
            await supabaseAdmin.from("mt5_rate_limits").delete().eq("bucket", "alert:mt5_suspect");
            await supabaseAdmin.from("mt5_rate_limits").delete().eq("bucket", "alert:mt5_down");
            await supabaseAdmin.from("mt5_rate_limits").insert({
              bucket: "alert:mt5_down",
              hits: down ? 1 : 0,
              window_start: new Date().toISOString(),
            });
            const { notifyOwners } = await import("@/lib/mt5-telegram.server");
            await notifyOwners(
              down
                ? "◆ MT5 X DIAB ┃ 🚨 انقطاع\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\nالسيرفر أو الميتاتريدر فاصل.\n⏸️ ما في صفقات لحتى يرجع الاتصال."
                : "◆ MT5 X DIAB ┃ ✅ رجع الاتصال\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\nالميتاتريدر متصل والعقل شغّال طبيعي.",
            );
          }
        } catch (e) {
          console.error("mt5 watchdog", e);
        }
        // Broker candles watchdog: MT5 connected but Inzo candles stale => bot can't analyse; alert once + on recovery.
        try {
          const { data: st } = await supabaseAdmin
            .from("mt5_status")
            .select("payload")
            .eq("id", 1)
            .maybeSingle();
          const p = (st?.payload ?? {}) as { connected?: boolean; candles_at?: number };
          const stale = candleWatchdogState(p, Date.now());
          const { data: flag } = await supabaseAdmin
            .from("mt5_rate_limits")
            .select("hits")
            .eq("bucket", "alert:candles")
            .maybeSingle();
          const was = (flag?.hits ?? 0) > 0;
          if (stale !== null && stale !== was) {
            await supabaseAdmin.from("mt5_rate_limits").delete().eq("bucket", "alert:candles");
            await supabaseAdmin.from("mt5_rate_limits").insert({
              bucket: "alert:candles",
              hits: stale ? 1 : 0,
              window_start: new Date().toISOString(),
            });
            const { notifyOwners } = await import("@/lib/mt5-telegram.server");
            await notifyOwners(
              stale
                ? "◆ MT5 X DIAB ┃ ⚠️ الشموع واقفة\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\nشموع إنزو ما عم توصل.\n⏸️ الدخول موقّف لحتى ترجع — تأكّد إن SimpleBridge شغّال."
                : "◆ MT5 X DIAB ┃ ✅ الشموع رجعت\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\nالعقل رجع يحلل طبيعي.",
            );
          }
        } catch (e) {
          console.error("candles watchdog", e);
        }
        // Advisory broadcasts run after trading/protection, never before them.
        try {
          const { channelNewsTick } = await import("@/lib/channel-news.server");
          await channelNewsTick(supabaseAdmin);
        } catch (e) { console.error("channel news tick", e); }
        const failed = results.filter((r) => r.status === "rejected").length;
        return Response.json({ ok: true, failed });
      },
    },
  },
});
