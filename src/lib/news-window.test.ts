import { describe, expect, it } from "vitest";
import { scheduledPhase } from "./news-window";

const at = (h: number, m: number, s = 0) => Date.UTC(2026, 9, 27, h, m, s); // Tuesday

describe("news shock window", () => {
  it("blocks the first 3 minutes after a scheduled release", () => {
    expect(scheduledPhase(at(12, 32, 59))?.phase).toBe("shock");
  });
  it("frees entries from minute 3", () => {
    expect(scheduledPhase(at(12, 33))?.phase).not.toBe("shock");
  });
});
