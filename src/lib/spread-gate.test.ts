import { describe, it, expect } from "vitest";
import { spreadBlocked } from "./smart-scalp";
const roll = Date.UTC(2026, 9, 29, 23, 30), day = Date.UTC(2026, 9, 29, 12, 0);
describe("live spread gate", () => {
  it("trades in rollover hours when spread is low", () => expect(spreadBlocked(0.2, roll)).toBe(false));
  it("blocks when spread is above 0.40", () => expect(spreadBlocked(0.55, day)).toBe(true));
  it("allows exactly 0.40", () => expect(spreadBlocked(0.4, day)).toBe(false));
  it("unknown spread falls back to rollover block", () => expect(spreadBlocked(null, roll)).toBe(true));
});
