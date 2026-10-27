import { describe, it, expect } from "vitest";
import { manageDecision, chaseBlock, type MgrBar } from "@/lib/mt5-manager";

const rising = (n: number): MgrBar[] => Array.from({ length: n }, (_, i) => ({ open: 4000 + i * 0.2, high: 4000 + i * 0.2 + 0.3, low: 4000 + i * 0.2 - 0.1, close: 4000 + i * 0.2 + 0.2 }));
const pos = (profit: number) => ({ ticket: 1, type: "BUY" as const, volume: 0.02, price_open: 4000, sl: 3997.5, tp: 4004, profit });

describe("profit turn + anti-chase", () => {
  it("banks +2 pts when a firm red bar breaks prev low and EMA9", () => {
    const b = rising(30);
    const p = b.at(-1)!;
    b.push({ open: p.close, high: p.close + 0.05, low: p.close - 1.5, close: p.close - 1.4 });
    expect(manageDecision(pos(4), b, false, 120).reason).toBe("profit_turn");
  });
  it("keeps the trade on a small red breather", () => {
    const b = rising(30);
    const p = b.at(-1)!;
    b.push({ open: p.close, high: p.close + 0.1, low: p.close - 0.15, close: p.close - 0.1 });
    expect(manageDecision(pos(4), b, false, 120).reason).not.toBe("profit_turn");
  });
  it("blocks buying 1.5 pts above EMA9 but allows 1.0", () => {
    expect(chaseBlock("long", 4011.5, 4010)).not.toBeNull();
    expect(chaseBlock("long", 4011, 4010)).toBeNull();
    expect(chaseBlock("short", 4008.5, 4010)).not.toBeNull();
  });
});
