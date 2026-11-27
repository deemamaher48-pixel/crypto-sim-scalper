import { describe, expect, it } from "vitest";
import { session, decideConfluence, CONF } from "./confluence";
import { HTF } from "./htf";
describe("SMC+ICT confluence rules", () => {
  it("London 07-11 and New York 12-17 UTC", () => {
    expect(session(8 * 3600)).toBe("london");
    expect(session(13 * 3600)).toBe("ny");
    expect(session(3 * 3600)).toBeNull();
  });
  it("up to 3 trades per day", () => {
    expect(HTF.maxPerDay).toBe(3);
    expect(
      decideConfluence({
        h4: [],
        h1: [],
        m15: [],
        nowSec: 0,
        balance: 1000,
        tradesToday: 3,
        stopped: [],
      }).signal,
    ).toBeNull();
  });
  it("needs score 5 and 2R", () => {
    expect(CONF.minScore).toBe(5);
    expect(HTF.minRR).toBe(2);
  });
});
