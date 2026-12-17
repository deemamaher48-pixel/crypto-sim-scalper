/** Public channel signal texts and rules (presentation only): never opens, closes or changes a trade. */
import { LINE, html, code } from "@/lib/brand";

export const CHANNEL_BRAND = "◆ <b>FXDIAB</b>";
export const CHANNEL_DEFAULT_CHAT = "@FXDIAB";
/** A locked-profit reply is published only when the stop gains this much more R since the last one. */
export const TRAIL_STEP_R = 0.5;
/** A close within this distance of entry (in R) is a secured break-even, not a loss or a win. */
export const BE_BAND_R = 0.15;

export type ChannelSide = "BUY" | "SELL";
export type CloseKind = "tp" | "sl" | "be" | "trail" | "manual";
export interface ChannelSignal {
  ticket: number;
  symbol: string;
  side: ChannelSide;
  strategy: string;
  entry: number;
  sl: number | null;
  tp: number | null;
}

const ENGINE: Record<string, string> = {
  swing: "🧭 P8 — Swing",
  scalp: "⚡ P8 — Scalp",
  momentum: "🚀 P8 — Momentum",
  news: "📰 P8 — News",
};
const ok = (v: number | null | undefined): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0;
const digits = (symbol: string) => (symbol === "XAGUSD" ? 3 : 2);
const px = (symbol: string, v: number) => code(v.toFixed(digits(symbol)));
const signed = (v: number, d = 2) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(d)}`;
const head = (s: ChannelSignal) =>
  `${s.symbol === "XAGUSD" ? "🥈" : "🥇"} <b>${html(s.symbol)}</b>  ·  ${s.side === "BUY" ? "🟢 <b>BUY</b>" : "🔴 <b>SELL</b>"}`;
const foot = (s: ChannelSignal) => `<i>تنفيذ حقيقي مؤكَّد من الوسيط · #${s.ticket}</i>`;

/** Initial risk as a price distance; null when the entry stop is unknown. */
export function riskOf(s: Pick<ChannelSignal, "entry" | "sl">): number | null {
  if (!ok(s.entry) || !ok(s.sl)) return null;
  const r = Math.abs(s.entry - s.sl);
  return r > 0 ? r : null;
}

/** Signed R of a price relative to entry: positive is in the trade's favour. */
export function rAt(s: Pick<ChannelSignal, "entry" | "sl" | "side">, price: number): number | null {
  const risk = riskOf(s);
  if (risk === null || !ok(price)) return null;
  return ((price - s.entry) * (s.side === "BUY" ? 1 : -1)) / risk;
}

/**
 * Anti-spam for stop moves: the first protective stop is announced once (BE when it sits at entry,
 * otherwise the locked amount), then only when the lock grows by TRAIL_STEP_R or more.
 */
export function stopUpdate(
  s: Pick<ChannelSignal, "entry" | "sl" | "side">,
  state: { secured: boolean; lastBroadcastR: number },
  newSl: number,
): { key: string; lockedR: number } | null {
  const locked = rAt(s, newSl);
  if (locked === null || locked < -BE_BAND_R) return null;
  const step = Math.floor((locked + 1e-9) / TRAIL_STEP_R);
  if (!state.secured) return { key: step >= 1 ? `TRAIL_${step}` : "BE", lockedR: locked };
  if (locked + 1e-9 < state.lastBroadcastR + TRAIL_STEP_R || step < 1) return null;
  return { key: `TRAIL_${step}`, lockedR: locked };
}

/** Broker close reason: 4 = stop, 5 = target (MT5 DEAL_REASON). A stop near entry is break-even, a stop in profit is the trail. */
export function closeKind(reason: number | null | undefined, r: number | null): CloseKind {
  if (reason === 5) return "tp";
  if (reason !== 4) return r !== null && Math.abs(r) <= BE_BAND_R ? "be" : "manual";
  if (r === null) return "sl";
  if (Math.abs(r) <= BE_BAND_R) return "be";
  return r > 0 ? "trail" : "sl";
}

export function openCaption(s: ChannelSignal): string {
  const risk = riskOf(s);
  const rr = risk !== null && ok(s.tp) ? Math.abs(s.tp - s.entry) / risk : null;
  return [
    `${CHANNEL_BRAND} ┃ ⚡ <b>إشارة جديدة</b>`,
    LINE,
    head(s),
    ENGINE[s.strategy] ?? `P8 — ${html(s.strategy)}`,
    LINE,
    `🎯 Entry: ${px(s.symbol, s.entry)}`,
    `🛑 SL: ${ok(s.sl) ? px(s.symbol, s.sl) : "—"}`,
    `🏁 TP: ${ok(s.tp) ? px(s.symbol, s.tp) : "—"}${rr !== null ? `  (${rr.toFixed(1)}R)` : ""}`,
    LINE,
    foot(s),
  ].join("\n");
}

export function stopCaption(s: ChannelSignal, newSl: number, key: string, lockedR: number): string {
  const be = key === "BE";
  return [
    `${CHANNEL_BRAND} ┃ ${be ? "🛡 <b>تأمين الصفقة</b>" : "🔒 <b>حجز أرباح</b>"}`,
    LINE,
    head(s),
    `🛑 SL الجديد: ${px(s.symbol, newSl)}`,
    be
      ? "الستوب صار على نقطة الدخول — الصفقة بلا مخاطرة."
      : `الربح المحجوز بالستوب: <b>${signed(lockedR)}R</b>`,
    LINE,
    foot(s),
  ].join("\n");
}

const CLOSE_HEAD: Record<CloseKind, string> = {
  tp: "🏁 <b>تحقق الهدف</b>",
  trail: "✅ <b>إغلاق رابح بالستوب المتحرك</b>",
  be: "⚖️ <b>إغلاق مؤمَّن على نقطة الدخول</b>",
  sl: "🔴 <b>ضرب وقف الخسارة</b>",
  manual: "🚪 <b>إغلاق الصفقة</b>",
};

export function closeCaption(s: ChannelSignal, closePrice: number, kind: CloseKind): string {
  const r = rAt(s, closePrice);
  const move = (closePrice - s.entry) * (s.side === "BUY" ? 1 : -1);
  return [
    `${CHANNEL_BRAND} ┃ ${CLOSE_HEAD[kind]}`,
    LINE,
    head(s),
    `🎯 Entry: ${px(s.symbol, s.entry)}`,
    `🚪 Exit: ${px(s.symbol, closePrice)}`,
    `📊 النتيجة: <b>${r !== null ? `${signed(r)}R` : "—"}</b>  ·  ${signed(move, digits(s.symbol))} pts`,
    LINE,
    foot(s),
  ].join("\n");
}
