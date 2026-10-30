import { describe, it, expect } from "vitest";
import { turboSl, turboSlWide, momentumMode } from "@/lib/session-engine";
import { chaseBlock } from "@/lib/mt5-manager";

const bar = (low: number, high: number) => ({ time: 0, open: high, high, low, close: low, volume: 1 });

describe("momentum override", () => {
  it("wide 5-bar stop falls back behind bar [1], capped at 4.5, flagged for 0.01", () => {
    const b = [bar(4000, 4010), bar(3999, 4009), bar(3998, 4003), bar(3996, 3998.5), bar(3994, 3996)];
    expect(turboSlWide(b, "short", 3995)).toBe(true);
    expect(turboSl(b, "short", 3995)).toBe(3.9); // 3998.5 - 3995 + 0.4
    const far = [bar(4000, 4020), bar(3990, 4015), bar(3994, 3996)];
    expect(turboSl(far, "short", 3995)).toBe(4.5);
  });
  it("momentum mode starts at ADX 30", () => {
    expect(momentumMode(29.9)).toBe(false);
    expect(momentumMode(30)).toBe(true);
  });
  it("anti-chase allows 2.2 × ATR from EMA8 when ADX ≥ 30", () => {
    expect(chaseBlock("short", 3996, 4000, 2, 31)).toBeNull(); // 4 ≤ 4.4
    expect(chaseBlock("short", 3995.5, 4000, 2, 31)).not.toBeNull(); // 4.5 > 4.4
    expect(chaseBlock("short", 3996, 4000, 2, 25)).not.toBeNull(); // normal 2.4 limit
  });
});
