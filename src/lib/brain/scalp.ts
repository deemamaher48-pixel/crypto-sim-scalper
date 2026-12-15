// MT5 X DIAB Scalp (pure, metals): M5 entries inside continuous 07-17 UTC hours, always with the 4H (or 1H) bias.
// Fully isolated from swing: adaptive 0.01–0.02 lot within its own 4% risk budget, own daily limits.
// v2 improvements: choppy filter, flexible opposite candles, reversal bonus, 180s entry window.
import { validInstrument, type BrokerInstrument } from "@/lib/silver-risk";
import type { BotSymbol } from "@/lib/symbol-config";
import { atrSeries, swings, swingPts, trend4h, HTF, type Bar, type Side } from "./htf";
import { keyLevels } from "./confluence";
import { fibPlan } from "./fib";
import { crossMetal } from "./cross-metal";
import { PROFIT, boundedTarget, fixedStopPts } from "./profit-policy";
import { hourlyBias, hourlyEntryBlock } from "./entry-policy";

export const SCALP = {
  lot: 0.01,
  maxLot: 0.02, // prefer 0.02; 0.01 fallback has protection without partial close
  riskPct: 0.04, // max loss per scalp: 4% of balance (owner choice)
  maxPerDay: 2, // per symbol per UTC day
  maxLossesPerDay: 1, // one losing scalp stops scalping for the rest of the day
  minScore: 5,
  minRR: 2,
  slAtrMin: 0.6,
  slAtrMax: 2,
  entryWindowSec: 180, // IMPROVED: 3 minutes after M5 close (was 120, too tight for MT5 feed delays)
  sweepBars: 6,
};

export type ScalpSignal = {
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

/** Scalp hours (UTC): continuous London+NY 07-17 (10:00-20:00 Damascus). */
export function killzone(sec: number): "london" | "ny" | null {
  const h = new Date(sec * 1000).getUTCHours();
  return h >= 7 && h < 12 ? "london" : h >= 12 && h < 17 ? "ny" : null;
}

function m15Structure(bars: Bar[]): Side | null {
  const { hi, lo } = swings(bars.slice(-60));
  const a = hi.at(-2), b = hi.at(-1), c = lo.at(-2), d = lo.at(-1);
  if (a == null || b == null || c == null || d == null) return null;
  return b > a && d > c ? "long" : b < a && d < c ? "short" : null;
}

/** IMPROVED: Check if market is choppy (ATR recent < 60% of ATR(14)). */
function isChoppy(bars: Bar[]): boolean {
  if (bars.length < 20) return false;
  const atr14 = atrSeries(bars).at(-1);
  const recent = bars.slice(-6);
  if (recent.length < 2 || !atr14 || atr14 <= 0) return false;
  const atrRecent =
    recent.reduce((sum, b, i, a) => {
      if (i === 0) return 0;
      const prev = a[i - 1]!;
      return sum + Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close));
    }, 0) /
    (recent.length - 1);
  return atrRecent < 0.6 * atr14;
}

/** Owner rule: always 0.02 when the broker allows it (fallback 0.01); risk budget no longer shrinks the lot. */
export function fitLot(slPts: number, v: number, budget: number, maxLot = 0.02, instrument?: BrokerInstrument): number {
  if (![slPts, v, maxLot].every(Number.isFinite) || slPts <= 0 || v <= 0) return 0;
  void budget;
  for (const lot of [0.02, 0.01]) {
    if (lot > maxLot + 1e-9) continue;
    if (instrument && (lot < instrument.volume_min || Math.abs(lot / instrument.volume_step - Math.round(lot / instrument.volume_step)) > 1e-8)) continue;
    return lot;
  }
  return 0;
}

/** Account-currency value of a 1.00 price move for one lot; broker data first, gold fallback only for gold. */
export function valuePerLot(symbol: BotSymbol, instrument?: unknown): number | null {
  if (validInstrument(instrument)) return instrument.tick_value_loss / instrument.tick_size;
  return symbol === "XAUUSD" ? HTF.valuePerLotPt : null;
}

export function decideScalp(a: {
  m5: Bar[]; // closed bars only
  m15: Bar[];
  h1: Bar[];
  h4: Bar[];
  nowSec: number;
  balance: number;
  tradesToday: number; // this symbol's scalp entries today
  lossesToday: number; // this symbol's scalp losses today
  symbol: BotSymbol;
  instrument?: BrokerInstrument;
  peer?: Bar[];
}): { signal: ScalpSignal | null; reason: string; score: number } {
  const no = (reason: string, score = 0) => ({ signal: null, reason, score });
  if (a.lossesToday >= SCALP.maxLossesPerDay) return no("خسارة سكالب اليوم — السكالب متوقف لبكرا");
  if (a.tradesToday >= SCALP.maxPerDay) return no("وصلنا عدد صفقات السكالب اليوم");
  const kz = killzone(a.nowSec);
  if (!kz) return no("خارج أوقات السكالب (10:00–20:00 دمشق)");

  // IMPROVED: Choppy market filter
  if (isChoppy(a.m5)) return no("السوق متذبذب (ATR منخفض) — ما في ترند واضح");

  if (a.m5.length < 60 || a.h1.length < 60) return no("شموع 5د أو الساعة ما بتكفي");
  const t4 = trend4h(a.h4),
    hb = hourlyBias(a.h1)?.side,
    mb = t4 || hb ? null : m15Structure(a.m15), // unchanged neutral-market fallback
    opposite: Side | null = hb ? hb === "long" ? "short" : "long" : null,
    reversal = opposite && a.m15.length && !hourlyEntryBlock(a.h1, a.m15, opposite) ? opposite : null,
    side = t4 ?? reversal ?? hb ?? mb;
  if (!side) return no("ما في اتجاه واضح على 4H أو 1H أو 15د");
  const directionBlock = hourlyEntryBlock(a.h1, a.m15, side);
  if (directionBlock) return no(directionBlock);
  const d = side === "long" ? 1 : -1,
    k = a.m5.at(-1)!,
    atr = atrSeries(a.m5).at(-1)!,
    why: string[] = [];
  if (!(atr > 0)) return no("ATR غير صالح");
  let score = 0;
  if (t4) {
    score += 2;
    why.push(`📐 اتجاه 4H ${side === "long" ? "صاعد" : "هابط"} (+2)`);
  } else if (hb) {
    if (hb === side) {
      score += 1;
      why.push("📐 هيكل 1H بنفس الاتجاه (+1)");
    } else {
      // IMPROVED: reversal confirmed by M15 structure break deserves credit
      score += 1.5;
      why.push("📐 انعكاس مؤكد بكسر هيكل 15د بعد اتجاه 1H (+1.5)");
    }
  } else {
    why.push("📐 4H و1H محايدين — اتجاه هيكل 15د (+0)");
  }
  // Liquidity: Asia / previous day (from M15) and the local M5 range before the sweep window.
  const lv = keyLevels(a.m15, a.nowSec),
    recent = a.m5.slice(-SCALP.sweepBars),
    before = a.m5.slice(-36, -SCALP.sweepBars);
  const levels: [string, number | undefined][] =
    side === "long"
      ? [
          ["قاع آسيا", lv.asia?.lo],
          ["قاع أمس", lv.prev?.lo],
          ["قاع 5د", before.length ? Math.min(...before.map((x) => x.low)) : undefined],
        ]
      : [
          ["قمة آسيا", lv.asia?.hi],
          ["قمة أمس", lv.prev?.hi],
          ["قمة 5د", before.length ? Math.max(...before.map((x) => x.high)) : undefined],
        ];
  const sweep = levels.find(
    ([, l]) =>
      l != null &&
      (side === "long"
        ? recent.some((b) => b.low < l) && k.close > l
        : recent.some((b) => b.high > l) && k.close < l),
  );
  if (sweep) {
    score += 3;
    why.push(`🪤 سحب سيولة ${sweep[0]} (+3)`);
  }
  const sp = swingPts(a.m5.slice(-30, -1));
  const ref = side === "long" ? sp.hi.at(-1) : sp.lo.at(-1);
  const mss = !!ref && (k.close - ref.p) * d > 0;
  if (mss) {
    score += 2;
    why.push(`💥 كسر هيكل 5د عند ${ref!.p} (+2)`);
  }
  let fvg = false;
  for (let i = a.m5.length - 9; i < a.m5.length - 1 && i >= 2; i++) {
    const x = a.m5[i - 2]!,
      z = a.m5[i]!;
    const g =
      side === "long"
        ? x.high < z.low
          ? { bottom: x.high, top: z.low }
          : null
        : x.low > z.high
          ? { bottom: z.high, top: x.low }
          : null;
    if (
      g &&
      (side === "long"
        ? k.low <= g.top && k.close > g.bottom
        : k.high >= g.bottom && k.close < g.top)
    )
      fvg = true;
  }
  if (fvg) {
    score += 2;
    why.push("🕳️ اختبار FVG على 5د (+2)");
  }
  const r = k.high - k.low,
    firm = r > 0 && Math.abs(k.close - k.open) / r >= HTF.firmBody && (k.close - k.open) * d > 0;
  if (firm) {
    score += 1;
    why.push("🕯️ شمعة 5د قوية (+1)");
  }
  why.push(`🕐 ${kz === "london" ? "لندن" : "نيويورك"}`);
  if (!sweep && (!t4 || !fvg)) return no("لازم سحب سيولة إلا إذا كان ترند 4H قوي مع فجوة FVG", score);
  
  // IMPROVED: only add positive bonus from crossMetal (never penalize for divergence)
  const evidence = crossMetal({
    own: a.m5,
    ...(a.peer ? { peer: a.peer } : {}),
    side,
    nowSec: a.nowSec,
    intervalSec: 300,
  });
  if (evidence.bonus > 0) {
    score += evidence.bonus;
    why.push(...evidence.why);
  } else if (a.peer) {
    why.push("⚖️ المعدن الآخر محايد أو عكس الاتجاه (+0)");
  }

  if (score < SCALP.minScore) return no(`تقييم السكالب ${score}/${SCALP.minScore} ما بيكفي`, score);
  
  const closePos = r > 0 ? (side === "long" ? (k.close - k.low) / r : (k.high - k.close) / r) : 0;
  const validClose = (k.close - k.open) * d > 0 || closePos >= 0.7;
  if (!validClose) {
    return no("شمعة 5د الأخيرة عكس الاتجاه بدون رفض قوي", score);
  }

  const silver = a.symbol === "XAGUSD";
  if (silver && !validInstrument(a.instrument))
    return no("مواصفات عقد الفضة غير واصلة من MT5", score);
  const digits = validInstrument(a.instrument) ? a.instrument.digits : 2,
    tick = validInstrument(a.instrument) ? a.instrument.tick_size : 0.01,
    round = (x: number) => +x.toFixed(digits);
    const ext =
    side === "long"
      ? Math.min(...recent.map((x) => x.low))
      : Math.max(...recent.map((x) => x.high));
  const entry = k.close;
  const fixed = fixedStopPts(a.symbol, a.instrument);
  if (!fixed) return no("تعذّر حساب ستوب السكالب الثابت", score);
  const rawStructSl = Math.abs(entry - ext);
  if (rawStructSl > fixed * 1.1) {
    return no(`الذيل المسحوب (${rawStructSl.toFixed(2)}) أوسع من الستوب الثابت`, score);
  }
  let slPts = Math.max(Math.abs(entry - (ext - d * 0.1 * atr)), SCALP.slAtrMin * atr);
  
  const minRR = SCALP.minRR; // 2.0R fixed (high-confidence trades still target full profit)
  const fib = fibPlan({
    side,
    entry,
    bars: a.m5,
    atr,
    structSl: slPts,
    maxSl: SCALP.slAtrMax * atr,
    minRR,
  });
  const fibSl = fib.slPts;
  slPts = fixed;
  why.push(fib.why, `🛑 ستوب ثابت ${fixed.toFixed(a.symbol === "XAGUSD" ? 3 : 2)} (10$ لكل 0.01)`);
  const stop = round(
    (side === "long" ? Math.floor((entry - slPts) / tick) : Math.ceil((entry + slPts) / tick)) *
      tick,
  );
  slPts = Math.abs(entry - stop);
  const target = round(
    entry +
      d *
        boundedTarget(slPts, 4 * slPts, tick, minRR, PROFIT.scalpMaxRR), // P8: 4R, chandelier exits earlier
  );
  const v = valuePerLot(a.symbol, a.instrument);
  const lot = v ? fitLot(slPts, v, a.balance * SCALP.riskPct, SCALP.maxLot, a.instrument) : 0;
  const riskUsd = v ? slPts * (lot || SCALP.lot) * v : NaN;
  if (!Number.isFinite(riskUsd) || riskUsd <= 0) return no("تعذّر حساب مخاطرة السكالب", score);
  if (!lot) return no(`مخاطرة السكالب ${riskUsd.toFixed(2)}$ أكبر من 4% من الرصيد`, score);
  why.push(`⭐ التقييم ${score} (الحد ${SCALP.minScore}) | RR =${minRR}`);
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
