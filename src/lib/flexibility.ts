// Pure "bot flexibility" readout for the Telegram server check: how many TURBO entry gates pass right now.
import { adx, atr, ema, rsi } from "@/lib/trading";
import { TURBO } from "@/lib/session-engine";
import { sessionVwap, SG } from "@/lib/scalp-guard";
import type { Bar } from "@/lib/scalp-guard";

export type Flex = { pct: number; lines: string[] };

export function botFlexibility(c1: Bar[], spread: number | null): Flex {
  const n = c1.length - 1;
  if (n < 60) return { pct: 0, lines: ["بيانات الشموع غير كافية"] };
  const cl = c1.map((k) => k.close), c = cl[n]!;
  const ax = adx(c1, TURBO.adxP).adx, x = ax[n]!, xp = ax[n - 1]!;
  const a = atr(c1, TURBO.atrP)[n]!, r = rsi(cl, TURBO.rsiP)[n]!;
  const e21 = ema(cl, TURBO.mid)[n]!, e55 = ema(cl, TURBO.slow)[n]!, gap = Math.abs(e21 - e55);
  const vw = sessionVwap(c1) ?? c, up = e21 > e55;
  const vwOk = up ? c > vw + SG.vwapBuf : c < vw - SG.vwapBuf;
  const rz = up ? TURBO.buyRsi : TURBO.sellRsi;
  const checks: [boolean, string][] = [
    [x >= TURBO.minAdx && x > xp, `ADX ${x.toFixed(0)} (لازم ≥${TURBO.minAdx} وصاعد)`],
    [gap >= TURBO.minGap, `فرق EMA21/55 ${gap.toFixed(2)} (لازم ≥${TURBO.minGap})`],
    [a >= TURBO.minAtr && a <= TURBO.maxAtr, `ATR ${a.toFixed(2)} (المدى ${TURBO.minAtr}–${TURBO.maxAtr})`],
    [r >= rz[0] && r <= rz[1], `RSI ${r.toFixed(0)} (المدى ${rz[0]}–${rz[1]} ${up ? "شراء" : "بيع"})`],
    [vwOk, `VWAP ${vw.toFixed(2)} ± ${SG.vwapBuf} (السعر ${c.toFixed(2)})`],
    [spread == null || spread <= 0.4, `سبريد ${spread == null ? "-" : spread.toFixed(2)} (لازم ≤0.40)`],
  ];
  const ok = checks.filter((k) => k[0]).length;
  return { pct: Math.round((ok / checks.length) * 100), lines: checks.map(([p, t]) => `${p ? "✅" : "❌"} ${t}`) };
}
