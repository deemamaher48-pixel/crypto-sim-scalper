// MT5 X DIAB Momentum (pure, metals): catches explosive M15 breakouts the pullback engines skip by design.
// Own silo: lot 0.01, ≤1% risk, 2 entries/day per symbol, one loss stops it for the day; never against a clear 4H trend.
import { validInstrument, type BrokerInstrument } from "@/lib/silver-risk";
import type { BotSymbol } from "@/lib/symbol-config";
import { atrSeries, trend4h, type Bar, type Side } from "./htf";
import { keyLevels } from "./confluence";
import { killzone } from "./scalp";
import { valuePerLot } from "./scalp";

export const MOMENTUM = {
  lot: 0.01,
  riskPct: 0.01,
  maxPerDay: 2, // per symbol per UTC day
  maxLossesPerDay: 1,
  rangeAtr: 2, // breakout candle range ≥ 2× M15 ATR
  minBody: 0.7, // body ≥ 70% of the range
  maxWick: 0.25, // close within the top/bottom 25%
  rangeBars: 20, // local M15 range that must break
  slAtrMin: 0.5,
  slAtrMax: 2.5,
  minRR: 2,
  entryWindowSec: 180, // act only in the first 3 min after an M15 close
};

export type MomentumSignal = {
  side: Side; entry: number; stop: number; target: number; slPts: number;
  lot: number; riskUsd: number; score: number; barTime: number; why: string[];
};

export function decideMomentum(a: {
  m15: Bar[]; // closed bars only
  h4: Bar[];
  nowSec: number;
  balance: number;
  tradesToday: number; // this symbol's momentum entries today
  lossesToday: number; // all momentum losses today
  symbol: BotSymbol;
  instrument?: BrokerInstrument;
}): { signal: MomentumSignal | null; reason: string; score: number } {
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
  if (mult < MOMENTUM.rangeAtr) return no(`ما في انفجار (${mult.toFixed(1)}× ATR)`);
  if (bodyPct < MOMENTUM.minBody || wick > MOMENTUM.maxWick) return no("شمعة الانفجار فيها رفض/ذيل", 1);
  const t4 = trend4h(a.h4);
  if (t4 && t4 !== side) return no("الانفجار عكس اتجاه 4H", 1);
  const lv = keyLevels(a.m15.slice(0, -1), a.nowSec),
    prior = a.m15.slice(-1 - MOMENTUM.rangeBars, -1);
  const levels: [string, number | undefined][] =
    side === "long"
      ? [["قمة أمس", lv.prev?.hi], ["قمة آسيا", lv.asia?.hi], ["قمة النطاق", Math.max(...prior.map((x) => x.high))]]
      : [["قاع أمس", lv.prev?.lo], ["قاع آسيا", lv.asia?.lo], ["قاع النطاق", Math.min(...prior.map((x) => x.low))]];
  const broken = levels.find(([, l]) => l != null && (k.close - l) * d > 0 && (k.open - l) * d <= r * 0.5);
  if (!broken) return no("الانفجار ما كسر مستوى سيولة", 2);
  const why = [
    `🚀 انفجار ${side === "long" ? "صاعد" : "هابط"} ${mult.toFixed(1)}× ATR`,
    `💥 كسر ${broken[0]} ${broken[1]}`,
    `🕯️ جسم ${(bodyPct * 100).toFixed(0)}%`,
    t4 ? "📐 مع اتجاه 4H" : "📐 4H محايد",
    `🕐 ${ses === "london" ? "لندن" : "نيويورك"}`,
  ];
  const score = 3 + (t4 ? 1 : 0);
  if (a.symbol === "XAGUSD" && !validInstrument(a.instrument)) return no("مواصفات عقد الفضة غير واصلة من MT5", score);
  const digits = validInstrument(a.instrument) ? a.instrument.digits : 2,
    tick = validInstrument(a.instrument) ? a.instrument.tick_size : 0.01,
    round = (x: number) => +x.toFixed(digits);
  const entry = k.close,
    mid = (k.open + k.close) / 2;
  let slPts = Math.max(Math.abs(entry - mid), MOMENTUM.slAtrMin * atr);
  if (slPts > MOMENTUM.slAtrMax * atr) return no("ستوب الانفجار أبعد من اللازم", score);
  const stop = round((side === "long" ? Math.floor((entry - slPts) / tick) : Math.ceil((entry + slPts) / tick)) * tick);
  slPts = Math.abs(entry - stop);
  const target = round(entry + d * Math.ceil((MOMENTUM.minRR * slPts) / tick) * tick);
  const v = valuePerLot(a.symbol, a.instrument);
  const riskUsd = v ? slPts * MOMENTUM.lot * v : NaN;
  if (!Number.isFinite(riskUsd) || riskUsd <= 0) return no("تعذّر حساب مخاطرة الانفجار", score);
  if (riskUsd > a.balance * MOMENTUM.riskPct + 1e-9)
    return no(`مخاطرة الانفجار ${riskUsd.toFixed(2)}$ أكبر من 1% من الرصيد`, score);
  return {
    reason: "ok",
    score,
    signal: { side, entry, stop, target, slPts: round(slPts), lot: MOMENTUM.lot, riskUsd: +riskUsd.toFixed(2), score, barTime: k.time, why },
  };
}
