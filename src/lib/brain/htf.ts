// MT5 X DIAB v2 (pure): 4H trend + 1H entry at FVG / volume-profile / sweep zones, ATR stops, strict risk.
export type Bar = { time: number; open: number; high: number; low: number; close: number; volume?: number };
export type Side = "long" | "short";
export type HtfSym = "XAUUSD" | "US100";
export type HtfSignal = { side: Side; type: "fvg" | "value" | "sweep"; entry: number; stop: number; target: number; slPts: number; atr: number; lot: number; riskUsd: number; why: string[] };

export const HTF = {
  riskPct: 0.01,          // gold risk per trade
  nasMaxRiskPct: 0.02,    // NASDAQ fixed 1 lot: skip when the stop costs more
  dailyLossPct: 0.03,
  weeklyLossPct: 0.06,
  minRR: 2,
  slAtrMin: 1, slAtrMax: 1.5,
  atrDead: 0.5, atrWild: 2.5, // ATR vs its 100-bar median
  firmBody: 0.55,
  entryWindowSec: 10 * 60,    // act only in the first 10 min after an hourly close
  maxOpen: 2,
  valuePerLotPt: { XAUUSD: 100, US100: 1 } as Record<HtfSym, number>,
};

const body = (b: Bar) => { const r = b.high - b.low; return r > 0 ? Math.abs(b.close - b.open) / r : 0; };
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)]! : 0; };

export function atrSeries(b: Bar[], n = 14): number[] {
  const tr = b.map((x, i) => (i ? Math.max(x.high - x.low, Math.abs(x.high - b[i - 1]!.close), Math.abs(x.low - b[i - 1]!.close)) : x.high - x.low));
  const out: number[] = []; let a = 0;
  tr.forEach((t, i) => { a = i < n ? (a * i + t) / (i + 1) : (a * (n - 1) + t) / n; out.push(a); });
  return out;
}

/** Volume profile: POC and 70% value area from tick volume spread across each bar's range. */
export function volumeProfile(b: Bar[], bins = 30) {
  const lo = Math.min(...b.map((x) => x.low)), hi = Math.max(...b.map((x) => x.high)), step = (hi - lo) / bins || 1;
  const v = new Array(bins).fill(0) as number[];
  for (const x of b) {
    const a = Math.max(0, Math.floor((x.low - lo) / step)), z = Math.min(bins - 1, Math.floor((x.high - lo) / step));
    for (let i = a; i <= z; i++) v[i]! += (x.volume || 1) / (z - a + 1);
  }
  let p = v.indexOf(Math.max(...v)), l = p, h = p, acc = v[p]!; const tot = v.reduce((s, x) => s + x, 0);
  while (acc < tot * 0.7 && (l > 0 || h < bins - 1)) {
    const dn = l > 0 ? v[l - 1]! : -1, up = h < bins - 1 ? v[h + 1]! : -1;
    if (up >= dn) acc += v[++h]!; else acc += v[--l]!;
  }
  return { poc: lo + (p + 0.5) * step, val: lo + l * step, vah: lo + (h + 1) * step };
}

/** Fractal-2 swing points. */
export function swings(b: Bar[]) {
  const hi: number[] = [], lo: number[] = [];
  for (let i = 2; i < b.length - 2; i++) {
    const x = b[i]!, n = [b[i - 2]!, b[i - 1]!, b[i + 1]!, b[i + 2]!];
    if (n.every((y) => x.high >= y.high)) hi.push(x.high);
    if (n.every((y) => x.low <= y.low)) lo.push(x.low);
  }
  return { hi, lo };
}

/** 4H trend: higher highs + higher lows and close above the value area (mirror for down); else no trade. */
export function trend4h(h4: Bar[]): Side | null {
  if (h4.length < 30) return null;
  const { hi, lo } = swings(h4.slice(-60)), vp = volumeProfile(h4.slice(-60)), c = h4.at(-1)!.close;
  if (hi.length < 2 || lo.length < 2) return null;
  const [h1, h2] = hi.slice(-2) as [number, number], [l1, l2] = lo.slice(-2) as [number, number];
  if (h2 > h1 && l2 > l1 && c > vp.vah) return "long";
  if (h2 < h1 && l2 < l1 && c < vp.val) return "short";
  return null;
}

/** Unfilled 1H fair value gaps in the trade direction. */
export function fvgZones(h1: Bar[], side: Side) {
  const z: { top: number; bottom: number }[] = [];
  for (let i = 2; i < h1.length; i++) {
    const a = h1[i - 2]!, c = h1[i]!;
    const g = side === "long" ? (a.high < c.low ? { bottom: a.high, top: c.low } : null) : (a.low > c.high ? { bottom: c.high, top: a.low } : null);
    if (!g) continue;
    const later = h1.slice(i + 1, -1); // the signal bar itself may tag it
    const filled = later.some((x) => (side === "long" ? x.low < g.bottom : x.high > g.top));
    if (!filled) z.push(g);
  }
  return z;
}

export function goldLot(balance: number, slPts: number) {
  const raw = (balance * HTF.riskPct) / (slPts * HTF.valuePerLotPt.XAUUSD);
  const lot = Math.floor(raw * 100) / 100;
  return lot >= 0.01 ? lot : raw * 1.5 >= 0.01 ? 0.01 : 0; // 0.01 allowed up to 1.5% risk, else skip
}

/** Account brakes from realised results (USD, negative = loss). */
export function riskBrake(a: { balance: number; todayPnl: number; weekPnl: number; lastTwoLossAt: number | null; nowSec: number }): string | null {
  if (a.todayPnl <= -a.balance * HTF.dailyLossPct) return "daily_loss";
  if (a.weekPnl <= -a.balance * HTF.weeklyLossPct) return "weekly_loss";
  if (a.lastTwoLossAt != null && Math.floor(a.nowSec / 14400) === Math.floor(a.lastTwoLossAt / 14400)) return "two_losses_wait_4h";
  return null;
}

/** Decide on the last CLOSED 1H bar. */
export function decide1h(a: { sym: HtfSym; h4: Bar[]; h1: Bar[]; balance: number; spread: number | null }): { signal: HtfSignal | null; reason: string } {
  const { sym, h1 } = a;
  if (h1.length < 120) return { signal: null, reason: "شموع الساعة ما بتكفي" };
  const side = trend4h(a.h4);
  if (!side) return { signal: null, reason: "اتجاه 4H مو واضح" };
  const atrs = atrSeries(h1), atr = atrs.at(-1)!, ratio = atr / (median(atrs.slice(-100)) || atr);
  if (ratio < HTF.atrDead) return { signal: null, reason: "السوق ميت (ATR)" };
  if (ratio > HTF.atrWild) return { signal: null, reason: "السوق منفجر (ATR)" };
  const k = h1.at(-1)!, d = side === "long" ? 1 : -1;
  if (body(k) < HTF.firmBody || (k.close - k.open) * d <= 0) return { signal: null, reason: "شمعة الساعة مو قوية" };
  const vp = volumeProfile(h1.slice(-120)), pad = 0.15 * atr;
  const touches = (top: number, bottom: number) => (side === "long" ? k.low <= top && k.close > bottom : k.high >= bottom && k.close < top);
  let type: HtfSignal["type"] | null = null, zoneEdge = 0;
  const fvg = fvgZones(h1.slice(-50), side).find((z) => touches(z.top, z.bottom));
  if (fvg) { type = "fvg"; zoneEdge = side === "long" ? fvg.bottom : fvg.top; }
  const lvl = side === "long" ? [vp.poc, vp.val] : [vp.poc, vp.vah];
  const hitLvl = !type && lvl.find((l) => touches(l + pad, l - pad));
  if (hitLvl) { type = "value"; zoneEdge = hitLvl - d * pad; }
  const prev = h1.slice(-11, -1), ext = side === "long" ? Math.min(...prev.map((x) => x.low)) : Math.max(...prev.map((x) => x.high));
  if (!type && (side === "long" ? k.low < ext && k.close > ext : k.high > ext && k.close < ext)) { type = "sweep"; zoneEdge = ext; }
  if (!type) return { signal: null, reason: "ما في منطقة دخول (FVG / POC / سحب سيولة)" };
  const structStop = (side === "long" ? Math.min(k.low, zoneEdge) : Math.max(k.high, zoneEdge)) - d * 0.1 * atr;
  const dist = Math.abs(k.close - structStop);
  if (dist > HTF.slAtrMax * atr) return { signal: null, reason: "الستوب الهيكلي أعرض من 1.5×ATR" };
  const slPts = Math.max(dist, HTF.slAtrMin * atr);
  const opp = swings(h1.slice(-60))[side === "long" ? "hi" : "lo"].filter((x) => (x - k.close) * d > 0);
  const liq = opp.length ? (side === "long" ? Math.min(...opp) : Math.max(...opp)) : null;
  const tgtDist = Math.max(HTF.minRR * slPts, liq != null ? Math.abs(liq - k.close) : 0);
  let lot: number, riskUsd: number;
  if (sym === "XAUUSD") {
    lot = goldLot(a.balance, slPts);
    if (!lot) return { signal: null, reason: "الرصيد ما بيتحمل أقل لوت" };
    riskUsd = slPts * lot * HTF.valuePerLotPt.XAUUSD;
  } else {
    lot = 1; riskUsd = slPts * HTF.valuePerLotPt.US100;
    if (riskUsd > a.balance * HTF.nasMaxRiskPct) return { signal: null, reason: `مخاطرة ${riskUsd.toFixed(0)}$ أكبر من 2%` };
  }
  const r2 = (x: number) => +x.toFixed(2);
  const why = [`📐 اتجاه 4H ${side === "long" ? "صاعد" : "هابط"}`, type === "fvg" ? "🕳️ رجوع لفجوة سيولة FVG" : type === "value" ? "📊 رجوع لـ POC / منطقة القيمة" : "🪤 سحب سيولة ورجوع", `📏 ATR ${r2(atr)}`];
  return { reason: "ok", signal: { side, type, entry: k.close, stop: r2(k.close - d * slPts), target: r2(k.close + d * tgtDist), slPts: r2(slPts), atr: r2(atr), lot, riskUsd: r2(riskUsd), why } };
}

/** Trail behind the last 1H swing once profit reaches 1.5R (no early break-even); tighten only. */
export function htfTrail(a: { side: Side; entry: number; slPts: number; price: number; curSl: number; h1: Bar[] }): number | null {
  const d = a.side === "long" ? 1 : -1;
  if ((a.price - a.entry) * d < 1.5 * a.slPts) return null;
  const last = a.h1.slice(-3), lvl = a.side === "long" ? Math.min(...last.map((x) => x.low)) : Math.max(...last.map((x) => x.high));
  const n = +lvl.toFixed(2);
  if ((n - a.entry) * d <= 0) return null;
  if (a.curSl && (n - a.curSl) * d <= 0) return null;
  return n;
}
