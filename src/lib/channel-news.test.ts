import { describe, expect, it } from "vitest";
import { channelNewsPlan } from "./channel-news";
const event = { at: 1800000000, title: "USD <CPI>" };
describe("channel news mirrors protection without changing trades", () => {
  it("warns at the actual 20-minute freeze, not earlier or after the release", () => {
    expect(channelNewsPlan([event], event.at - 1201)).toEqual([]);
    expect(channelNewsPlan([event], event.at - 1200)[0]?.key).toContain("_WARN");
    expect(channelNewsPlan([event], event.at)).toEqual([]);
  });
  it("announces completion only at ten minutes with a prior-warning key", () => {
    expect(channelNewsPlan([event], event.at + 599)).toEqual([]);
    const notice = channelNewsPlan([event], event.at + 600)[0];
    expect(notice?.key).toContain("_END");
    expect(notice?.warningKey).toContain("_WARN");
    expect(channelNewsPlan([event], event.at + 900)).toEqual([]);
  });
  it("never announces resumption while an overlapping event still freezes entries", () => {
    expect(channelNewsPlan([event, { ...event, at: event.at + 900 }], event.at + 600)
      .some((n) => n.key.endsWith("_END"))).toBe(false);
  });
  it("a missing calendar produces no fabricated all-clear", () => {
    expect(channelNewsPlan(null, event.at + 600)).toEqual([]);
  });
});