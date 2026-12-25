// MT5 X DIAB Momentum (pure, metals): catches explosive M15 breakouts the pullback engines skip by design.
// Own silo: 0.01–0.02 within a 20 USD planned-risk cap, TP1 partial at +1R, 2 entries/day per symbol; one loss stops that symbol, never against clear 4H.
import { validInstrument, type BrokerInstrument } from "@/lib/silver-risk";
import type { BotSymbol } from "@/lib/symbol-config";
import { atrSeries, trend4h, type Bar, type Side } from "./htf";
import { keyLevels } from "./confluence";
import { fitLot, killzone, valuePerLot } from "./scalp";
import { fibPlan } from "./fib";
import { crossMetal, breakoutThreshold } from "./cross-metal";
import { hourlyEntryBlock } from "./entry-policy";

export const MOMENTUM = {
  lot: 0.01,
  maxLot: 0.02,
  riskPct: 0.04,
  maxPerDay: 2, // per symbol per UTC day
  maxLossesPerDay: 1,
  rangeAtr: 1.7, // breakout candle range ≥ 1.7× M15 ATR (tested plateau 1.6–1.9)
  minBody: 0.7, // body ≥ 70% of the range
  maxWick: 0.25, // close within the top/bottom 25%
  rangeBars: 20, // local M15 range that must break
  slAtrMin: 0.5,
  slAtrMax: 2.5,
  minRR: 2,
  maxRR: 4, // P8: 4R finish line; the chandelier stop exits earlier
  newsAtr: 2.5, // news spike candle ≥ 2.5× ATR
  boxBars: 24, // 6h M15 range
  boxMinAtr: 2,
  boxMaxAtr: 8,
  entryWindowSec: 180, // act only in the first 3 min after an M15 close
};

/** Momentum-only monetary cap; never alter the shared scalp/news fixed-lot helper. */
export function momentumLot(slPts: number, v: number, maxLot = MOMENTUM.maxLot, instrument?: BrokerInstrument): number {
  if (![slPts, v, maxLot].every(Number.isFinite) || slPts <= 0 || v <= 0) return 0;
  for (const candidate of [0.02, 0.01]) {
    if (candidate > maxLot || slPts * v * candidate > 20 + 1e-9) continue;
    const lot = fitLot(slPts, v, 20, candidate, instrument);
    if (lot > 0 && slPts * v * lot <= 20 + 1e-9) return lot;
  }
  return 0;
}

export type MomentumSignal = {
  side: Side;
  entry: number;
  stop: number;
  target: number;
  slPts: number;
  lot: number;
  riskUsd: number;
  score: number;
  barTime: number;
  why: string[];
};

type MomArgs = {
  m15: Bar[]; // closed bars only
  h1: Bar[];
  h4: Bar[];
  nowSec: number;
  balance: number;
  tradesToday: number; // this symbol's momentum entries today
  lossesToday: number; // this symbol's momentum losses today
  symbol: BotSymbol;
  instrument?: BrokerInstrument;
  peer?: Bar[];
};
type Decision = { signal: MomentumSignal | null; reason: string; score: number };

function decideBreakout(a: MomArgs): Decision {
  const no = (reason: string, score = 0) => ({ signal: null, reason, score });
  if (a.lossesToday >= MOMENTUM.maxLossesPerDay) return no("خسارة انفجار اليوم — متوقف لبكرا");
  if (a.tradesToday >= MOMENTUM.maxPerDay) return no("وصلنا عدد صفقات الانفجار اليوم");
  const ses = killzone(a.nowSec); // continuous 07-17 UTC
  if (!ses) return no("خارج جلسات لندن/نيويورك");
  if (a.m15.length < 40) return no("شموع 15د ما بتكفي");
  const k = a.m15.at(-1)!,
    atr = atrSeries(a.m15.slice(0, -1)).at(-1)!,
    r = k.high - k.low;
  if (!(atr > 0) || !(r > 0)) return no("ATR غير صالح");
  const side: Side = k.close > k.open ? "long" : "short",
    d = side === "long" ? 1 : -1,
    bodyPct = Math.abs(k.close - k.open) / r,
    wick = side === "long" ? (k.high - k.close) / r : (k.close - k.low) / r,
    mult = r / atr;
  const evidence = crossMetal({
    own: a.m15,
    ...(a.peer ? { peer: a.peer } : {}),
    side,
    nowSec: a.nowSec,
    intervalSec: 900,
  });
  const threshold = breakoutThreshold(a.symbol, evidence, MOMENTUM.rangeAtr);
  if (mult < threshold) return no(`ما في انفجار (${mult.toFixed(1)}× ATR)`);
  if (bodyPct < MOMENTUM.minBody || wick > MOMENTUM.maxWick)
    return no("شمعة الانفجار فيها رفض/ذيل", 1);
  const t4 = trend4h(a.h4);
  if (t4 && t4 !== side) return no("الانفجار عكس اتجاه 4H", 1);
  const directionBlock = hourlyEntryBlock(a.h1, a.m15, side);
  if (directionBlock) return no(directionBlock, 1);
  const lv = keyLevels(a.m15.slice(0, -1), a.nowSec),
    prior = a.m15.slice(-1 - MOMENTUM.rangeBars, -1);
  const levels: [string, number | undefined][] =
    side === "long"
      ? [
          ["قمة أمس", lv.prev?.hi],
          ["قمة آسيا", lv.asia?.hi],
          ["قمة النطاق", Math.max(...prior.map((x) => x.high))],
        ]
      : [
          ["قاع أمس", lv.prev?.lo],
          ["قاع آسيا", lv.asia?.lo],
          ["قاع النطاق", Math.min(...prior.map((x) => x.low))],
        ];
  const broken = levels.find(
    ([, l]) => l != null && (k.close - l) * d > 0 && (k.open - l) * d <= r * 0.2,
  );
  if (!broken) return no("الانفجار ما كسر مستوى سيولة", 2);
  const why = [
    `🚀 انفجار ${side === "long" ? "صاعد" : "هابط"} ${mult.toFixed(1)}× ATR`,
    `💥 كسر ${broken[0]} ${broken[1]}`,
    `🕯️ جسم ${(bodyPct * 100).toFixed(0)}%`,
    t4 ? "📐 مع اتجاه 4H" : "📐 4H محايد",
    `🕐 ${ses === "london" ? "لندن" : "نيويورك"}`,
  ];
  why.push(...evidence.why);
  if (threshold < MOMENTUM.rangeAtr)
    why.push(`🔗 لحاق الفضة المؤكد: عتبة ${threshold}× ATR مع كسر محلي وجسم قوي`);
  const score = 3 + (t4 ? 1 : 0) + evidence.bonus;
  if (a.symbol === "XAGUSD" && !validInstrument(a.instrument))
    return no("مواصفات عقد الفضة غير واصلة من MT5", score);
  const digits = validInstrument(a.instrument) ? a.instrument.digits : 2,
    tick = validInstrument(a.instrument) ? a.instrument.tick_size : 0.01,
    round = (x: number) => +x.toFixed(digits);
  const entry = k.close,
    mid = (k.open + k.close) / 2;
  let slPts = Math.max(Math.abs(entry - mid), MOMENTUM.slAtrMin * atr);
  const fib = fibPlan({
    side,
    entry,
    bars: a.m15,
    atr,
    structSl: slPts,
    maxSl: MOMENTUM.slAtrMax * atr,
    minRR: MOMENTUM.minRR,
  });  slPts = fib.slPts;
  why.push(`${fib.why.split(" · هدف")[0]} · 🏁 هدف 4R + تريل شاندلير 1.5× ATR`);
  const stop = round(
    (side === "long" ? Math.floor((entry - slPts) / tick) : Math.ceil((entry + slPts) / tick)) *
      tick,
  );
  slPts = Math.abs(entry - stop);
  const target = round(
    entry +
      d *
        momentumTargetPts(slPts, MOMENTUM.maxRR * slPts, tick) *
        tick,
  );
  const v = valuePerLot(a.symbol, a.instrument);
  const lot = v ? momentumLot(slPts, v, MOMENTUM.maxLot, a.instrument) : 0;
  const riskUsd = v ? slPts * (lot || MOMENTUM.lot) * v : NaN;
  if (!Number.isFinite(riskUsd) || riskUsd <= 0) return no("تعذّر حساب مخاطرة الانفجار", score);
  if (!lot) return no(`مخاطرة الانفجار ${riskUsd.toFixed(2)}$ تتجاوز سقف 20$ حتى بلوت 0.01`, score);
  return {
    reason: "ok",
    score,
    signal: {
      side,
      entry,
      stop,
      target,
      slPts: round(slPts),
      lot,
      riskUsd: +riskUsd.toFixed(2),
      score,
      barTime: k.time,
      why,
    },
  };
}

/** Shared sizing for reversal/range: ≤20 USD planned risk, ≥2R, broker tick rounding. */
export function momentumTargetPts(slPts: number, desired: number, tick: number): number {
  // Return tick units; ceil the minimum and floor the maximum so rounding never breaches maxRR.
  return Math.min(Math.floor((MOMENTUM.maxRR * slPts + 1e-9) / tick),
    Math.ceil(Math.max(MOMENTUM.minRR * slPts, desired) / tick - 1e-9));
}

function sized(
  a: MomArgs,
  side: Side,
  slPts: number,
  atr: number,
  target: number | null,
  score: number,
  why: string[],
): Decision {
  const no = (reason: string) => ({ signal: null, reason, score });
  const directionBlock = hourlyEntryBlock(a.h1, a.m15, side);
  if (directionBlock) return no(directionBlock);
  if (a.symbol === "XAGUSD" && !validInstrument(a.instrument))
    return no("مواصفات عقد الفضة غير واصلة من MT5");
  const digits = validInstrument(a.instrument) ? a.instrument.digits : 2,
    tick = validInstrument(a.instrument) ? a.instrument.tick_size : 0.01,
    round = (x: number) => +x.toFixed(digits),
    d = side === "long" ? 1 : -1,
    entry = a.m15.at(-1)!.close;
  slPts = Math.max(slPts, MOMENTUM.slAtrMin * atr);
  const fib = fibPlan({
    side,
    entry,
    bars: a.m15,
    atr,
    structSl: slPts,
    maxSl: MOMENTUM.slAtrMax * atr,
    minRR: MOMENTUM.minRR,
  });
    slPts = fib.slPts;
  const evidence = crossMetal({
    own: a.m15,
    ...(a.peer ? { peer: a.peer } : {}),
    side,
    nowSec: a.nowSec,
    intervalSec: 900,
  });
  score += evidence.bonus;
  why = [...why, `${fib.why.split(" · هدف")[0]} · 🏁 هدف 4R + تريل شاندلير 1.5× ATR`, ...evidence.why];
  const stop = round(
    (side === "long" ? Math.floor((entry - slPts) / tick) : Math.ceil((entry + slPts) / tick)) *
      tick,
  );
  slPts = Math.abs(entry - stop);
  const available = target == null ? fib.targetPts : (target - entry) * d;
  if (target != null && available < MOMENTUM.minRR * slPts) return no("الهدف أقل من 2R");
  const minT = entry + d * momentumTargetPts(slPts, MOMENTUM.maxRR * slPts, tick) * tick;
  const v = valuePerLot(a.symbol, a.instrument);
  const lot = v ? momentumLot(slPts, v, MOMENTUM.maxLot, a.instrument) : 0;
  const riskUsd = v ? slPts * (lot || MOMENTUM.lot) * v : NaN;
  if (!Number.isFinite(riskUsd) || riskUsd <= 0) return no("تعذّر حساب المخاطرة");
  if (!lot) return no(`المخاطرة ${riskUsd.toFixed(2)}$ تتجاوز سقف 20$ حتى بلوت 0.01`);
  return {
    reason: "ok",
    score,
    signal: {
      side,
      entry,
      stop,
      target: round(minT),
      slPts: round(slPts),
      lot,
      riskUsd: +riskUsd.toFixed(2),
      score,
      barTime: a.m15.at(-1)!.time,
      why,
    },
  };
}

/** News spike reversal: a spike AGAINST a clear 4H trend that the next candle rejects → re-join the 4H trend. */
export function newsReversal(a: MomArgs): Decision | null {
  const t4 = trend4h(a.h4);
  if (!t4 || a.m15.length < 40) return null;
  const p = a.m15.at(-2)!,
    k = a.m15.at(-1)!,
    atr = atrSeries(a.m15.slice(0, -2)).at(-1)!,
    d = t4 === "long" ? 1 : -1;
  if (!(atr > 0) || p.high - p.low < MOMENTUM.newsAtr * atr || (p.close - p.open) * d >= 0)
    return null;
  const half = (p.open + p.close) / 2;
  if ((k.close - k.open) * d <= 0 || (k.close - half) * d <= 0) return null;
  const ext = t4 === "long" ? Math.min(p.low, k.low) : Math.max(p.high, k.high);
  return sized(a, t4, Math.abs(k.close - ext) + 0.1 * atr, atr, null, 4, [
    `📰 شمعة خبر ${((p.high - p.low) / atr).toFixed(1)}× ATR عكس اتجاه 4H`,
    "↩️ ارتداد رجّع أكتر من نص الشمعة — دخول مع اتجاه 4H",
  ]);
}

/** Range bounce: only when 4H has NO clear trend; fake break of a range edge that closes back inside. */
export function rangeBounce(a: MomArgs): Decision | null {
  if (trend4h(a.h4) || a.m15.length < 40) return null;
  const k = a.m15.at(-1)!,
    box = a.m15.slice(-1 - MOMENTUM.boxBars, -1),
    atr = atrSeries(a.m15.slice(0, -1)).at(-1)!,
    hi = Math.max(...box.map((x) => x.high)),
    lo = Math.min(...box.map((x) => x.low)),
    w = hi - lo;
  if (!(atr > 0) || w < MOMENTUM.boxMinAtr * atr || w > MOMENTUM.boxMaxAtr * atr) return null;
  let side: Side | null = null;
  if (k.low < lo && k.close > lo && k.close > k.open && k.close < lo + w * 0.35) side = "long";
  else if (k.high > hi && k.close < hi && k.close < k.open && k.close > hi - w * 0.35)
    side = "short";
  if (!side) return null;
  const ext = side === "long" ? k.low : k.high,
    target = side === "long" ? hi - 0.1 * atr : lo + 0.1 * atr;
  return sized(a, side, Math.abs(k.close - ext) + 0.1 * atr, atr, target, 3, [
    `📦 نطاق عرضي ${w.toFixed(2)} (4H محايد)`,
    `🪤 كسر كاذب ${side === "long" ? "للقاع" : "للقمة"} ورجوع جوّا — الحد المقابل ≥2R · هدف 4R مع تريل`,
  ]);
}

/** Momentum silo: breakout first, then news reversal (with 4H), then range bounce (4H neutral only). */
export function decideMomentum(a: MomArgs): Decision {
  const b = decideBreakout(a);
  if (
    b.signal ||
    a.lossesToday >= MOMENTUM.maxLossesPerDay ||
    a.tradesToday >= MOMENTUM.maxPerDay ||
    !killzone(a.nowSec)
  )
    return b;
  let setupBlock: Decision | null = null;
  for (const alt of [newsReversal(a), rangeBounce(a)]) {
    if (alt?.signal) return alt;
    if (alt) setupBlock = alt;
  }
  return setupBlock ?? b;
}

/** P8: one momentum ticket across both metals — an unresolved momentum signal on the other metal blocks a new entry. */
export function otherMetalMomentumOpen(open: { symbol: string; outcome?: string | null }[], symbol: string): boolean {
  return open.some((x) => x.symbol !== symbol && x.outcome == null);
}
