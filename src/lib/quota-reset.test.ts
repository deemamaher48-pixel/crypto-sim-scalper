import { describe, expect, it } from "vitest";
import { quotaStart } from "./trading-session";

describe("quotaStart", () => {
  const day = Date.parse("2026-11-27T00:00:00Z"), started = "2026-11-20T00:00:00Z";
  it("counts from the owner's counter reset when it is later than the day start", () => {
    expect(quotaStart({ strategy: "reset:2026-11-27T13:30:00.000Z" }, day, started)).toBe("2026-11-27T13:30:00.000Z");
  });
  it("an old reset from a previous day does not shift today's count", () => {
    expect(quotaStart({ strategy: "reset:2026-11-26T10:00:00.000Z" }, day, started)).toBe("2026-11-27T00:00:00.000Z");
  });
});
