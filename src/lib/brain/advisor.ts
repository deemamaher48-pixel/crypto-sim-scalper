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
const LBL: Record<string, string> = { XAUUSD: "🥇 الذهب", XAGUSD: "🥈 الفضة" };

const tr = (s: Trend) => (s === "long" ? "صاعد ↗" : s === "short" ? "هابط ↘" : "محايد");
const regimeText: Record<string, string> = { range: "سوق متذبذب", unclear: "حالة غير واضحة", trend: "سوق باتجاه", trending: "سوق باتجاه" };
const money = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}$`;
const px = (n: number) => String(Number(n.toFixed(3)));
const SEP = "┈┈┈┈┈┈┈┈┈┈┈┈┈┈";

/** Stop reading for one open ticket (display only): secured, or what is left until the +1R chandelier trigger. */
export function stopReading(p: AdvisorPosition): string {
  const dir = p.type === "BUY" ? 1 : -1;
  if (p.sl <= 0) return "⚠️ <b>بلا وقف خسارة ظاهر</b> — الخسارة غير محدودة بستوب";
  const slMove = (p.sl - p.price_open) * dir;
  if (slMove >= 0) return "🔒 <b>مؤمّنة (شاندلير نشط)</b> — الستوب عند الدخول أو أفضل";
  const risk = -slMove;
  const move = (p.price_current - p.price_open) * dir;
  const perPt = Math.abs(move) > 1e-9 ? p.profit / move : null;
  const left = risk - move;
  const usd = (pts: number) => (perPt && perPt > 0 ? ` (≈ <code>${Math.abs(pts * perPt).toFixed(2)}$</code>)` : "");
  const trigger = px(p.price_open + dir * risk);
  const toSecure = left <= 0
    ? `وصل السعر <code>+1R</code> — بانتظار تحريك الستوب من البوت`
    : `باقي <code>${px(left)}</code>${usd(left)} للوصول إلى <code>+1R</code> عند <code>${trigger}</code> (تفعيل شاندلير)`;
  return `⏳ <b>غير مؤمّنة بعد</b> — ${toSecure}\n   المخاطرة عند الستوب: <code>${px(risk)}</code>${usd(risk)}`;
}

/** Local rule-based advisory text (Telegram HTML); read-only, no external AI. */
export function localAdvice(pos: AdvisorPosition[], market: AdvisorMarket[], balance: number, equity: number): string {
  const out: string[] = [
    `💼 الرصيد <code>${balance.toFixed(2)}$</code> · العائم <code>${money(equity - balance)}</code>`,
    SEP,
    "📈 <b>السوق</b>",
  ];
  for (const m of market) {
    const rg = m.regime && regimeText[m.regime.kind] ? ` · ${regimeText[m.regime.kind]}` : "";
    out.push(`${LBL[m.symbol] ?? m.symbol}: 4H <b>${tr(m.h4)}</b> · 1H <b>${tr(m.h1)}</b>${rg}`);
  }
  out.push(SEP, "📂 <b>صفقات البوت</b>");
  if (!pos.length) out.push("لا توجد صفقات بوت مفتوحة.");
  for (const p of pos) {
    const sym = symbolOf(p.symbol)!; const dir = p.type === "BUY" ? 1 : -1;
    const h4 = market.find((m) => m.symbol === sym)?.h4 ?? null;
    const align = h4 == null ? "➖ 4H محايد — لا تأكيد منه" : (h4 === "long") === (dir === 1) ? "✅ مع اتجاه 4H" : "⚠️ عكس اتجاه 4H — سبب للحذر، مو حكم بالخسارة";
    out.push(
      `${p.type === "BUY" ? "🟢 شراء" : "🔴 بيع"} ${LBL[sym]} · <code>${p.volume}</code> لوت · 🎫 <code>${p.ticket}</code>`,
      `   ${p.profit >= 0 ? "رابحة" : "خاسرة"} حالياً <code>${money(p.profit)}</code> · ${align}`,
      `   ${stopReading(p)}`,
    );
  }
  const net = netLots(pos); const notes: string[] = [];
  for (const [s, v] of Object.entries(net)) {
    if (pos.some((p) => symbolOf(p.symbol) === s && p.type === "BUY") && pos.some((p) => symbolOf(p.symbol) === s && p.type === "SELL"))
      notes.push(`⚠️ شراء وبيع معاً على ${LBL[s]} — الصافي <code>${Math.abs(v)}</code> لوت ${v > 0 ? "شراء" : v < 0 ? "بيع" : "(متعادل بالحجم فقط)"}.`);
  }
  if (pos.some((p) => p.sl <= 0)) notes.push("⚠️ الأولوية: انتبه للصفقة التي بلا وقف خسارة ظاهر.");
  const against = pos.filter((p) => { const h = market.find((m) => m.symbol === symbolOf(p.symbol))?.h4; return h != null && (h === "long") !== (p.type === "BUY"); });
  if (against.length) notes.push("💭 صفقة عكس اتجاه 4H: راقب حمايتها؛ هذه المعلومة وحدها لا تكفي لقرار إغلاق.");
  const unsecured = pos.filter((p) => p.sl > 0 && (p.sl - p.price_open) * (p.type === "BUY" ? 1 : -1) < 0).length;
  if (unsecured) notes.push(`⏳ ${unsecured === 1 ? "صفقة واحدة" : `${unsecured} صفقات`} لم تصل <code>+1R</code> بعد؛ الستوب الأصلي هو الحماية الوحيدة حتى ذلك.`);
  if (!notes.length) notes.push(pos.length ? "لا تعارض ولا مخالفة لاتجاه 4H واضح، والمراكز مؤمّنة حسب الستوب الحالي." : "لا مراكز مفتوحة — لا إجراء مطلوب.");
  out.push(SEP, `<blockquote>🧭 <b>الخلاصة</b>\n${notes.join("\n")}</blockquote>`, "<i>قراءة محلية بقواعد ثابتة، تقديرية قبل الانزلاق والتكاليف — لا تغيّر أي أمر تداول.</i>");
  return out.join("\n");
}
