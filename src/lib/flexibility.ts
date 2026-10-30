// Pure "bot flexibility" readout for the Telegram server check: how many TURBO entry gates pass right now.
import { adx, atr, ema, rsi } from "@/lib/trading";
import { TURBO } from "@/lib/session-engine";
import { sessionVwap, SG } from "@/lib/scalp-guard";
import type { Bar } from "@/lib/scalp-guard";
import { h1TrendInfo, SWING, swingPivotOk, swingTimeBlock } from "@/lib/swing";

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
    [x >= TURBO.minAdx && x > xp, `📈 الزخم ADX: ${x.toFixed(0)} (لازم ≥ ${TURBO.minAdx} وصاعد)`],
    [gap >= TURBO.minGap, `🌊 وضوح الترند EMA21/55: ${gap.toFixed(2)} (لازم ≥ ${TURBO.minGap}${gap < TURBO.minGap ? " — سوق عرضي" : ""})`],
    [a >= TURBO.minAtr && a <= TURBO.maxAtr, `⚡ التقلب ATR: ${a.toFixed(2)} (المدى ${TURBO.minAtr}–${TURBO.maxAtr})`],
    [r >= rz[0] && r <= rz[1], `🎯 القوة RSI: ${r.toFixed(0)} (${up ? "شراء" : "بيع"} ${rz[0]}–${rz[1]}${r > rz[1] ? " — تشبّع" : r < rz[0] ? " — ضعيف" : ""})`],
    [vwOk, `🧭 المسار VWAP: ${vw.toFixed(2)} ± ${SG.vwapBuf} (السعر ${c.toFixed(2)})`],
    [spread == null || spread <= 0.4, `🛡️ السبريد: ${spread == null ? "-" : spread.toFixed(2)} (لازم ≤ 0.40)`],
  ];
  const ok = checks.filter((k) => k[0]).length;
  return { pct: Math.round((ok / checks.length) * 100), lines: checks.map(([p, t]) => `${p ? "✅" : "❌"} ${t}`) };
}

/** Swing readout: 1H trend + gap, 15m ADX/RSI/ATR, pivot and time guard — share of swing gates passing now. */
export function swingFlexibility(m15: Bar[], h1: Bar[], price: number, pivotP: number | null, nowMs: number): Flex {
  const n = m15.length - 1;
  if (n < 60 || h1.length < 61) return { pct: 0, lines: ["بيانات الشموع غير كافية"] };
  const t = h1TrendInfo(h1 as any);
  const cl = m15.map((k) => k.close);
  const x = adx(m15, 14).adx[n]!, r = rsi(cl, 14)[n]!, a = atr(m15, 14)[n]!;
  const long = t?.side === "long";
  const [lo, hi] = long ? SWING.bosRsi.long : SWING.bosRsi.short;
  const bias = pivotP == null ? null : price > pivotP ? "long" : "short";
  const tb = swingTimeBlock(nowMs);
  const checks: [boolean, string][] = [
    [!!t, `🏛️ ترند الساعة: ${t ? (long ? "صاعد" : "هابط") + (t.fresh ? " (انعطاف جديد)" : "") : "ما في ترند"}`],
    [!!t && t.gap > SWING.h1Gap, `📐 فرق EMA21/50 ساعة: ${t ? t.gap.toFixed(2) : "-"} (لازم > ${SWING.h1Gap})`],
    [x >= SWING.minAdx, `📈 الزخم ADX: ${x.toFixed(1)} (لازم ≥ ${SWING.minAdx})`],
    [!!t && r >= lo && r <= hi, `🎯 RSI: ${r.toFixed(0)} (${long ? "شراء" : "بيع"} ${(long ? SWING.pullRsi.long : SWING.pullRsi.short).join("–")} ارتداد / ${lo}–${hi} كسر)`],
    [a * 0.3 + SWING.minSl <= SWING.hardSl, `⚡ ATR: ${a.toFixed(2)} (الستوب 5.5–8.5، لحد 11 بنص لوت)`],
    [!t || swingPivotOk(t.side, bias as any, t.fresh, price, pivotP), `🧭 البيفوت: ${pivotP == null ? "-" : `${pivotP.toFixed(2)} — السعر ${price > pivotP ? "فوقه" : "تحته"}`}`],
    [!tb, `⏰ الوقت: ${tb ? tb.replace("سوينغ: ", "") : "مسموح"}`],
  ];
  const ok = checks.filter((k) => k[0]).length;
  return { pct: Math.round((ok / checks.length) * 100), lines: checks.map(([p, s]) => `${p ? "✅" : "❌"} ${s}`) };
}
