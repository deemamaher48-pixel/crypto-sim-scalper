import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

function syncEnv(env: unknown) {
  if (env && typeof env === "object" && typeof process !== "undefined") {
    for (const [k, v] of Object.entries(env as Record<string, unknown>)) {
      if (typeof v === "string" && process.env[k] === undefined) process.env[k] = v;
    }
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    // Cloudflare Workers (compat date < 2025-04-01) do not fill process.env from bindings; copy string secrets in.
    syncEnv(env);
    try {
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
  async scheduled(controller: unknown, env: unknown, ctx: unknown) {
    syncEnv(env);
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      try { await (supabaseAdmin.rpc as any)("mt5_expire_commands"); } catch (e) { console.error("expire commands", e); }
      const { brainShadowTick } = await import("@/lib/brain/brain-shadow.server");
      const { scalpTick } = await import("@/lib/brain/scalp.server");
      const { momentumTick } = await import("@/lib/brain/momentum.server");
      const { newsTick } = await import("@/lib/brain/news.server");
      const { newsProtectionTick } = await import("@/lib/brain/news-protocol.server");
      const { candleWatchdogState } = await import("@/lib/candle-watchdog");

      try { await newsProtectionTick(supabaseAdmin); }
      catch (e) { console.error("news protection", e); }

      await Promise.allSettled([
        brainShadowTick(supabaseAdmin),
        scalpTick(supabaseAdmin),
        momentumTick(supabaseAdmin),
        newsTick(supabaseAdmin),
      ]);

      // VPS heartbeat watchdog
      try {
        const { data: st } = await supabaseAdmin.from("mt5_status").select("updated_at,payload").eq("id", 1).maybeSingle();
        const age = st ? Date.now() - new Date(st.updated_at).getTime() : Infinity;
        const rawDown = age > 3 * 60_000 || (st?.payload as { connected?: boolean } | null)?.connected === false;
        const { data: flag } = await supabaseAdmin.from("mt5_rate_limits").select("hits").eq("bucket", "alert:mt5_down").maybeSingle();
        const wasDown = (flag?.hits ?? 0) > 0;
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
          await notifyOwners(down
            ? "◆ MT5 X DIAB ┃ 🚨 انقطاع\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\nالسيرفر أو الميتاتريدر فاصل.\n⏸️ ما في صفقات لحتى يرجع الاتصال."
            : "◆ MT5 X DIAB ┃ ✅ رجع الاتصال\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\nالميتاتريدر متصل والعقل شغّال طبيعي.");
        }
      } catch (e) { console.error("mt5 watchdog", e); }
      // Channel news advisories: isolated, never affects trading.
      try {
        const { channelNewsTick } = await import("@/lib/channel-news.server");
        await channelNewsTick(supabaseAdmin);
      } catch (e) { console.error("channel news tick", e); }
      // Broker candles watchdog
      try {
        const { data: st } = await supabaseAdmin.from("mt5_status").select("payload").eq("id", 1).maybeSingle();
        const p = (st?.payload ?? {}) as { connected?: boolean; candles_at?: number };
        const stale = candleWatchdogState(p, Date.now());
        const { data: flag } = await supabaseAdmin.from("mt5_rate_limits").select("hits").eq("bucket", "alert:candles").maybeSingle();
        const was = (flag?.hits ?? 0) > 0;
        if (stale !== null && stale !== was) {
          await supabaseAdmin.from("mt5_rate_limits").delete().eq("bucket", "alert:candles");
          await supabaseAdmin.from("mt5_rate_limits").insert({ bucket: "alert:candles", hits: stale ? 1 : 0, window_start: new Date().toISOString() });
          const { notifyOwners } = await import("@/lib/mt5-telegram.server");
          await notifyOwners(stale
            ? "◆ MT5 X DIAB ┃ ⚠️ الشموع واقفة\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\nشموع إنزو ما عم توصل.\n⏸️ الدخول موقّف لحتى ترجع — تأكّد إن SimpleBridge شغّال."
            : "◆ MT5 X DIAB ┃ ✅ الشموع رجعت\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\nالعقل رجع يحلل طبيعي.");
        }
      } catch (e) { console.error("candles watchdog", e); }
    } catch (error) {
      console.error("Scheduled worker tick failed:", error);
    }
  },
};
