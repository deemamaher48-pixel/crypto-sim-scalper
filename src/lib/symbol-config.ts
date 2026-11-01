// Multi-symbol isolation (user spec): gold XAUUSD and NASDAQ US100 share the same EA but never share
// settings, slots, cooldowns or stops. Pure functions only — server feeds broker bars.
import { adx, atr, ema, rsi, type Side } from "@/lib/trading";

export type BotSymbol = "XAUUSD" | "US100" | "GER30";

export interface SymbolConfig {
  isNasdaq: boolean;
  /** Index (NASDAQ or DAX): uses index-scale manager settings. */
  isIndex: boolean;
  turboLot: number;
  swingLot: number;
  minAdx: number;
  emaSpreadMin: number;
  antiChaseAtrMult: number;
  turboSlBuffer: number;
  turboSlMin: number;
  turboSlMax: number;
  turboBeTrigger: number;
  turboBeOffset: number;
  turboTpMin: number;
  turboTpMax: number;
  swingSlMin: number;
  swingSlMax: number;
  swingSlBuffer: number;
  swingBeTrigger: number;
  swingBeOffset: number;
  maxSpread: number;
}

/** Commands store the plain symbol; the EA/relay map it to the broker name (US100.INZO / XAUUSD.INZO). */
export function symbolOf(s: string | null | undefined): BotSymbol {
  const u = String(s ?? "").toUpperCase();
  if (u.includes("GER") || u.includes("DE40") || u.includes("DAX")) return "GER30";
  return u.includes("100") || u.includes("NAS") || u.includes("USTEC") ? "US100" : "XAUUSD";
}

export function getSymbolConfig(symbol: string): SymbolConfig {
  if (symbolOf(symbol) === "GER30") {
    return {
      isNasdaq: false, isIndex: true, turboLot: 0.01, swingLot: 0.01, minAdx: 22, emaSpreadMin: 3.8, antiChaseAtrMult: 1.25,
      turboSlBuffer: 3.0, turboSlMin: 20.0, turboSlMax: 38.0, turboBeTrigger: 28.0, turboBeOffset: 3.0,
      turboTpMin: 50.0, turboTpMax: 95.0, swingSlMin: 40.0, swingSlMax: 75.0, swingSlBuffer: 3.0,
      swingBeTrigger: 45.0, swingBeOffset: 3.0, maxSpread: 4.0,
    };
  }
  if (symbolOf(symbol) === "US100") {
    return {
      isNasdaq: true, isIndex: true, turboLot: 0.01, swingLot: 0.01, minAdx: 22, emaSpreadMin: 4.5, antiChaseAtrMult: 1.3,
      turboSlBuffer: 4.0, turboSlMin: 25.0, turboSlMax: 45.0, turboBeTrigger: 32.0, turboBeOffset: 4.0,
      turboTpMin: 60.0, turboTpMax: 115.0, swingSlMin: 50.0, swingSlMax: 90.0, swingSlBuffer: 4.0,
      swingBeTrigger: 55.0, swingBeOffset: 4.0, maxSpread: 3.0,
    };
  }
  return {
    isNasdaq: false, isIndex: false, turboLot: 0.02, swingLot: 0.02, minAdx: 22, emaSpreadMin: 0.35, antiChaseAtrMult: 1.2,
    turboSlBuffer: 0.3, turboSlMin: 2.2, turboSlMax: 3.8, turboBeTrigger: 3.0, turboBeOffset: 0.3,
    turboTpMin: 6.0, turboTpMax: 11.0, swingSlMin: 4.5, swingSlMax: 7.5, swingSlBuffer: 0.3,
    swingBeTrigger: 5.5, swingBeOffset: 0.5, maxSpread: 0.4,
  };
}

/** NASDAQ hours (user rule): new entries only 12:00–20:00 UTC, never 13:30–13:35 UTC (Wall Street opening bell). */
export function nasTimeBlock(ms: number): string | null {
  const d = new Date(ms), m = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (m < 12 * 60 || m >= 20 * 60) return "الناسداك: خارج أوقات السيولة الأمريكية";
  if (m >= 13 * 60 + 30 && m < 13 * 60 + 35) return "الناسداك: أول 5 دقائق من افتتاح وول ستريت — ممنوع دخول";
  return null;
}

/** DAX hours (user rule): new entries only 06:30–14:30 UTC, never 07:00–07:05 UTC (Frankfurt opening). */
export function daxTimeBlock(ms: number): string | null {
  const d = new Date(ms), m = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (m < 6 * 60 + 30 || m >= 14 * 60 + 30) return "الداكس: خارج أوقات السيولة الأوروبية";
  if (m >= 7 * 60 && m < 7 * 60 + 5) return "الداكس: أول 5 دقائق من افتتاح فرانكفورت — ممنوع دخول";
  return null;
}

/** Account guard (user rule): at most 3 open positions still at risk across all symbols; stops moved to entry or better don't count. */
export const MAX_RISK_POSITIONS = 3;
export function riskPositions(positions: { type?: string; price_open?: number; sl?: number }[]): number {
  return positions.filter((p) => {
    const sl = Number(p.sl ?? 0), o = Number(p.price_open ?? 0);
    if (!(sl > 0)) return true;
    return p.type === "BUY" ? sl < o : sl > o;
  }).length;
}

type Bar = { open: number; high: number; low: number; close: number; volume?: number };
export type SymSignal = { side: Side; slPts: number; tpPts: number; tag: "FLIP" | "TA"; reason: string } | { side: null; reason: string };

/** Stop behind the last 5 bars + buffer, raised to the minimum; null (skip) above the maximum — never widened. */
export function symbolSl(bars: Bar[], side: Side, entry: number, cfg: SymbolConfig): number | null {
  const w = bars.slice(-5);
  if (!w.length) return null;
  const raw = side === "long" ? entry - Math.min(...w.map((k) => k.low)) + cfg.turboSlBuffer : Math.max(...w.map((k) => k.high)) - entry + cfg.turboSlBuffer;
  if (raw > cfg.turboSlMax) return null;
  return +Math.max(cfg.turboSlMin, raw).toFixed(2);
}

export function symbolTp(slPts: number, cfg: SymbolConfig): number {
  return +Math.min(cfg.turboTpMax, Math.max(cfg.turboTpMin, slPts * 2.5)).toFixed(2);
}

/** Rolling 60-bar VWAP. */
function vwap(bars: Bar[]): number {
  let pv = 0, v = 0;
  for (const b of bars.slice(-60)) { const w = (b.volume ?? 0) > 0 ? b.volume! : 1; pv += ((b.high + b.low + b.close) / 3) * w; v += w; }
  return v > 0 ? pv / v : NaN;
}

/** TURBO 1M engine for NASDAQ (user spec order): ADX → EMA gap → RSI9 → anti-chase → trend → aiFLIP → aiTA. */
export function symbolTurbo(c1: Bar[], cfg: SymbolConfig): SymSignal {
  const n = c1.length - 1;
  if (n < 60) return { side: null, reason: "بيانات غير كافية" };
  const cl = c1.map((k) => k.close);
  const c = c1[n]!, a = atr(c1 as any, 10)[n]!, r = rsi(cl, 9)[n]!, ax = adx(c1 as any, 10).adx;
  const x = ax[n]!, xPrev = ax[n - 1]!;
  const e8 = ema(cl, 8)[n]!, e21 = ema(cl, 21)[n]!, e55 = ema(cl, 55)[n]!, vw = vwap(c1);
  if (![a, r, x, xPrev, e8, e21, e55, vw].every(Number.isFinite) || a <= 0) return { side: null, reason: "مؤشرات غير جاهزة" };
  if (!(x >= cfg.minAdx && x > xPrev)) return { side: null, reason: `الزخم ضعيف أو متراجع (ADX: ${x.toFixed(1)})` };
  if (Math.abs(e21 - e55) < cfg.emaSpreadMin) return { side: null, reason: "المتوسطات ملتصقة (سوق عرضي)" };
  const rsiBuyOk = r >= 45 && r <= 64, rsiSellOk = r >= 36 && r <= 55;
  if (Math.abs(c.close - e8) > cfg.antiChaseAtrMult * a) return { side: null, reason: "مانع المطاردة: السعر ابتعد كثيراً عن EMA8" };
  const trendUp = e8 > e21 && e21 > e55 && c.close > vw, trendDown = e8 < e21 && e21 < e55 && c.close < vw;
  const pick = (side: Side, tag: "FLIP" | "TA", why: string): SymSignal => {
    const slPts = symbolSl(c1, side, c.close, cfg);
    if (slPts == null) return { side: null, reason: `الستوب أبعد من ${cfg.turboSlMax} نقطة — تخطي` };
    return { side, slPts, tpPts: symbolTp(slPts, cfg), tag, reason: `${why} | RSI ${r.toFixed(0)} ADX ${x.toFixed(0)}` };
  };
  const prior = c1.slice(n - 7, n);
  const flipBuy = c.close > Math.max(...prior.map((k) => k.high)), flipSell = c.close < Math.min(...prior.map((k) => k.low));
  const strong = c.high - c.low > 1.1 * a;
  if (trendUp && flipBuy && strong && rsiBuyOk) return pick("long", "FLIP", "كسر قمة 7 شموع مع الاتجاه العام والزخم");
  if (trendDown && flipSell && strong && rsiSellOk) return pick("short", "FLIP", "كسر قاع 7 شموع مع الاتجاه العام والزخم");
  const bull = c.close > c.open, bear = c.close < c.open;
  const touchBuy = c.low <= e8 || c.low <= e21, touchSell = c.high >= e8 || c.high >= e21;
  if (trendUp && touchBuy && c.close > e21 && bull && rsiBuyOk) return pick("long", "TA", "ارتداد نظيف مع الترند الصاعد");
  if (trendDown && touchSell && c.close < e21 && bear && rsiSellOk) return pick("short", "TA", "ارتداد نظيف مع الترند الهابط");
  if (!trendUp && !trendDown) return { side: null, reason: "لا ترند واضح (EMA8/21/55 + VWAP)" };
  return { side: null, reason: "ننتظر ارتداد EMA8/21 أو كسر 7 شموع" };
}
