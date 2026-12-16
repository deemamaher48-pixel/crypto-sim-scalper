import { z } from "zod";
import { parseBrokerCandles } from "../broker-candles";
import { BOT_SYMBOLS } from "../symbol-config";
import { trend4h } from "./htf";
import { hourlyBias } from "./entry-policy";
import { classifyRegime } from "./regime";
import { advisorPositions, localAdvice } from "./advisor";


/** Owner-only caller; reads broker context, never writes orders or controls. */
export async function advisePositions(): Promise<string> {
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const { data: allowed, error: limitError } = await db.rpc("mt5_rate_hit", {
    p_bucket: "advisor:owner", p_max: 1, p_window_sec: 60,
  });
  if (limitError || !allowed) return "◆ <b>MT5 X DIAB</b> ┃ 💡 المستشار\n⏳ انتظر دقيقة قبل طلب تحليل جديد.";
  const { data: row, error } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
  const now = Date.now();
  const age = row ? now - Date.parse(row.updated_at) : Infinity;
  const parsed = z.object({ connected: z.boolean(), positions: z.unknown(), balance: z.number(), equity: z.number(), candles: z.unknown(), candles_at: z.number() }).safeParse(row?.payload);
  if (error || !row || age < 0 || age > 60_000 || !parsed.success || !parsed.data.connected)
    return "◆ <b>MT5 X DIAB</b> ┃ 💡 المستشار\n⚠️ بيانات الوسيط قديمة أو الاتصال مقطوع — لا تحليل موثوق الآن.";
  const p = parsed.data;
  const positions = advisorPositions(p.positions);
  const market = BOT_SYMBOLS.map((symbol) => {
    const h4 = parseBrokerCandles(p, "4h", now, 60_000, symbol)?.filter((b) => (b.time + 14400) * 1000 <= now);
    const h1 = parseBrokerCandles(p, "1h", now, 60_000, symbol)?.filter((b) => (b.time + 3600) * 1000 <= now);
    const m15 = parseBrokerCandles(p, "15m", now, 60_000, symbol)?.filter((b) => (b.time + 900) * 1000 <= now);
    return { symbol, h4: h4 ? trend4h(h4) : null, h1: h1 ? hourlyBias(h1)?.side ?? null : null,
      regime: h4 && h1 ? classifyRegime(h4, h1) : null,
      closedM15: m15?.slice(-4) ?? [], fresh: !!h4 && !!h1 && !!m15 };
  });
  if (market.every((m) => !m.fresh)) return "◆ <b>MT5 X DIAB</b> ┃ 💡 المستشار\n⚠️ الشموع غير حديثة — المستشار لا يخمّن اتجاه السوق.";
  const text = localAdvice(positions, market, p.balance, p.equity);
  const at = new Date(row.updated_at).toLocaleTimeString("en-GB", { timeZone: "Asia/Damascus", hour: "2-digit", minute: "2-digit" });
  return `◆ <b>MT5 X DIAB</b> ┃ 💡 المستشار · <code>${at}</code> دمشق\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n${text}`;
}
