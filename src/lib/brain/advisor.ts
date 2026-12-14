import { z } from "zod";
import { symbolOf } from "../symbol-config";
export const AdvisorPosition = z.object({
  symbol: z.string(), type: z.enum(["BUY", "SELL"]), ticket: z.number().positive(),
  volume: z.number().positive(), price_open: z.number().positive(),
  price_current: z.number().positive(), sl: z.number(), tp: z.number(),
  profit: z.number(), comment: z.string().default(""),
});
export type AdvisorPosition = z.infer<typeof AdvisorPosition>;
export function advisorPositions(raw: unknown): AdvisorPosition[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row) => {
    const p = AdvisorPosition.safeParse(row);
    return p.success && symbolOf(p.data.symbol) && p.data.comment.startsWith("brain") ? [p.data] : [];
  });
}
export function netLots(pos: AdvisorPosition[]): Record<string, number> {
  const net: Record<string, number> = {};
  for (const p of pos) {
    const sym = symbolOf(p.symbol)!;
    net[sym] = Number(((net[sym] ?? 0) + p.volume * (p.type === "BUY" ? 1 : -1)).toFixed(4));
  }
  return net;
}
export function hasConflict(pos: AdvisorPosition[], symbol: string, side: string): boolean {
  const sym = symbolOf(symbol);
  return !!sym && pos.some((p) => symbolOf(p.symbol) === sym && p.type !== side);
}

type Trend = "long" | "short" | null;
export type AdvisorMarket = { symbol: string; h4: Trend; h1: Trend; regime: { kind: string } | null };
const LBL: Record<string, string> = { XAUUSD: "الذهب", XAGUSD: "الفضة" };
const tr = (s: Trend) => (s === "long" ? "صاعد" : s === "short" ? "هابط" : "غير محسوم");
const money = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}$`;
/** Local rule-based advisory text; read-only, no external AI. */
export function localAdvice(pos: AdvisorPosition[], market: AdvisorMarket[], balance: number, equity: number): string {
  const out: string[] = [`💰 الرصيد ${balance.toFixed(2)}$ · العائم ${money(equity - balance)}`, "", "📈 السوق:"];
  for (const m of market) out.push(`• ${LBL[m.symbol] ?? m.symbol}: 4H ${tr(m.h4)} · 1H ${tr(m.h1)}${m.regime ? ` · ${m.regime.kind}` : ""}`);
  out.push("", "📂 الصفقات:");
  if (!pos.length) out.push("• ما في صفقات بوت مفتوحة.");
  for (const p of pos) {
    const sym = symbolOf(p.symbol)!; const dir = p.type === "BUY" ? 1 : -1;
    const h4 = market.find((m) => m.symbol === sym)?.h4 ?? null;
    const align = h4 == null ? "اتجاه 4H غير محسوم" : (h4 === "long") === (dir === 1) ? "✅ مع اتجاه 4H" : "⚠️ عكس اتجاه 4H";
    const move = (p.price_current - p.price_open) * dir;
    const perPt = Math.abs(move) > 1e-9 ? p.profit / move : null;
    let stop = "⚠️ بلا ستوب";
    if (p.sl > 0) {
      const slMove = (p.sl - p.price_open) * dir;
      stop = slMove >= 0 ? "🔒 مؤمّنة (الستوب عالدخول أو أحسن)" : perPt ? `خطر للستوب ≈ ${money(slMove * perPt)}` : "الستوب تحت الدخول";
    }
    out.push(`• ${p.type} ${LBL[sym]} ${p.volume} · ${money(p.profit)} · ${align} · ${stop}`);
  }
  const net = netLots(pos); const notes: string[] = [];
  for (const [s, v] of Object.entries(net)) {
    if (pos.some((p) => symbolOf(p.symbol) === s && p.type === "BUY") && pos.some((p) => symbolOf(p.symbol) === s && p.type === "SELL"))
      notes.push(`⚠️ ${LBL[s]}: صفقات متعاكسة، الصافي ${v}`);
  }
  if (pos.some((p) => p.sl <= 0)) notes.push("⚠️ في صفقة بلا ستوب — راقبيها.");
  const against = pos.filter((p) => { const h = market.find((m) => m.symbol === symbolOf(p.symbol))?.h4; return h != null && (h === "long") !== (p.type === "BUY"); });
  if (against.length) notes.push("💭 الصفقات عكس 4H أخطر؛ التأمين أو التخفيف خيار، والقرار إلك.");
  if (!notes.length) notes.push("👌 ما في تعارض ظاهر؛ خلي البوت يدير.");
  out.push("", "🧭 الخلاصة:", ...notes);
  return out.join("\n");
}
