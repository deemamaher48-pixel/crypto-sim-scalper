import { describe, it, expect } from "vitest";
import { manageDecision, chaseBlock, type MgrBar } from "@/lib/mt5-manager";

const rising = (n: number): MgrBar[] => Array.from({ length: n }, (_, i) => ({ open: 4000 + i * 0.2, high: 4000 + i * 0.2 + 0.3, low: 4000 + i * 0.2 - 0.1, close: 4000 + i * 0.2 + 0.2 }));
const pos = (profit: number) => ({ ticket: 1, type: "BUY" as const, volume: 0.02, price_open: 4000, sl: 3997.5, tp: 4004, profit });

describe("profit turn + anti-chase", () => {
  it("banks $3 (+1.5 pts) when a firm red bar breaks prev low and EMA9", () => {
    const b = rising(30);
    const p = b.at(-1);
    if (!p) throw new Error("Missing fixture bar");
    b.push({ open: p.close, high: p.close + 0.05, low: p.close - 1.5, close: p.close - 1.4 });
    expect(manageDecision(pos(3), b, false, 120).action).toBe("CLOSE");
  });
  it("keeps the trade on a small red breather", () => {
    const b = rising(30);
    const p = b.at(-1);
    if (!p) throw new Error("Missing fixture bar");
    b.push({ open: p.close, high: p.close + 0.1, low: p.close - 0.15, close: p.close - 0.1 });
    expect(manageDecision(pos(4), b, false, 120).reason).not.toBe("profit_turn");
  });
  it("allows normal trend momentum (2 pts) but blocks a 3.5 pt stretch", () => {
    expect(chaseBlock("long", 4012, 4010, 1.7)).toBeNull();
    expect(chaseBlock("long", 4013.5, 4010, 1.7)).not.toBeNull();
    expect(chaseBlock("short", 4006.5, 4010, 1.7)).not.toBeNull();
  });
  it("widens the limit on volatile bars (ATR 3 → 4.5 pts)", () => {
    expect(chaseBlock("long", 4014, 4010, 3)).toBeNull();
  });
});
