import { validInstrument } from "@/lib/silver-risk";
import { atrSeries, type Bar, type Side } from "./htf";

export const PROFIT = { scalpMaxRR: 4, swingMaxRR: 4, harvestAt: 0.9, harvestFloor: 0.85, maxRiskUsd: 20 };

/** Tick-rounded targets never sacrifice the strategy's minimum reward/risk. */
export function boundedTarget(slPts: number, desired: number, tick: number, minRR: number, maxRR: number): number {
  if (![slPts, desired, tick].every(Number.isFinite) || slPts <= 0 || tick <= 0) return 0;
  const min = Math.ceil((minRR * slPts - 1e-9) / tick);
  const max = Math.floor((maxRR * slPts + 1e-9) / tick);
  return min <= max ? Math.min(max, Math.max(min, Math.ceil((desired - 1e-9) / tick))) * tick : 0;
}

/** One stop decision: never loosen a manual/broker stop; harvest outranks slower structure. */
export function protectedStop(a: { side: Side; entry: number; price: number; target: number; slPts: number; curSl: number; volume: number; digits: number; structure?: number | null }): { sl: number | null; harvesting: boolean } {
  const d = a.side === "long" ? 1 : -1;
  if (![a.entry, a.price, a.target, a.slPts, a.curSl, a.volume].every(Number.isFinite) || a.entry <= 0 || a.price <= 0 || a.slPts <= 0) return { sl: null, harvesting: false };
  const profit = (a.price - a.entry) * d, distance = (a.target - a.entry) * d;
  const harvesting = distance > 0 && profit >= PROFIT.harvestAt * distance - 1e-9;
  const candidates: number[] = [];
  if (a.structure != null) candidates.push(a.structure);
  if (profit >= a.slPts) candidates.push(a.entry);
  if (a.volume <= 0.01000001 && profit >= 2 * a.slPts) candidates.push(a.entry + d * a.slPts);
  if (a.volume <= 0.01000001 && profit >= 3 * a.slPts) candidates.push(a.entry + d * 2 * a.slPts);
  if (harvesting) candidates.push(a.entry + d * PROFIT.harvestFloor * distance);
  let sl: number | null = null;
  for (const candidate of candidates) {
    // Round away from market, not through the broker price.
    const scale = 10 ** a.digits;
    const rounded = (d === 1 ? Math.floor(candidate * scale + 1e-8) : Math.ceil(candidate * scale - 1e-8)) / scale;
    if (!Number.isFinite(rounded) || rounded <= 0 || (a.price - rounded) * d <= 0 || (a.curSl > 0 && (rounded - a.curSl) * d <= 0)) continue;
    if (sl == null || (rounded - sl) * d > 0) sl = rounded;
  }
  return { sl, harvesting };
}
/** Owner rule: scalp/momentum stops are always 10 USD of risk per 0.01 lot (gold = 10 points);
 * silver converts through broker tick metadata. Returns price distance, or 0 when unknown. */
export const FIXED_STOP_USD_PER_001 = 10;
export function fixedStopPts(symbol: string, instrument?: unknown): number {
  const v = validInstrument(instrument) ? instrument.tick_value_loss / instrument.tick_size : symbol === "XAUUSD" ? 100 : 0;
  if (!(v > 0)) return 0;
  const raw = FIXED_STOP_USD_PER_001 / (v * 0.01);
  const tick = validInstrument(instrument) ? instrument.tick_size : 0.01;
  return +(Math.round(raw / tick) * tick).toFixed(6);
}

/** P8 "Mode E": one stop manager for swing, scalp and momentum. Nothing moves before +1R; then the stop
 * locks a small profit past entry and trails 1.5 ATR behind the best price since entry. Tighten only. */
export const CHANDELIER = { atrMult: 1.5, minAtrBars: 15, minStepAtr: 0.05 };
export function chandelierParams(symbol: string): { beLock: number; minStopDist: number } {
  return symbol === "XAGUSD" ? { beLock: 0.02, minStopDist: 0.02 } : { beLock: 0.2, minStopDist: 0.2 };
}
/** Only fully post-entry, closed candles: M1 fills the entry M15 gap without importing pre-entry extremes. */
export function chandelierBars(m1: Bar[], m15: Bar[], t0: number, now: number, h1: Bar[] = []): Bar[] {
  if (!Number.isFinite(t0) || !Number.isFinite(now)) return [];
  const closed = (bars: Bar[], period: number) => bars.filter((b) => b.time >= t0 && b.time + period <= now);
  const first15 = m15[0]?.time ?? Infinity;
  return [...closed(h1, 3600).filter((b) => b.time + 3600 <= first15), ...closed(m15, 900), ...closed(m1, 60)];
}
export function chandelierStop(a: { side: Side; entry: number; price: number; slPts: number; curSl: number; barsSinceEntry: Bar[]; atrBars: Bar[]; digits: number; beLock: number; minStopDist: number }): number | null {
  const d = a.side === "long" ? 1 : -1;
  if (![a.entry, a.price, a.slPts, a.curSl, a.beLock, a.minStopDist].every(Number.isFinite) || a.entry <= 0 || a.price <= 0 || a.slPts <= 0) return null;
  const profit = (a.price - a.entry) * d;
  const secured = a.curSl > 0 && (a.curSl - a.entry) * d >= -1e-9;
  if (profit < a.slPts - 1e-9 && !secured) return null;
  const scale = 10 ** a.digits, tick = 1 / scale;
  const lock = a.entry + d * a.beLock;
  const candidates = [(a.price - lock) * d < a.minStopDist ? a.entry : lock];
  const atr = a.atrBars.length >= CHANDELIER.minAtrBars ? (atrSeries(a.atrBars).at(-1) ?? 0) : 0;
  if (atr > 0) {
    let peak = a.price;
    for (const b of a.barsSinceEntry) peak = d === 1 ? Math.max(peak, b.high) : Math.min(peak, b.low);
    candidates.push(peak - d * CHANDELIER.atrMult * atr);
  }
  const step = Math.max(tick, CHANDELIER.minStepAtr * atr);
  let sl: number | null = null;
  for (const candidate of candidates) {
    // Round away from market, never through the broker price.
    const rounded = (d === 1 ? Math.floor(candidate * scale + 1e-8) : Math.ceil(candidate * scale - 1e-8)) / scale;
    if (!Number.isFinite(rounded) || rounded <= 0 || (a.price - rounded) * d < a.minStopDist - 1e-9) continue;
    if (a.curSl > 0 && (rounded - a.curSl) * d < step - 1e-9) continue;
    if (sl == null || (rounded - sl) * d > 0) sl = rounded;
  }
  return sl;
}
