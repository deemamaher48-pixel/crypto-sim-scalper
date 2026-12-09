// MT5 X DIAB News engine (pure, metals): trades only around scheduled high-impact USD releases.
// Separate from scalp/momentum: own quota (one trade per event per metal), own rules, fixed 10$/0.01 stop.
// Smart, not blind: maps pre-news liquidity, never trades the first minute (spread/slippage), separates
// a liquidity sweep (fade) from a clean breakout; both require a retest after the 3-minute storm.
import { validInstrument, type BrokerInstrument } from "@/lib/silver-risk";
import type { BotSymbol } from "@/lib/symbol-config";
import { atrSeries, type Bar, type Side } from "./htf";
import { fitLot, valuePerLot } from "./scalp";
import { boundedTarget, fixedStopPts } from "./profit-policy";

export const NEWS = {
  preSec: 30 * 60, // liquidity map: the 30 minutes before the release
  startSec: 3 * 60, // no entries in the first three minutes (spread spikes, requotes)
  endSec: 10 * 60, // the opportunity expires 10 minutes after the release
  entryWindowSec: 90, // act only right after an M1 close
  minBody: 0.6, // breakout candle body share
  retestAtr: 0.5, // retest tolerance around the broken level (pre-news M1 ATR)
    minRR: 2,
  maxRR: 4,
  riskPct: 0.04,
  maxLot: 0.02,
  maxSpread: { XAUUSD: 0.4, XAGUSD: 0.04 } as Record<string, number>,
};

/** Shared by analysis and the fresh broker recheck before publication. */
export function newsSpreadAllowed(symbol: BotSymbol, spread: number | null | undefined): boolean {
  const cap = NEWS.maxSpread[symbol];
  return cap != null && spread != null && Number.isFinite(spread) && spread >= 0 && spread <= cap;
}

export type NewsEvent = { at: number; title: string };

/** ForexFactory weekly feed → USD high-impact releases, merged by timestamp. */
export function parseCalendar(raw: unknown): NewsEvent[] {
  const by = new Map<number, string[]>();
  for (const e of Array.isArray(raw) ? raw : []) {
    if (e?.country !== "USD" || e?.impact !== "High") continue;
    const at = Math.floor(Date.parse(String(e.date)) / 1000);
    if (!Number.isFinite(at) || at <= 0) continue;
    by.set(at, [...(by.get(at) ?? []), String(e.title ?? "خبر")]);
  }
  return [...by].sort((a, b) => a[0] - b[0]).map(([at, t]) => ({ at, title: t.join(" + ") }));
}

/** The release whose trading window contains now, else null. */
export function activeEvent(events: NewsEvent[], nowSec: number): NewsEvent | null {
  return events.find((e) => nowSec >= e.at && nowSec <= e.at + NEWS.endSec) ?? null;
}
export function nextEvent(events: NewsEvent[], nowSec: number): NewsEvent | null {
  return events.find((e) => e.at + NEWS.endSec >= nowSec) ?? null;
}

export type NewsSignal = {
  side: Side;
  entry: number;
  stop: number;
  target: number;
  slPts: number;
  lot: number;
  riskUsd: number;
  score: number;
  barTime: number;
  kind: "sweep" | "retest";
  why: string[];
};
export type NewsDecision = { signal: NewsSignal | null; reason: string };

export function decideNews(a: {
  m1: Bar[]; // closed M1 bars only
  event: NewsEvent;
  nowSec: number;
  balance: number;
  traded: boolean; // this metal already traded this event
  symbol: BotSymbol;
  spread?: number | null; // gold broker spread
  instrument?: BrokerInstrument;
}): NewsDecision {
  const no = (reason: string) => ({ signal: null, reason });
  const { event: ev } = a;
  if (a.traded) return no("صفقة هالخبر انفتحت — ممنوع التكرار");
  if (a.nowSec < ev.at + NEWS.startSec) return no("أول 3 دقائق للخبر — انتظار هدوء الصدمة");
  if (a.nowSec >= ev.at + NEWS.endSec) return no("انتهت نافذة الخبر (10 دقائق)");
  const slPts = fixedStopPts(a.symbol, a.instrument);
  if (!slPts) return no("تعذّر حساب الستوب الثابت");
  if (a.spread == null || !Number.isFinite(a.spread) || a.spread < 0) return no("سبريد المعدن غير متاح — لا دخول");
  if (!newsSpreadAllowed(a.symbol, a.spread)) return no(`السبريد ${a.spread} عالي — انتظار رجوعه طبيعي`);
  if (a.symbol === "XAGUSD" && !validInstrument(a.instrument)) return no("مواصفات عقد الفضة غير واصلة من MT5");
  const pre = a.m1.filter((b) => b.time >= ev.at - NEWS.preSec && b.time < ev.at);
  const post = a.m1.filter((b) => b.time >= ev.at);
  if (pre.length < 15) return no("شموع ما قبل الخبر غير كافية لرسم السيولة");
  const k = post.at(-1);
  if (!k || post.length < 3 || k.time + 60 > a.nowSec) return no("انتظار إغلاق شموع ما بعد الخبر");
  if (a.nowSec - (k.time + 60) > NEWS.entryWindowSec) return no("انتظار إغلاق شمعة 1د جديدة");
  const hi = Math.max(...pre.map((b) => b.high)),
    lo = Math.min(...pre.map((b) => b.low)),
    atr = atrSeries(pre).at(-1) ?? 0;
  if (!(atr > 0)) return no("تعذّر قياس تذبذب ما قبل الخبر");
  const earlier = post.slice(0, -1);
  const bull = k.close > k.open,
    bear = k.close < k.open;
  let side: Side | null = null,
    kind: "sweep" | "retest" | null = null,
    extreme = 0;
  const why: string[] = [`📰 ${ev.title}`, `🗺️ سيولة قبل الخبر ${lo}–${hi}`];
  const sweptHi = Math.max(...post.map((b) => b.high)) > hi,
    sweptLo = Math.min(...post.map((b) => b.low)) < lo;
  // A reclaim alone isn't an entry: require a later test that holds the reclaimed level.
  const reclaimHi = earlier.some((b) => b.high > hi && b.close < hi);
  const reclaimLo = earlier.some((b) => b.low < lo && b.close > lo);
  if (sweptHi && reclaimHi && k.high >= hi - NEWS.retestAtr * atr && k.close < hi && bear && !(sweptLo && k.close < lo)) {
    side = "short";
    kind = "sweep";
    extreme = Math.max(...post.map((b) => b.high));
    why.push(`🪤 مصيدة: سحب قمة ${hi} ورجع جوّا وأعاد اختبارها — بيع مع الانعكاس`);
  } else if (sweptLo && reclaimLo && k.low <= lo + NEWS.retestAtr * atr && k.close > lo && bull && !(sweptHi && k.close > hi)) {
    side = "long";
    kind = "sweep";
    extreme = Math.min(...post.map((b) => b.low));
    why.push(`🪤 مصيدة: سحب قاع ${lo} ورجع جوّا وأعاد اختباره — شراء مع الانعكاس`);
  } else {
    // 2) Clean breakout: an earlier post-news candle closed beyond the level with a full body;
    //    never chase it — enter only when the latest candle retests the level and holds.
    const firm = (b: Bar, d: 1 | -1, lvl: number) =>
      (b.close - lvl) * d > 0 && b.high - b.low > 0 && ((b.close - b.open) * d) / (b.high - b.low) >= NEWS.minBody;
    const cleanBreak = (d: 1 | -1, lvl: number) => {
      const idx = earlier.findIndex((b) => firm(b, d, lvl));
      return idx !== -1 && earlier.slice(idx + 1).every((b) => (b.close - lvl) * d > 0);
    };
    if (cleanBreak(1, hi) && k.low <= hi + NEWS.retestAtr * atr && k.close > hi && bull) {
      side = "long";
      kind = "retest";
      extreme = k.low;
      why.push(`🚀 كسر حقيقي لقمة ${hi} بجسم مليان، ورجع اختبرها وثبت فوقها`);
    } else if (cleanBreak(-1, lo) && k.high >= lo - NEWS.retestAtr * atr && k.close < lo && bear) {
      side = "short";
      kind = "retest";
      extreme = k.high;
      why.push(`🚀 كسر حقيقي لقاع ${lo} بجسم مليان، ورجع اختبره وثبت تحته`);
    }
  }
  if (!side || !kind) return no("الخبر ما أعطى مصيدة واضحة ولا كسر مع إعادة اختبار");
  const d = side === "long" ? 1 : -1,
    entry = k.close;
  // The fixed stop must sit beyond the news wick, otherwise the next spike takes it.
  if ((entry - extreme) * d + 0.1 * atr > slPts) return no("ذيل الخبر أعرض من الستوب الثابت — تخطّي");
  const digits = validInstrument(a.instrument) ? a.instrument.digits : 2,
    tick = validInstrument(a.instrument) ? a.instrument.tick_size : 0.01,
    round = (x: number) => +x.toFixed(digits);
  const stop = round(entry - d * slPts);
  // Sweep targets the opposite side of the pre-news range; retest rides 2.5R.
    const desired = kind === "sweep" ? Math.abs((side === "long" ? hi : lo) - entry) : 4 * slPts;
  const maxR = kind === "sweep" ? 2.5 : NEWS.maxRR;
  const tpPts = boundedTarget(slPts, desired, tick, NEWS.minRR, maxR);
  if (!tpPts) return no("تعذّر حساب الهدف");
  const v = valuePerLot(a.symbol, a.instrument);
  const lot = v ? fitLot(slPts, v, a.balance * NEWS.riskPct, NEWS.maxLot, a.instrument) : 0;
  const riskUsd = v ? slPts * (lot || 0.01) * v : NaN;
  if (!Number.isFinite(riskUsd) || riskUsd <= 0) return no("تعذّر حساب المخاطرة");
  if (!lot) return no(`المخاطرة ${riskUsd.toFixed(2)}$ أكبر من 4% من الرصيد`);
  why.push(`🛑 ستوب ثابت 10$ لكل 0.01`, `⏱️ الدقيقة ${Math.floor((k.time + 60 - ev.at) / 60)} بعد الخبر`);
  return {
    reason: "ok",
    signal: {
      side,
      entry,
      stop,
      target: round(entry + d * tpPts),
      slPts: round(slPts),
      lot,
      riskUsd: +riskUsd.toFixed(2),
      score: kind === "sweep" ? 6 : 5,
      barTime: ev.at + 1, // one row per event per metal; offset keeps it apart from M15 momentum bars
      kind,
      why,
    },
  };
}
