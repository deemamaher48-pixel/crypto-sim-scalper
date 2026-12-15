import { describe, expect, it } from "vitest";
import { parsePts, ptsTag } from "./mt5-points";
describe("planned entry transport", () => {
  it("retains gold planned entry and stop/target distances while stripping broker comment tags", () => {
    expect(parsePts(`brain mom ${ptsTag(3700, { stop: 3690, target: 3720 })}`)).toEqual({
      comment: "brain mom", planned_entry: 3700, sl_pts: 10, tp_pts: 20,
    });
  });
  it("preserves silver price precision", () => {
    expect(parsePts(`brain scalp ${ptsTag(43.129, { stop: 43.329, target: 42.729 }, 3)}`).planned_entry).toBe(43.129);
  });
  it("keeps legacy and protective commands compatible", () => {
    expect(parsePts("brain scalp pts:10.00/20.00")).toEqual({ comment: "brain scalp", sl_pts: 10, tp_pts: 20, planned_entry: 0 });
    expect(parsePts("brain protect")).toEqual({ comment: "brain protect", sl_pts: 0, tp_pts: 0, planned_entry: 0 });
  });
});
