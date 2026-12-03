import { describe, expect, it } from "vitest";
import { overextendedBlock, postTargetBlock, stopCapBlock } from "./entry-policy";
import type { Bar } from "./htf";

const bar = (i: number, o: number, c: number, r = 1): Bar =>
  ({ time: i * 900, open: o, close: c, high: Math.max(o, c) + r / 2, low: Math.min(o, c) - r / 2 }) as Bar;
const flat = Array.from({ length: 30 }, (_, i) => bar(i, 100, 100.2));

describe("smart entry guards", () => {
  it("allows gold up to 15 and leaves silver to broker-based monetary sizing", () => {
    expect(stopCapBlock("XAUUSD", 15.8)).not.toBeNull();
    expect(stopCapBlock("XAUUSD", 6)).toBeNull();
    expect(stopCapBlock("XAUUSD", 14)).toBeNull();
    expect(stopCapBlock("XAGUSD", 0.45)).toBeNull();
  });
  it("blocks buying a climax far above EMA20 but allows a normal trend", () => {
    const climb = [...flat, ...Array.from({ length: 6 }, (_, i) => bar(30 + i, 100 + i * 3, 103 + i * 3))];
    expect(overextendedBlock(climb, "long")).not.toBeNull();
    expect(overextendedBlock(climb, "short")).toBeNull();
    expect(overextendedBlock(flat, "long")).toBeNull();
  });
  it("after a win, waits for a real pullback before re-entering the same side", () => {
    const after = [...flat, bar(30, 100, 101), bar(31, 101, 102)];
    expect(postTargetBlock(after, "long", 30 * 900, 32 * 900)).not.toBeNull();
    const pulled = [...after, bar(32, 102, 99.5)];
    expect(postTargetBlock(pulled, "long", 30 * 900, 33 * 900)).toBeNull();
    expect(postTargetBlock(after, "long", null, 32 * 900)).toBeNull();
  });
});
