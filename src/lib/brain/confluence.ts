// MT5 X DIAB SMC+ICT confluence engine (pure, metals). Scores evidence from both schools; no single rule is mandatory
// except: never against a clear 4H trend, stop/target valid (>= minRR), lot affordable, and never re-enter a stopped zone.
import { silverSizing, validInstrument, type BrokerInstrument } from "@/lib/silver-risk";
import type { BotSymbol } from "@/lib/symbol-config";
import { PROFIT, boundedTarget } from "./profit-policy";
import { crossMetal } from "./cross-metal";
import { hourlyBias, hourlyEntryBlock } from "./entry-policy";
import {
  HTF,
  atrSeries,
  trend4h,
  findBos,
  bosZones,
  swings,
  swingPts,
  goldLot,
  type Bar,
  type Side,
  type HtfSignal,
} from "./htf";

export const CONF = { minScore: 5, sweepLookback: 8, stopReuseTol: 0.5 }; // tol in ATR

export type StoppedZone = { side: Side; entry: number; stop: number };
const body = (b: Bar) => {
  const r = b.high - b.low;
  return r > 0 ? Math.abs(b.close - b.open) / r : 0;
};
const r2 = (x: number) => +x.toFixed(2);

/** Liquidity session of a UTC second: London 07-11, New York 12-16, else null. */
export function session(sec: number): "london" | "ny" | null {
  const h = new Date(sec * 1000).getUTCHours();
  return h >= 7 && h < 11 ? "london" : h >= 12 && h < 17 ? "ny" : null;
}

/** Asia (00-07 UTC today) and previous UTC day highs/lows from M15. */
/** Asia (00-07 UTC today) and previous UTC day highs/lows from M15. */
export function keyLevels(m15: Bar[], nowSec: number) {
  const day = Math.floor(nowSec / 86400) * 86400;
  const isMon = new Date(nowSec * 1000).getUTCDay() === 1;
  const prevStart = isMon ? day - 3 * 86400 : day - 86400;
  const prevEnd = isMon ? day - 2 * 86400 : day;
  const asia = m15.filter((b) => b.time >= day && b.time < day + 7 * 3600);
  const prev = m15.filter((b) => b.time >= prevStart && b.time < prevEnd);
  const hl = (a: Bar[]) =>
    a.length
      ? { hi: Math.max(...a.map((x) => x.high)), lo: Math.min(...a.map((x) => x.low)) }
      : null;
  return { asia: hl(asia), prev: hl(prev) };
}

/** ICT: sweep of Asia/prev-day liquidity in the last bars, then a M15 market structure shift the other way. */
export function ictSetup(m15: Bar[], nowSec: number): { side: Side; level: string } | null {
  const k = keyLevels(m15, nowSec),
    recent = m15.slice(-CONF.sweepLookback),
    last = m15.at(-1);
  if (!last || recent.length < 4) return null;
  const lows = [
      ["قاع آسيا", k.asia?.lo],
      ["قاع أمس", k.prev?.lo],
    ] as const,
    highs = [
      ["قمة آسيا", k.asia?.hi],
      ["قمة أمس", k.prev?.hi],
    ] as const;
  const sp = swingPts(m15.slice(-40));
  for (const [name, lv] of lows)
    if (lv != null && recent.some((b) => b.low < lv) && last.close > lv) {
      const sh = sp.hi.at(-1);
      if (sh && last.close > sh.p) return { side: "long", level: name };
    }
  for (const [name, lv] of highs)
    if (lv != null && recent.some((b) => b.high > lv) && last.close < lv) {
      const sl = sp.lo.at(-1);
      if (sl && last.close < sl.p) return { side: "short", level: name };
    }
  return null;
}

export function decideConfluence(a: {
  h4: Bar[];
  h1: Bar[];
  m15: Bar[];
  nowSec: number;
  balance: number;
  tradesToday: number;
  stopped: StoppedZone[];
  symbol?: BotSymbol;
  instrument?: BrokerInstrument;
  peer?: Bar[];
}): { signal: (HtfSignal & { score: number }) | null; reason: string; score: number } {
  const no = (reason: string, score = 0) => ({ signal: null, reason, score });
  if (a.tradesToday >= HTF.maxPerDay) return no("وصلنا عدد صفقات اليوم");
  if (a.h1.length < 120) return no("شموع الساعة ما بتكفي");
  const t4 = trend4h(a.h4),
    ict = ictSetup(a.m15, a.nowSec),
    ses = session(a.nowSec);
  if (t4 && ict && ict.side !== t4) return no("نموذج ICT عكس اتجاه 4H");
  const hb = hourlyBias(a.h1)?.side;
  const side = t4 ?? ict?.side ?? hb;
  if (!side) return no("ما في اتجاه ولا نموذج");
  const directionBlock = hourlyEntryBlock(a.h1, a.m15, side);
  if (directionBlock) return no(directionBlock);
  const atrs = atrSeries(a.h1),
    atr = atrs.at(-1)!,
    d = side === "long" ? 1 : -1;
  const sorted = atrs.slice(-100).sort((x, y) => x - y),
    ratio = atr / (sorted[sorted.length >> 1] || atr);
  if (ratio > HTF.atrWild) return no("السوق منفجر (ATR)");
  const k = a.h1.at(-1)!;
    const wave = a.h1.slice(-30);
const waveHi = Math.max(...wave.map((b) => b.high));
const waveLo = Math.min(...wave.map((b) => b.low));
const mid = (waveHi + waveLo) / 2;
if (side === "long" && k.close > mid) return no("السعر في منطقة غالية (Premium) — ممنوع الشراء");
if (side === "short" && k.close < mid) return no("السعر في منطقة رخيصة (Discount) — ممنوع البيع");

const why: string[] = [];
  let score = 0,
    zone: { kind: "fvg" | "ob"; top: number; bottom: number } | undefined;
  if (t4) {
    score += 2;
    why.push(`📐 اتجاه 4H ${side === "long" ? "صاعد" : "هابط"} (+2)`);
  } else if (hb === side) {
    score += 1;
    why.push("📐 هيكل 1H بنفس الاتجاه (+1)");
  }
  const bos = findBos(a.h1, side);
  if (bos) {
    score += 1;
    why.push(`💥 كسر هيكل 1H عند ${r2(bos.level)} (+1)`);
    zone = bosZones(a.h1, side, bos).find((z) =>
      side === "long"
        ? k.low <= z.top && k.close > z.bottom
        : k.high >= z.bottom && k.close < z.top,
    );
    if (zone) {
      score += 2;
      why.push(
        `${zone.kind === "fvg" ? "🕳️ اختبار FVG" : "🧱 اختبار Order Block"} ${r2(zone.bottom)}–${r2(zone.top)} (+2)`,
      );
    }
  }
  if (ict) {
    score += 3;
    why.push(`🪤 ICT: سحب سيولة ${ict.level} + MSS على 15د (+3)`);
  }
  const firm = body(k) >= HTF.firmBody && (k.close - k.open) * d > 0;
  if (firm) {
    score += 1;
    why.push("🕯️ شمعة رفض قوية (+1)");
  }
  if (ses) {
    score += 1;
    why.push(`🕐 جلسة ${ses === "london" ? "لندن" : "نيويورك"} (+1)`);
  }
  if (ratio < HTF.atrDead) {
    score -= 1;
    why.push("😴 السوق هادي (−1)");
  }
  // Cross-metal evidence cannot create a swing setup without local BOS or ICT.
  if (bos || ict) {
    const evidence = crossMetal({
      own: a.h1,
      ...(a.peer ? { peer: a.peer } : {}),
      side,
      nowSec: a.nowSec,
      intervalSec: 3600,
    });
    score += evidence.bonus;
    why.push(...evidence.why);
  }
  if (score < CONF.minScore) return no(`تقييم ${score}/${CONF.minScore} ما بيكفي`, score);
  if ((k.close - k.open) * d < 0 && !ict) return no("الشمعة الأخيرة عكس الاتجاه", score);
  const entry = k.close;
  if (
    a.stopped.some(
      (s) =>
        s.side === side &&
        Math.abs(entry - s.entry) <= CONF.stopReuseTol * atr + Math.abs(s.entry - s.stop) * 0.5,
    )
  )
    return no("نفس المنطقة ضربت ستوب اليوم", score);
  const recentExt =
    side === "long"
      ? Math.min(...a.h1.slice(-3).map((x) => x.low))
      : Math.max(...a.h1.slice(-3).map((x) => x.high));
  const structStop =
    (zone
      ? side === "long"
        ? Math.min(recentExt, zone.bottom)
        : Math.max(recentExt, zone.top)
      : recentExt) -
    d * 0.1 * atr;
  let slPts = Math.abs(entry - structStop);
  if (slPts > HTF.slAtrMax * atr) return no("الستوب الهيكلي أوسع من الحد المسموح", score);
  slPts = Math.max(slPts, HTF.slAtrMin * atr);
  const opp = swings(a.h1.slice(-60))[side === "long" ? "hi" : "lo"].filter(
    (x) => (x - entry) * d > 0,
  );
  const liq = opp.length ? (side === "long" ? Math.min(...opp) : Math.max(...opp)) : null;
  const tgtDist = liq != null ? Math.abs(liq - entry) : HTF.minRR * slPts;
  const silver = a.symbol === "XAGUSD";
  if (silver && !validInstrument(a.instrument))
    return no("مواصفات عقد الفضة غير واصلة من MT5", score);
  const digits = silver ? (a.instrument?.digits ?? 3) : 2;
  const round = (x: number) => +x.toFixed(digits);
  const tick = silver ? (a.instrument?.tick_size ?? 0.001) : 0.01;
  const stop = silver
    ? round(
        (side === "long" ? Math.floor((entry - slPts) / tick) : Math.ceil((entry + slPts) / tick)) *
          tick,
      )
    : r2(entry - d * slPts);
  const distance = Math.abs(entry - stop);
  const sizing = silver ? silverSizing(a.balance, distance, a.instrument) : null;
  const lot = silver ? (sizing?.lot ?? 0) : goldLot(a.balance, slPts);
  if (!lot)
    return no(
      silver
        ? "لوت الفضة 0.01 يتجاوز مخاطرة 1.5% أو مواصفات الوسيط غير صالحة"
        : "الرصيد ما بيتحمل أقل لوت",
      score,
    );
  // P8: fixed 4R finish line; the chandelier stop harvests earlier exits.
  const targetDistance = boundedTarget(distance, 4 * distance, tick, HTF.minRR, PROFIT.swingMaxRR);
  if (!targetDistance) return no("الهدف غير صالح بعد تقريب الوسيط", score);
  const target = round(entry + d * targetDistance);
  why.push(`⭐ التقييم ${score} (الحد ${CONF.minScore})`, `📏 ATR ${r2(atr)}`);
  return {
    reason: "ok",
    score,
    signal: {
      side,
      type: zone?.kind ?? "fvg",
      entry,
      stop,
      target,
      slPts: silver ? round(distance) : r2(slPts),
      atr: round(atr),
      lot,
      riskUsd: r2(sizing?.riskUsd ?? slPts * lot * HTF.valuePerLotPt),
      why,
      score,
    },
  };
}
