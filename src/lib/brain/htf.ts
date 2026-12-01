// MT5 X DIAB SMC (pure, metals): 4H trend -> 1H break of structure -> FVG / order-block retest, ATR stops, strict risk.
export type Bar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};
export type Side = "long" | "short";
export type HtfSignal = {
  side: Side;
  type: "fvg" | "ob";
  entry: number;
  stop: number;
  target: number;
  slPts: number;
  atr: number;
  lot: number;
  riskUsd: number;
  why: string[];
};

export const HTF = {
  riskPct: 0.015, // risk per trade (SMC reference)
  riskBaseBalance: 1000, // owner: size all strategies as if balance were at least 1000$
  bosLookback: 24, // BOS must be within the last 24 1H bars
  maxPerDay: 3, // max trades per UTC day (confluence engine)
  dailyLossPct: 0.03,
  weeklyLossPct: 0.06,
  minRR: 2,
  slAtrMin: 1,
  slAtrMax: 1.5,
  atrDead: 0.5,
  atrWild: 2.5, // ATR vs its 100-bar median
  firmBody: 0.55,
  entryWindowSec: 10 * 60, // act only in the first 10 min after an hourly close
  maxOpen: 2,
  valuePerLotPt: 100, // gold: 1 lot moves 100$ per 1.00
};

const body = (b: Bar) => {
  const r = b.high - b.low;
  return r > 0 ? Math.abs(b.close - b.open) / r : 0;
};
const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
};

export function atrSeries(b: Bar[], n = 14): number[] {
  const tr = b.map((x, i) =>
    i
      ? Math.max(
          x.high - x.low,
          Math.abs(x.high - b[i - 1]!.close),
          Math.abs(x.low - b[i - 1]!.close),
        )
      : x.high - x.low,
  );
  const out: number[] = [];
  let a = 0;
  tr.forEach((t, i) => {
    a = i < n ? (a * i + t) / (i + 1) : (a * (n - 1) + t) / n;
    out.push(a);
  });
  return out;
}

/** Volume profile: POC and 70% value area from tick volume spread across each bar's range. */
export function volumeProfile(b: Bar[], bins = 30) {
  const lo = Math.min(...b.map((x) => x.low)),
    hi = Math.max(...b.map((x) => x.high)),
    step = (hi - lo) / bins || 1;
  const v = new Array(bins).fill(0) as number[];
  for (const x of b) {
    const a = Math.max(0, Math.floor((x.low - lo) / step)),
      z = Math.min(bins - 1, Math.floor((x.high - lo) / step));
    for (let i = a; i <= z; i++) v[i]! += (x.volume || 1) / (z - a + 1);
  }
  let p = v.indexOf(Math.max(...v)),
    l = p,
    h = p,
    acc = v[p]!;
  const tot = v.reduce((s, x) => s + x, 0);
  while (acc < tot * 0.7 && (l > 0 || h < bins - 1)) {
    const dn = l > 0 ? v[l - 1]! : -1,
      up = h < bins - 1 ? v[h + 1]! : -1;
    if (up >= dn) acc += v[++h]!;
    else acc += v[--l]!;
  }
  return { poc: lo + (p + 0.5) * step, val: lo + l * step, vah: lo + (h + 1) * step };
}

/** Fractal-2 swing points. */
export function swings(b: Bar[]) {
  const hi: number[] = [],
    lo: number[] = [];
  for (let i = 2; i < b.length - 2; i++) {
    const x = b[i]!,
      n = [b[i - 2]!, b[i - 1]!, b[i + 1]!, b[i + 2]!];
    if (n.every((y) => x.high >= y.high)) hi.push(x.high);
    if (n.every((y) => x.low <= y.low)) lo.push(x.low);
  }
  return { hi, lo };
}

/** 4H trend: higher highs + higher lows and close above the value area (mirror for down); else no trade. */
export function trend4h(h4: Bar[]): Side | null {
  if (h4.length < 30) return null;
  const { hi, lo } = swings(h4.slice(-60)),
    vp = volumeProfile(h4.slice(-60)),
    c = h4.at(-1)!.close;
  if (hi.length < 2 || lo.length < 2) return null;
  const [h1, h2] = hi.slice(-2) as [number, number],
    [l1, l2] = lo.slice(-2) as [number, number];
  if (h2 > h1 && l2 > l1 && c > vp.vah) return "long";
  if (h2 < h1 && l2 < l1 && c < vp.val) return "short";
  return null;
}

/** Unfilled 1H fair value gaps in the trade direction. */
export function fvgZones(h1: Bar[], side: Side) {
  const z: { top: number; bottom: number }[] = [];
  for (let i = 2; i < h1.length; i++) {
    const a = h1[i - 2]!,
      c = h1[i]!;
    const g =
      side === "long"
        ? a.high < c.low
          ? { bottom: a.high, top: c.low }
          : null
        : a.low > c.high
          ? { bottom: c.high, top: a.low }
          : null;
    if (!g) continue;
    const later = h1.slice(i + 1, -1); // the signal bar itself may tag it
    const filled = later.some((x) => (side === "long" ? x.low < g.bottom : x.high > g.top));
    if (!filled) z.push(g);
  }
  return z;
}

export function goldLot(balance: number, slPts: number) {
  if (!Number.isFinite(balance) || !Number.isFinite(slPts) || balance <= 0 || slPts <= 0) return 0;
  const raw = (balance * HTF.riskPct) / (slPts * HTF.valuePerLotPt);
  const lot = Math.floor(raw * 100) / 100;
  return Math.max(lot, 0.01); // owner: balance never blocks; minimum lot when budget is small
}

/** Account brakes from realised results (USD, negative = loss). */
export function riskBrake(a: {
  balance: number;
  todayPnl: number;
  weekPnl: number;
  lastTwoLossAt: number | null;
  nowSec: number;
}): string | null {
  if (a.todayPnl <= -a.balance * HTF.dailyLossPct) return "daily_loss";
  if (a.weekPnl <= -a.balance * HTF.weeklyLossPct) return "weekly_loss";
  if (
    a.lastTwoLossAt != null &&
    Math.floor(a.nowSec / 14400) === Math.floor(a.lastTwoLossAt / 14400)
  )
    return "two_losses_wait_4h";
  return null;
}

/** Swing points with their bar index (fractal 2). */
export function swingPts(b: Bar[]) {
  const hi: { i: number; p: number }[] = [],
    lo: { i: number; p: number }[] = [];
  for (let i = 2; i < b.length - 2; i++) {
    const x = b[i]!,
      n = [b[i - 2]!, b[i - 1]!, b[i + 1]!, b[i + 2]!];
    if (n.every((y) => x.high >= y.high)) hi.push({ i, p: x.high });
    if (n.every((y) => x.low <= y.low)) lo.push({ i, p: x.low });
  }
  return { hi, lo };
}

/** Latest 1H break of structure in the trend direction: a close beyond the last confirmed swing. */
export function findBos(
  h1: Bar[],
  side: Side,
  lookback = HTF.bosLookback,
): { i: number; level: number; swingI: number } | null {
  const { hi, lo } = swingPts(h1),
    pts = side === "long" ? hi : lo,
    d = side === "long" ? 1 : -1;
  for (let i = h1.length - 2; i >= Math.max(3, h1.length - 1 - lookback); i--) {
    const sw = pts.filter((s) => s.i + 2 < i).at(-1);
    if (!sw) continue;
    const prevBeyond = h1.slice(sw.i + 1, i).some((x) => (x.close - sw.p) * d > 0);
    if (!prevBeyond && (h1[i]!.close - sw.p) * d > 0) return { i, level: sw.p, swingI: sw.i };
  }
  return null;
}

/** Retest zones created by the break impulse: its FVGs and the order block (last opposite candle before the impulse). */
export function bosZones(h1: Bar[], side: Side, bos: { i: number; swingI: number }) {
  const d = side === "long" ? 1 : -1,
    seg = h1.slice(bos.swingI, bos.i + 1);
  let start = 0; // impulse origin: extreme before the break
  seg.forEach((x, j) => {
    if (side === "long" ? x.low < seg[start]!.low : x.high > seg[start]!.high) start = j;
  });
  const s0 = bos.swingI + start,
    zones: { kind: "fvg" | "ob"; top: number; bottom: number }[] = [];
  for (let j = s0; j >= Math.max(0, s0 - 5); j--) {
    const x = h1[j]!;
    if ((x.close - x.open) * d < 0) {
      zones.push({ kind: "ob", top: x.high, bottom: x.low });
      break;
    }
  }
  for (let j = s0 + 2; j <= bos.i + 1 && j < h1.length; j++) {
    const a = h1[j - 2]!,
      c = h1[j]!;
    if (side === "long" && a.high < c.low) zones.push({ kind: "fvg", bottom: a.high, top: c.low });
    if (side === "short" && a.low > c.high) zones.push({ kind: "fvg", bottom: c.high, top: a.low });
  }
  // Drop zones already broken through (closed beyond the far edge) before the signal bar.
  return zones.filter(
    (z) =>
      !h1
        .slice(bos.i + 1, -1)
        .some((x) => (side === "long" ? x.close < z.bottom : x.close > z.top)),
  );
}

/** Decide on the last CLOSED 1H bar: 4H trend -> 1H BOS -> retest of FVG/OB with a firm rejection close. */
export function decide1h(a: {
  h4: Bar[];
  h1: Bar[];
  balance: number;
  spread: number | null;
  tradesToday?: number;
}): { signal: HtfSignal | null; reason: string } {
  const { h1 } = a;
  if ((a.tradesToday ?? 0) >= HTF.maxPerDay) return { signal: null, reason: "صفقة اليوم تمّت" };
  if (h1.length < 120) return { signal: null, reason: "شموع الساعة ما بتكفي" };
  const side = trend4h(a.h4);
  if (!side) return { signal: null, reason: "اتجاه 4H مو واضح" };
  const atrs = atrSeries(h1),
    atr = atrs.at(-1)!,
    ratio = atr / (median(atrs.slice(-100)) || atr);
  if (ratio < HTF.atrDead) return { signal: null, reason: "السوق ميت (ATR)" };
  if (ratio > HTF.atrWild) return { signal: null, reason: "السوق منفجر (ATR)" };
  const bos = findBos(h1, side);
  if (!bos) return { signal: null, reason: "ما في كسر هيكل على الساعة" };
  const k = h1.at(-1)!,
    d = side === "long" ? 1 : -1;
  if (body(k) < HTF.firmBody || (k.close - k.open) * d <= 0)
    return { signal: null, reason: "ما في شمعة رفض قوية" };
  const zone = bosZones(h1, side, bos).find((z) =>
    side === "long" ? k.low <= z.top && k.close > z.top : k.high >= z.bottom && k.close < z.bottom,
  );
  if (!zone) return { signal: null, reason: "السعر ما رجع يختبر FVG / Order Block" };
  const structStop =
    (side === "long" ? Math.min(k.low, zone.bottom) : Math.max(k.high, zone.top)) - d * 0.1 * atr;
  const dist = Math.abs(k.close - structStop);
  if (dist > HTF.slAtrMax * atr) return { signal: null, reason: "الستوب الهيكلي أعرض من 1.5×ATR" };
  const slPts = Math.max(dist, HTF.slAtrMin * atr);
  const opp = swings(h1.slice(-60))[side === "long" ? "hi" : "lo"].filter(
    (x) => (x - k.close) * d > 0,
  );
  const liq = opp.length ? (side === "long" ? Math.min(...opp) : Math.max(...opp)) : null;
  const tgtDist = Math.max(HTF.minRR * slPts, liq != null ? Math.abs(liq - k.close) : 0);
  const lot = goldLot(a.balance, slPts);
  if (!lot) return { signal: null, reason: "الرصيد ما بيتحمل أقل لوت" };
  const riskUsd = slPts * lot * HTF.valuePerLotPt;
  const prev = h1.slice(-11, -1),
    swept =
      side === "long"
        ? k.low < Math.min(...prev.map((x) => x.low))
        : k.high > Math.max(...prev.map((x) => x.high));
  const r2 = (x: number) => +x.toFixed(2);
  const why = [
    `📐 اتجاه 4H ${side === "long" ? "صاعد — شراء بس" : "هابط — بيع بس"}`,
    `💥 كسر هيكل عند ${r2(bos.level)}`,
    zone.kind === "fvg"
      ? `🕳️ إعادة اختبار FVG ${r2(zone.bottom)}–${r2(zone.top)}`
      : `🧱 إعادة اختبار Order Block ${r2(zone.bottom)}–${r2(zone.top)}`,
    ...(swept ? ["🪤 مع سحب سيولة"] : []),
    `📏 ATR ${r2(atr)}`,
  ];
  return {
    reason: "ok",
    signal: {
      side,
      type: zone.kind,
      entry: k.close,
      stop: r2(k.close - d * slPts),
      target: r2(k.close + d * tgtDist),
      slPts: r2(slPts),
      atr: r2(atr),
      lot,
      riskUsd: r2(riskUsd),
      why,
    },
  };
}

/** Move stop to entry once profit reaches +1R (tighten only). */
export function htfBreakEven(a: {
  side: Side;
  entry: number;
  slPts: number;
  price: number;
  curSl: number;
  digits?: number;
}): number | null {
  const d = a.side === "long" ? 1 : -1;
  if ((a.price - a.entry) * d < a.slPts) return null;
  if (a.curSl && (a.curSl - a.entry) * d >= 0) return null;
  return +a.entry.toFixed(a.digits ?? 2);
}

/** Close half the remaining gold position at +1R, rounded down to the broker's 0.01 lot step. */
export function htfPartialLot(a: {
  side: Side;
  entry: number;
  slPts: number;
  price: number;
  volume: number;
}): number | null {
  const d = a.side === "long" ? 1 : -1;
  if ((a.price - a.entry) * d < a.slPts) return null;
  const units = Math.floor((a.volume + 1e-9) / 0.01),
    closeUnits = Math.floor(units / 2);
  if (closeUnits < 1 || units - closeUnits < 1) return null;
  return +(closeUnits * 0.01).toFixed(2);
}

/** Trail behind the last 1H swing once profit reaches 1.5R (no early break-even); tighten only. */
export function htfTrail(a: {
  side: Side;
  entry: number;
  slPts: number;
  price: number;
  curSl: number;
  h1: Bar[];
  digits?: number;
}): number | null {
  const d = a.side === "long" ? 1 : -1;
  if ((a.price - a.entry) * d < 1.5 * a.slPts) return null;
  const last = a.h1.slice(-3),
    lvl =
      a.side === "long"
        ? Math.min(...last.map((x) => x.low))
        : Math.max(...last.map((x) => x.high));
  const n = +lvl.toFixed(a.digits ?? 2);
  if ((n - a.entry) * d <= 0) return null;
  if (a.curSl && (n - a.curSl) * d <= 0) return null;
  return n;
}

/** Watch-mode result: first bar that touches stop or target (stop wins a tie). */
export function shadowOutcome(
  s: { side: Side; stop: number; target: number },
  after: Bar[],
): "win" | "loss" | null {
  for (const b of after) {
    const hitStop = s.side === "long" ? b.low <= s.stop : b.high >= s.stop;
    const hitTgt = s.side === "long" ? b.high >= s.target : b.low <= s.target;
    if (hitStop) return "loss";
    if (hitTgt) return "win";
  }
  return null;
}

/** Broker P&L → outcome. A trade closed within ±2$ is treated as a secured close:
 *  "closed" — never a loss and never counted as a daily entry. */
export const SECURED_USD = 2;
export function outcomeOfPnl(pnl: number): "win" | "loss" | "closed" {
  if (Math.abs(pnl) <= SECURED_USD) return "closed";
  return pnl > 0 ? "win" : "loss";
}
