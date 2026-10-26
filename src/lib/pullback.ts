// Pullback entry gate (user rule): never enter at the tip of an impulse; wait until price is back near 1m EMA9.
import { ema } from "@/lib/trading";

type Bar = { high: number; low: number; close: number };

/** Returns a wait reason when price is stretched from 1m EMA9 in the trade direction, else null. */
export function pullbackGate(c1: Bar[], price: number, side: "long" | "short"): string | null {
  if (c1.length < 15) return null;
  const e9 = ema(c1.map((k) => k.close), 9).at(-1)!;
  const last = c1.slice(-14);
  const avg = last.reduce((s, k) => s + (k.high - k.low), 0) / last.length;
  const limit = Math.max(0.6, avg);
  const stretch = side === "long" ? price - e9 : e9 - price;
  return stretch > limit ? `⏳ انتظار ارتداد لـ EMA9 (بعيد ${stretch.toFixed(2)} > ${limit.toFixed(2)})` : null;
}
