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

const tr = (s: Trend) => (s === "long" ? "الميل صاعد" : s === "short" ? "الميل هابط" : "ما في اتجاه واضح");
const regimeText: Record<string, string> = { range: "السوق متذبذب", unclear: "حالة السوق مو واضحة", trend: "السوق باتجاه", trending: "السوق باتجاه" };
const money = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}$`;
/** Local rule-based advisory text; read-only, no external AI. */
export function localAdvice(pos: AdvisorPosition[], market: AdvisorMarket[], balance: number, equity: number): string {
  const out: string[] = [`💰 رصيدك ${balance.toFixed(2)}$ · ربح/خسارة الصفقات المفتوحة ${money(equity - balance)} (لسه مو محقّق)`, "", "📈 شو عم يقول السوق؟"];
  for (const m of market) out.push(`• ${LBL[m.symbol] ?? m.symbol}: على الأربع ساعات ${tr(m.h4)}، وعلى الساعة ${tr(m.h1)}.${m.regime && regimeText[m.regime.kind] ? ` ${regimeText[m.regime.kind]}.` : ""}`);
  out.push("", "📂 شو وضع صفقات البوت؟");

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
    const align = h4 == null ? "الأربع ساعات مو واضحة، فما في تأكيد منها لصالح الصفقة" : (h4 === "long") === (dir === 1) ? "✅ اتجاه الأربع ساعات مع الصفقة" : "⚠️ الصفقة عكس اتجاه الأربع ساعات؛ هاد سبب للحذر، مو دليل أكيد إنها رح تخسر";
    const move = (p.price_current - p.price_open) * dir;
    const perPt = Math.abs(move) > 1e-9 ? p.profit / move : null;
    let stop = "⚠️ ما إلها وقف خسارة ظاهر؛ الخسارة مو محدودة بستوب";
    if (p.sl > 0) {
      const slMove = (p.sl - p.price_open) * dir;
      stop = slMove >= 0 ? "🔒 الستوب عالدخول أو أحسن؛ هاد حماية حسب السعر المحدد، مو ضمان ضد الانزلاق أو التكاليف" : perPt ? `⚠️ لسه مو مؤمّنة: إذا وصل السعر للستوب، النتيجة من الدخول تقريباً ${money(slMove * perPt)}، مو خسارة إضافية فوق الربح الحالي. التقدير قبل الانزلاق والتكاليف` : "⚠️ لسه مو مؤمّنة؛ ما بقدر قدّر خسارتها بالدولار من هالبيانات";
    }
    out.push(`• ${p.type === "BUY" ? "شراء" : "بيع"} ${LBL[sym]} بحجم ${p.volume} لوت: ${p.profit >= 0 ? "ربحانة" : "خسرانة"} حالياً ${Math.abs(p.profit).toFixed(2)}$، ولسه الصفقة مفتوحة.\n  ${align}.\n  ${stop}.`);
  }
  const net = netLots(pos); const notes: string[] = [];
  for (const [s, v] of Object.entries(net)) {
    if (pos.some((p) => symbolOf(p.symbol) === s && p.type === "BUY") && pos.some((p) => symbolOf(p.symbol) === s && p.type === "SELL"))
      notes.push(`⚠️ عندك شراء وبيع بنفس الوقت على ${LBL[s]}؛ مو تأكيد لبعض. صافي الحجم ${Math.abs(v)} لوت ${v > 0 ? "شراء" : v < 0 ? "بيع" : "(متعادل بالحجم، مو بالضرورة بالربح)"}.`);
  }
  if (pos.some((p) => p.sl <= 0)) notes.push("⚠️ الأولوية تنتبهي للصفقة اللي بلا وقف خسارة ظاهر؛ التقرير ما بيأمّنها لحاله.");
  const against = pos.filter((p) => { const h = market.find((m) => m.symbol === symbolOf(p.symbol))?.h4; return h != null && (h === "long") !== (p.type === "BUY"); });
  if (against.length) notes.push("💭 في صفقة عكس اتجاه الأربع ساعات: انتبهي أكتر لحمايتها، بس هالمعلومة لحالها ما بتكفي لنصيحة إغلاق.");
  if (!notes.length) notes.push("ما في صفقات متعاكسة أو مخالفة لاتجاه واضح على الأربع ساعات. هاد مو دليل إن الصفقة آمنة؛ راقبي وصف الستوب فوق. هالمعطيات لحالها ما بتكفي لأقلك سكّري أو كمّلي.");
  out.push("", "🧭 الخلاصة:", ...notes, "", "هاد شرح محلي بقواعد ثابتة للبيانات المتاحة، مو ذكاء اصطناعي خارجي ولا توقع مضمون. ما بيفتح أو بيسكّر أو بيغيّر ستوب؛ إدارة البوت بتضل مثل ما هي.");
  return out.join("\n");
}
