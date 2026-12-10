import { describe, expect, it } from "vitest";
import { breakoutThreshold, crossMetal, crossMetalStillFresh } from "./cross-metal";
import { decideMomentum, MOMENTUM } from "./momentum";
import { decideScalp } from "./scalp";
import { decideConfluence } from "./confluence";
import type { Bar } from "./htf";

const NOW = 20000 * 86400 + 14 * 3600;
function bars(n = 32, step = 300): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const p = 100 + Math.sin(i * 1.7) * 0.1;
    return { time: NOW - (n - i) * step, open: p - 0.05, high: p + 1, low: p - 1, close: p + 0.05 };
  });
}
function setup(kind: "smt" | "leader", step = 300, n = 32) {
  const own = bars(n, step),
    peer = bars(n, step);
  const last = own.at(-1),
    peerLast = peer.at(-1);
  if (!last || !peerLast) throw new Error("missing fixtures");
  own[n - 1] = { ...last, open: 100, high: 103.4, low: kind === "smt" ? 97 : 99.8, close: 103.2 };
  if (kind === "leader") {
    const spike = peer[n - 3];
    if (!spike) throw new Error("missing spike");
    peer[n - 3] = { ...spike, open: 100, low: 99.8, high: 106, close: 105.7 };
    peer[n - 2] = {
      ...peerLast,
      time: NOW - 2 * step,
      open: 105.6,
      low: 105,
      high: 106,
      close: 105.8,
    };
    peer[n - 1] = { ...peerLast, open: 105.8, low: 105, high: 106.2, close: 106 };
  }
  return { own, peer, side: "long" as const, nowSec: NOW, intervalSec: step };
}

describe("optional cross-metal evidence", () => {
  it("recognizes SMT but caps the contribution at one point", () => {
    const e = crossMetal(setup("smt"));
    expect(e.smt).toBe(true);
    expect(e.bonus).toBe(1);
  });
  it("recognizes confirmed leadership without creating an order", () => {
    const e = crossMetal(setup("leader"));
    expect(e.leader).toBe(true);
    expect(e.bonus).toBe(1);
  });
  it("works symmetrically for bearish setups", () => {
    const a = setup("smt");
    const flip = (b: Bar): Bar => ({
      ...b,
      open: 200 - b.open,
      high: 200 - b.low,
      low: 200 - b.high,
      close: 200 - b.close,
    });
    expect(
      crossMetal({ ...a, own: a.own.map(flip), peer: a.peer.map(flip), side: "short" }).smt,
    ).toBe(true);
  });
  it("missing, stale, unclosed and misaligned peer candles give no bonus", () => {
    const a = setup("smt");
    expect(crossMetal({ ...a, peer: [] }).bonus).toBe(0);
    expect(crossMetal({ ...a, nowSec: NOW + 181 }).bonus).toBe(0);
    expect(crossMetal({ ...a, nowSec: NOW - 1 }).bonus).toBe(0);
    expect(crossMetal({ ...a, peer: a.peer.map((b) => ({ ...b, time: b.time + 60 })) }).bonus).toBe(
      0,
    );
  });
  it("future peer data cannot change the current decision", () => {
    const a = setup("smt");
    const future: Bar = { time: NOW, open: 1, high: 500, low: 1, close: 500 };
    expect(crossMetal({ ...a, peer: [...a.peer, future] })).toEqual(crossMetal(a));
  });
  it("negative correlation supplies no evidence and never a negative score", () => {
    const a = setup("smt");
    const peer = a.peer.map((b) => ({
      ...b,
      open: 200 - b.open,
      high: 200 - b.low,
      low: 200 - b.high,
      close: 200 - b.close,
    }));
    expect(crossMetal({ ...a, peer }).bonus).toBe(0);
  });
  it("only confirmed leadership lowers silver, never above the base threshold", () => {
    const leader = crossMetal(setup("leader")),
      smt = crossMetal(setup("smt"));
    expect(breakoutThreshold("XAGUSD", leader, 2)).toBe(1.7);
    expect(breakoutThreshold("XAGUSD", smt, 2)).toBe(2);
    expect(breakoutThreshold("XAUUSD", leader, 2)).toBe(2);
    expect(breakoutThreshold("XAGUSD", leader, 1.5)).toBe(1.5);
    expect(breakoutThreshold("XAGUSD", leader, MOMENTUM.rangeAtr)).toBe(MOMENTUM.rangeAtr);
  });
  it("pins the deployed momentum threshold", () => {
    expect(MOMENTUM.rangeAtr).toBe(1.7);
  });
  it("rechecks both broker frame timestamps before sending an enhanced entry", () => {
    const a = setup("leader");
    const forming: Bar = { time: NOW, open: 106, high: 107, low: 105, close: 106 };
    const payload = {
      candles_at: NOW * 1000,
      candles: {
        XAGUSD: {
          candles_at: NOW * 1000,
          m5: [...a.own, forming].map((b) => [b.time, b.open, b.high, b.low, b.close]),
        },
        XAUUSD: {
          candles_at: NOW * 1000,
          m5: [...a.peer, forming].map((b) => [b.time, b.open, b.high, b.low, b.close]),
        },
      },
    };
    expect(crossMetalStillFresh(payload, "XAGUSD", "long", 300, NOW - 300, NOW * 1000, true)).toBe(
      true,
    );
    payload.candles.XAUUSD.candles_at = 0;
    expect(crossMetalStillFresh(payload, "XAGUSD", "long", 300, NOW - 300, NOW * 1000, true)).toBe(
      false,
    );
    const missingStamp = {
      ...payload,
      candles: { ...payload.candles, XAUUSD: { m5: payload.candles.XAUUSD.m5 } },
    };
    expect(
      crossMetalStillFresh(missingStamp, "XAGUSD", "long", 300, NOW - 300, NOW * 1000, true),
    ).toBe(false);
  });
});

describe("strategy integration preserves original rules", () => {
  const instrument = {
    tick_size: 0.001,
    tick_value_loss: 0.1,
    volume_min: 0.01,
    volume_step: 0.01,
    digits: 3,
  };
  const a = setup("leader", 900, 121);
  const args = {
    m15: a.own,
    h1: bars(120, 3600).map((b) => ({ ...b, open: 100, high: 101, low: 99, close: 100 })),
    h4: bars(60, 14400),
    peer: a.peer,
    nowSec: NOW,
    balance: 100000,
    tradesToday: 0,
    lossesToday: 0,
    symbol: "XAGUSD" as const,
    instrument,
  };
  it("breakout needs its own 1.7× ATR candle; a peer adds no leniency at the base", () => {
    // fixture candle is 1.8× ATR (3.6 vs 2.0): passes with or without a peer
    for (const peer of [[], a.peer]) {
      const s = decideMomentum({ ...args, peer }).signal;
      expect(s).not.toBeNull();
      if (!s) throw new Error("expected silver breakout");
      expect(s.lot).toBe(0.02);
      expect(s.riskUsd).toBeLessThanOrEqual(args.balance * 0.04);
      expect(s.target - s.entry).toBeGreaterThanOrEqual(2 * s.slPts - 0.001);
    }
    // 1.5× ATR candle (range 3.0) stays below 1.7 even with a confirmed leader
    const last = a.own.at(-1);
    if (!last) throw new Error("missing candle");
    const weak = [...a.own.slice(0, -1), { ...last, high: 102.8, close: 102.7 }];
    expect(decideMomentum({ ...args, m15: weak }).signal).toBeNull();
    expect(decideMomentum({ ...args, m15: weak, peer: [] }).signal).toBeNull();
  });
  it("peer strength cannot override quotas, losses, sessions or the real risk budget", () => {
    expect(decideMomentum({ ...args, tradesToday: 2 }).signal).toBeNull();
    expect(decideMomentum({ ...args, lossesToday: 1 }).signal).toBeNull();
    expect(decideMomentum({ ...args, nowSec: NOW + 4 * 3600 }).signal).toBeNull();
  });
  it("an absent peer leaves all three original engines unchanged", () => {
    const scalp = {
      m5: bars(120),
      m15: bars(120, 900),
      h1: bars(120, 3600),
      h4: bars(60, 14400),
      nowSec: NOW,
      balance: 1000,
      tradesToday: 0,
      lossesToday: 0,
      symbol: "XAUUSD" as const,
    };
    const swing = { ...scalp, stopped: [] };
    const { peer: unused, ...momentum } = args;
    void unused;
    expect(decideScalp({ ...scalp, peer: [] })).toEqual(decideScalp(scalp));
    expect(decideConfluence({ ...swing, peer: [] })).toEqual(decideConfluence(swing));
    expect(decideMomentum({ ...momentum, peer: [] })).toEqual(decideMomentum(momentum));
  });
  it("scalp confirmation completes a local 4/5 setup without replacing its structure or loss stop", () => {
    const a = setup("leader", 300, 121);
    const prev = a.own.at(-2);
    const last = a.own.at(-1);
    if (!prev || !last) throw new Error("missing candle");
    a.own[a.own.length - 2] = { ...prev, low: 98.5 };
    a.own[a.own.length - 1] = { ...last, open: 100, high: 101, low: 99, close: 100.4 };
    const h1 = Array.from({ length: 160 }, (_, i) => {
      const p = 70 + i * 0.4 + Math.sin(i / 2) * 3;
      return {
        time: NOW - (160 - i) * 3600,
        open: p - 0.3,
        high: p + 1,
        low: p - 1,
        close: p + 0.3,
      };
    });
    const args = {
      m5: a.own,
      m15: bars(121, 900),
      h1,
      h4: [],
      nowSec: NOW,
      balance: 100000,
      tradesToday: 0,
      lossesToday: 0,
      symbol: "XAUUSD" as const,
    };
    expect(decideScalp(args).score).toBe(4);
    const result = decideScalp({ ...args, peer: a.peer });
    expect(result.score).toBe(5);
    expect(result.signal?.side).toBe("long");
    expect(decideScalp({ ...args, peer: a.peer, lossesToday: 1 }).signal).toBeNull();
    expect(decideScalp({ ...args, peer: a.peer, tradesToday: 2 }).signal).toBeNull();
    expect(
      decideConfluence({
        h1: bars(121, 3600),
        h4: [],
        m15: bars(121, 900),
        peer: a.peer,
        nowSec: NOW,
        balance: 100000,
        tradesToday: 0,
        stopped: [],
      }).signal,
    ).toBeNull();
  });
});
