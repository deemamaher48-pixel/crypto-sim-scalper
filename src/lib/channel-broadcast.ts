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
const foot = (s: ChannelSignal) => `<i>تنفيذ حقيقي مؤكَّد من الوسيط · #${s.ticket}</i>\n🤖 @XDIAB_BOT | 📢 @FXDIAB`;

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
  const riskPts = risk !== null ? risk.toFixed(digits(s.symbol)) : null;
  return [
    `${CHANNEL_BRAND} ┃ ⚡ <b>إشارة جديدة</b>`,
    LINE,
    head(s),
    ENGINE[s.strategy] ?? `P8 — ${html(s.strategy)}`,
    LINE,
    `🎯 Entry: ${px(s.symbol, s.entry)}`,
    `🛑 SL: ${ok(s.sl) ? px(s.symbol, s.sl) : "—"}${riskPts ? `  (−${riskPts} pts)` : ""}`,
    `🏁 TP: ${ok(s.tp) ? px(s.symbol, s.tp) : "—"}${rr !== null ? `  (${rr.toFixed(1)}R)` : ""}`,
    `📏 مخاطرة البداية (1R): ${riskPts ? `${riskPts} pts` : "غير متاحة"}`,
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

/** One broker position as the EA reports it in the account snapshot. */
export interface BrokerPosition {
  ticket: number;
  symbol: string;
  side: ChannelSide;
  lot: number | null;
  entry: number;
  sl: number | null;
  tp: number | null;
  comment: string;
}

export interface TrackedSignal {
  ticket: number;
  symbol: string;
  side: ChannelSide;
  lot: number | null;
  entry: number;
  sl: number | null;
  tp: number | null;
  currentSl: number | null;
  secured: boolean;
  lastBroadcastR: number;
  posted: boolean;
}

export interface ChannelPlan {
  opens: BrokerPosition[];
  stops: { ticket: number; sl: number }[];
  closes: { ticket: number; pnl: number; price: number | null; reason: number | null }[];
}

export const METALS: Record<string, string> = {
  XAUUSD: "XAUUSD", "XAUUSD.INZO": "XAUUSD", GOLD: "XAUUSD",
  XAGUSD: "XAGUSD", "XAGUSD.INZO": "XAGUSD", SILVER: "XAGUSD",
};
export const CONTRACT: Record<string, number> = { XAUUSD: 100, XAGUSD: 5000 };

const level = (v: unknown): number | null => (ok(Number(v)) ? Number(v) : null);

export function channelStrategy(comment: string): string {
  const c = comment.trim().toLowerCase();
  if (c.startsWith("brain mom news")) return "news";
  if (c.startsWith("brain scalp")) return "scalp";
  return c.startsWith("brain mom") ? "momentum" : "swing";
}

/** Metals positions only, normalized; anything malformed is dropped. */
export function readPositions(list: unknown): BrokerPosition[] {
  const out: BrokerPosition[] = [];
  for (const p of Array.isArray(list) ? list : []) {
    const ticket = Number(p?.ticket);
    const symbol = METALS[String(p?.symbol ?? "").toUpperCase()];
    const entry = Number(p?.price_open);
    if (!(ticket > 0) || !symbol || !ok(entry) || (p?.type !== "BUY" && p?.type !== "SELL")) continue;
    out.push({
      ticket,
      symbol,
      side: p.type,
      lot: level(p?.volume),
      entry,
      sl: level(p?.sl),
      tp: level(p?.tp),
      comment: String(p?.comment ?? ""),
    });
  }
  return out;
}

/**
 * Exit of a closed ticket from the broker's confirmed result: the price is rebuilt from the realized
 * amount, then snapped to the last broker target/stop when it lands within a quarter of the risk.
 */
export function inferClose(
  s: Pick<TrackedSignal, "symbol" | "side" | "entry" | "sl" | "lot">,
  last: { sl: number | null; tp: number | null },
  pnl: number,
): { price: number | null; reason: number | null } {
  const unit = (s.lot ?? 0) * (CONTRACT[s.symbol] ?? 0);
  if (!(unit > 0) || !Number.isFinite(pnl)) return { price: null, reason: null };
  const price = s.entry + ((s.side === "BUY" ? 1 : -1) * pnl) / unit;
  const tol = (riskOf(s) ?? s.entry * 0.002) * 0.25;
  if (ok(last.tp) && pnl > 0 && Math.abs(price - last.tp) <= tol) return { price: last.tp, reason: 5 };
  if (ok(last.sl) && Math.abs(price - last.sl) <= tol) return { price: last.sl, reason: 4 };
  return { price, reason: null };
}

/**
 * Compares the tracked tickets with two broker snapshots. Opens are bot-commented positions not tracked
 * yet, stops pass the anti-spam rule, and a close needs the broker's closed-deal record for that ticket.
 */
export function channelPlan(
  tracked: TrackedSignal[],
  prev: BrokerPosition[],
  next: BrokerPosition[],
  deals: unknown,
): ChannelPlan {
  const known = new Set(tracked.map((t) => t.ticket));
  const live = new Map(next.map((p) => [p.ticket, p]));
  const before = new Map(prev.map((p) => [p.ticket, p]));
  const done = new Map<number, { pnl: number; closePrice: number | null; reason: number | null }>();
  for (const d of Array.isArray(deals) ? deals : []) {
    const t = Number((d as any)?.ticket);
    const pnl = Number((d as any)?.profit);
    if (t > 0 && Number.isFinite(pnl)) {
      const pxRaw = Number((d as any)?.close_price);
      const closePx = ok(pxRaw) ? pxRaw : null;
      const rRaw = Number((d as any)?.reason);
      const reason = Number.isFinite(rRaw) && rRaw > 0 ? rRaw : null;
      done.set(t, { pnl, closePrice: closePx, reason });
    }
  }
  const plan: ChannelPlan = { opens: [], stops: [], closes: [] };
  for (const p of next)
    if ((!known.has(p.ticket) || tracked.some((t) => t.ticket === p.ticket && !t.posted)) &&
        !done.has(p.ticket) && p.comment.toLowerCase().startsWith("brain"))
      plan.opens.push(p);
  for (const t of tracked) {
    const p = live.get(t.ticket);
    if (p) {
      if (t.posted && ok(p.sl) && p.sl !== t.currentSl &&
          stopUpdate(t, { secured: t.secured, lastBroadcastR: t.lastBroadcastR }, p.sl))
        plan.stops.push({ ticket: t.ticket, sl: p.sl });
      continue;
    }
    const dealInfo = done.get(t.ticket);
    if (!dealInfo) continue;
    const old = before.get(t.ticket);
    const inferred = inferClose(t, { sl: old?.sl ?? t.currentSl, tp: old?.tp ?? t.tp }, dealInfo.pnl);
    plan.closes.push({
      ticket: t.ticket,
      pnl: dealInfo.pnl,
      price: dealInfo.closePrice ?? inferred.price,
      reason: dealInfo.reason ?? inferred.reason,
    });
  }
  return plan;
}
