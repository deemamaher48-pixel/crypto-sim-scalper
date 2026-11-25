import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { parseBrokerCandles, type Kline } from "@/lib/broker-candles";

// Candles come ONLY from the broker (Inzo via SimpleBridge -> relay -> mt5_status.payload.candles).
// No outside feeds: if broker candles are missing or stale the bot must not trade (fail-closed).
export const CANDLE_MAX_AGE_MS = 3 * 60_000;
let cache: { at: number; payload: unknown; updatedAt: string | null } | null = null;

async function readPayload() {
  if (cache && Date.now() - cache.at < 5_000) return cache;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
  cache = { at: Date.now(), payload: data?.payload ?? null, updatedAt: (data?.updated_at as string | undefined) ?? null };
  return cache;
}

export async function loadGoldKlines(data: { interval: string; maxAgeMs?: number; symbol?: "XAUUSD" | "US100" | "GER30" }): Promise<{ rows: Kline[]; source: "broker" }> {
  const { payload } = await readPayload();
  const rows = parseBrokerCandles(payload, data.interval, Date.now(), data.maxAgeMs ?? CANDLE_MAX_AGE_MS, data.symbol ?? "XAUUSD");
  if (!rows) throw new Error(`شموع البروكر ${data.symbol ?? ""} (${data.interval}) غير متوفرة أو قديمة — البوت ما بيدخل`);
  return { rows, source: "broker" };
}

/** Dashboard chart: broker candles only (signed-in users). */
export const getBrokerCandles = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ interval: z.enum(["1m", "15m", "1h", "4h"]), symbol: z.enum(["XAUUSD", "US100", "GER30"]).optional() }).parse(d))
  .handler(async ({ data }) => {
    const { payload } = await readPayload();
    const rows = parseBrokerCandles(payload, data.interval, Date.now(), Infinity, data.symbol ?? "XAUUSD") ?? [];
    const at = Number((payload as { candles_at?: number } | null)?.candles_at ?? 0);
    return { rows, ageSec: at ? Math.round((Date.now() - at) / 1000) : null };
  });
