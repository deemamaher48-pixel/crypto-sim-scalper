import { describe, expect, it } from "vitest";
import { buildReportTrades } from "./daily-report";

describe("confirmed trading report", () => {
  const cmds = [{ action: "BUY", comment: "brain fvg bal:550.21", ticket: 12 }];
  it("never treats a deposit or missing broker result as trade profit", () => {
    expect(buildReportTrades(cmds, [], 1000).trades).toEqual([]);
    expect(buildReportTrades(cmds, null, 1000).trades).toEqual([]);
  });
  it("uses the ticket's actual 1.24 dollar result regardless of balance changes", () => {
    expect(
      buildReportTrades(cmds, [{ ticket: 12, profit: 1.24 }], 1000).trades.map((x) => x.pnl),
    ).toEqual([1.24]);
  });
  it("excludes broker tickets that have no matching new-session command", () => {
    expect(buildReportTrades(cmds, [{ ticket: 11, profit: -70.35 }], 550.21).trades).toEqual([]);
  });
});
