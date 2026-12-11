import { describe, it, expect } from "vitest";
import { missedPnl } from "./telegram-missed";
describe("missed profit display", () => {
  it("sums by day, week, month and total", () => {
    const rows = [{ day: "2026-12-11", profit: 30, label: "a" }, { day: "2026-12-01", profit: 10, label: "b" }, { day: "2026-11-30", profit: 5, label: "c" }];
    expect(missedPnl(Date.parse("2026-12-11T12:00:00Z"), rows)).toEqual({ today: 30, week: 30, month: 40, total: 45 });
  });
});
