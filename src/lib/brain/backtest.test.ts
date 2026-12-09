import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { Bar } from "./htf";
import { decideConfluence } from "./confluence";
import { decideMomentum } from "./momentum";
import { decideScalp } from "./scalp";
import { decideNews, type NewsEvent } from "./news";

type StrategyName = "SWING" | "MOMENTUM" | "SCALP" | "NEWS";

type OpenTrade = {
  strategy: StrategyName;
  side: "long" | "short";
  entry: number;
  sl: number;
  tp: number;
  slPts: number;
  lot: number;
  beMoved: boolean;
  openTime: number;
};

type ClosedTrade = {
  strategy: StrategyName;
  pnlUsd: number;
  outcome: "WIN" | "LOSS" | "BE";
};

const GOLD_INSTRUMENT = {
  tick_size: 0.01,
  tick_value_loss: 1,
  volume_min: 0.01,
  volume_step: 0.01,
  spread: 0.25,
  digits: 2,
};

function resample(m1: Bar[], stepSec: number): Bar[] {
  const out: Bar[] = [];
  for (const b of m1) {
    const bucket = Math.floor(b.time / stepSec) * stepSec;
    const last = out.at(-1);
    if (last && last.time === bucket) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
    } else {
      out.push({ time: bucket, open: b.open, high: b.high, low: b.low, close: b.close });
    }
  }
  return out;
}

function loadMt5Csv(filePath: string): Bar[] | null {
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split(/\r?\n/);
  const bars: Bar[] = [];
  for (const line of lines) {
    const parts = line.trim().split(/[\t,;]+/);
    if (parts.length < 6 || parts[0]?.includes("DATE")) continue;
    const dt = Date.parse(`${parts[0]!.replace(/\./g, "-")}T${parts[1]}Z`);
    const open = Number(parts[2]), high = Number(parts[3]), low = Number(parts[4]), close = Number(parts[5]);
    if (Number.isFinite(dt) && Number.isFinite(close) && high >= low) {
      bars.push({ time: Math.floor(dt / 1000), open, high, low, close });
    }
  }
  return bars.length > 500 ? bars : null;
}

function generateSyntheticM1(days = 20): Bar[] {
  const bars: Bar[] = [];
  let t = Math.floor(Date.UTC(2026, 10, 2, 0, 0, 0) / 1000);
  let price = 2650.0;
  let seed = 42;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);

  for (let d = 0; d < days; d++) {
    const wd = new Date(t * 1000).getUTCDay();
    if (wd === 0 || wd === 6) {
      t += 86400;
      continue;
    }
    const dayBias = d % 3 === 0 ? 0.015 : d % 3 === 1 ? -0.012 : 0.0;
    for (let m = 0; m < 1440; m++) {
      const hr = Math.floor(m / 60);
      const isActive = hr >= 7 && hr <= 17;
      const isNewsMin = hr === 13 && m % 60 >= 30 && m % 60 <= 35;
      const vol = isNewsMin ? 3.2 : isActive ? 0.85 : 0.35;
      const move = (rand() - 0.495 + dayBias) * vol;
      const open = price;
      const close = +(open + move).toFixed(2);
      const wickUp = +(rand() * vol * 0.8).toFixed(2);
      const wickDn = +(rand() * vol * 0.8).toFixed(2);
      const high = +(Math.max(open, close) + wickUp).toFixed(2);
      const low = +(Math.min(open, close) - wickDn).toFixed(2);
      bars.push({ time: t, open, high, low, close });
      price = close;
      t += 60;
    }
  }
  return bars;
}

function runBacktest(m1: Bar[], initialBalance = 500) {
  const m5All = resample(m1, 300);
  const m15All = resample(m1, 900);
  const h1All = resample(m1, 3600);
  const h4All = resample(m1, 14400);

  const newsEvents: NewsEvent[] = [];
  const seenDays = new Set<number>();
  for (const b of m1) {
    const day = Math.floor(b.time / 86400);
    if (!seenDays.has(day) && day % 2 === 0) {
      seenDays.add(day);
      newsEvents.push({ at: day * 86400 + 13 * 3600 + 30 * 60, title: "USD High Impact" });
    }
  }

  let balance = initialBalance;
  let peak = initialBalance;
  let maxDdUsd = 0;
  const openTrades: OpenTrade[] = [];
  const closedTrades: ClosedTrade[] = [];
  const dailyStats = new Map<string, { trades: number; losses: number }>();
  const tradedNews = new Set<number>();

  const getDaily = (key: string) => {
    if (!dailyStats.has(key)) dailyStats.set(key, { trades: 0, losses: 0 });
    return dailyStats.get(key)!;
  };

  for (let i = 300; i < m1.length; i++) {
    const bar = m1[i]!;
    const nowSec = bar.time + 60;
    const dayKey = String(Math.floor(nowSec / 86400));

    for (let idx = openTrades.length - 1; idx >= 0; idx--) {
      const tr = openTrades[idx]!;
      const d = tr.side === "long" ? 1 : -1;
      const hitSl = tr.side === "long" ? bar.low <= tr.sl : bar.high >= tr.sl;
      const hitTp = tr.side === "long" ? bar.high >= tr.tp : bar.low <= tr.tp;
      const hitBe = !tr.beMoved && (tr.side === "long" ? bar.high >= tr.entry + tr.slPts : bar.low <= tr.entry - tr.slPts);

      let exitPrice: number | null = null;
      if (hitSl) {
        exitPrice = tr.sl;
      } else if (hitTp) {
        exitPrice = tr.tp;
      } else if (hitBe) {
        tr.beMoved = true;
        tr.sl = +(tr.entry + d * 0.2).toFixed(2);
      }

      if (exitPrice !== null) {
        const grossPts = (exitPrice - tr.entry) * d;
        const netPts = grossPts - GOLD_INSTRUMENT.spread;
        const pnlUsd = +(netPts * tr.lot * 100).toFixed(2);
        balance = +(balance + pnlUsd).toFixed(2);
        peak = Math.max(peak, balance);
        maxDdUsd = Math.max(maxDdUsd, +(peak - balance).toFixed(2));

        const outcome = Math.abs(pnlUsd) <= 1.5 ? "BE" : pnlUsd > 0 ? "WIN" : "LOSS";
        closedTrades.push({ strategy: tr.strategy, pnlUsd, outcome });
        if (outcome === "LOSS") {
          getDaily(`${dayKey}:${tr.strategy}`).losses += 1;
        }
        openTrades.splice(idx, 1);
      }
    }

    const hasOpen = (s: StrategyName) => openTrades.some((t) => t.strategy === s);
    const closedM1 = m1.slice(Math.max(0, i - 120), i + 1);
    const closedM5 = m5All.filter((b) => b.time + 300 <= nowSec).slice(-150);
    const closedM15 = m15All.filter((b) => b.time + 900 <= nowSec).slice(-200);
    const closedH1 = h1All.filter((b) => b.time + 3600 <= nowSec).slice(-300);
    const closedH4 = h4All.filter((b) => b.time + 14400 <= nowSec).slice(-200);

    if (closedH1.length < 120 || closedH4.length < 30) continue;

    // 1. فحص السوينغ
    if (nowSec % 3600 === 0 && !hasOpen("SWING")) {
      const res = decideConfluence({
        m15: closedM15,
        h1: closedH1,
        h4: closedH4,
        nowSec,
        balance,
        tradesToday: 0,
        stopped: [],
        symbol: "XAUUSD",
        instrument: GOLD_INSTRUMENT,
      });
      if (res?.signal) {
        openTrades.push({
          strategy: "SWING",
          side: res.signal.side,
          entry: res.signal.entry,
          sl: res.signal.stop,
          tp: res.signal.target,
          slPts: res.signal.slPts,
          lot: Math.min(res.signal.lot, 0.02),
          beMoved: false,
          openTime: nowSec,
        });
      }
    }

    // 2. فحص المومنتم
    if (nowSec % 900 === 0 && !hasOpen("MOMENTUM")) {
      const st = getDaily(`${dayKey}:MOMENTUM`);
      const res = decideMomentum({
        m15: closedM15,
        h1: closedH1,
        h4: closedH4,
        nowSec,
        balance,
        tradesToday: st.trades,
        lossesToday: st.losses,
        symbol: "XAUUSD",
        instrument: GOLD_INSTRUMENT,
      } as Parameters<typeof decideMomentum>[0]);
      if (res?.signal) {
        st.trades += 1;
        openTrades.push({
          strategy: "MOMENTUM",
          side: res.signal.side,
          entry: res.signal.entry,
          sl: res.signal.stop,
          tp: res.signal.target,
          slPts: res.signal.slPts,
          lot: res.signal.lot,
          beMoved: false,
          openTime: nowSec,
        });
      }
    }

    // 3. فحص السكالب
    if (nowSec % 300 === 0 && !hasOpen("SCALP")) {
      const st = getDaily(`${dayKey}:SCALP`);
      const res = decideScalp({
        m5: closedM5,
        m15: closedM15,
        h1: closedH1,
        h4: closedH4,
        nowSec,
        balance,
        tradesToday: st.trades,
        lossesToday: st.losses,
        symbol: "XAUUSD",
        instrument: GOLD_INSTRUMENT,
      });
      if (res.signal) {
        st.trades += 1;
        openTrades.push({
          strategy: "SCALP",
          side: res.signal.side,
          entry: res.signal.entry,
          sl: res.signal.stop,
          tp: res.signal.target,
          slPts: res.signal.slPts,
          lot: res.signal.lot,
          beMoved: false,
          openTime: nowSec,
        });
      }
    }

    // 4. فحص الأخبار
    const activeEv = newsEvents.find((e) => nowSec >= e.at + 180 && nowSec <= e.at + 600);
    if (activeEv && !tradedNews.has(activeEv.at) && !hasOpen("NEWS")) {
      const res = decideNews({
        m1: closedM1,
        event: activeEv,
        nowSec,
        balance,
        traded: false,
        symbol: "XAUUSD",
        spread: GOLD_INSTRUMENT.spread,
        instrument: GOLD_INSTRUMENT,
      });
      if (res.signal) {
        tradedNews.add(activeEv.at);
        openTrades.push({
          strategy: "NEWS",
          side: res.signal.side,
          entry: res.signal.entry,
          sl: res.signal.stop,
          tp: res.signal.target,
          slPts: res.signal.slPts,
          lot: res.signal.lot,
          beMoved: false,
          openTime: nowSec,
        });
      }
    }
  }

  return { balance, maxDdUsd, closedTrades };
}

describe("MT5 X DIAB Multi-Strategy Backtest", () => {
  it("evaluates Swing, Momentum, Scalp, and News on broker candles", () => {
    const csvPath = path.resolve(process.cwd(), "data/XAUUSD_M1.csv");
    const realBars = loadMt5Csv(csvPath);
    const m1 = realBars ?? generateSyntheticM1(30);

    const { balance, maxDdUsd, closedTrades } = runBacktest(m1, 500);
    const strategies: StrategyName[] = ["SWING", "MOMENTUM", "SCALP", "NEWS"];

    console.log(`\n=== BACKTEST REPORT (${realBars ? "REAL INZO CSV" : "SYNTHETIC 30D"}) ===`);
    for (const s of strategies) {
      const list = closedTrades.filter((t) => t.strategy === s);
      const wins = list.filter((t) => t.outcome === "WIN").length;
      const losses = list.filter((t) => t.outcome === "LOSS").length;
      const be = list.filter((t) => t.outcome === "BE").length;
      const net = list.reduce((sum, t) => sum + t.pnlUsd, 0);
      const winRate = list.length ? ((wins / list.length) * 100).toFixed(1) : "0.0";
      console.log(
        `${s.padEnd(9)} | صفقات: ${String(list.length).padStart(2)} | ربح: ${wins} | تعادل: ${be} | خسارة: ${losses} | نسبة النجاح: ${winRate}% | الصافي: ${net >= 0 ? "+" : ""}${net.toFixed(2)}$`
      );
    }
    console.log(`------------------------------------------------------------`);
    console.log(`الرصيد النهائي: ${balance.toFixed(2)}$ (البداية 500$) | أقصى تراجع (Max DD): -${maxDdUsd.toFixed(2)}$ (${((maxDdUsd / 500) * 100).toFixed(1)}%)\n`);

    expect(balance).toBeGreaterThan(0);
  });
});
