import { describe, it, expect } from "vitest";
import {
  brokerMediaEvent,
  ownsMediaTicket,
  validMediaBytes,
  MEDIA_LIMIT,
  MediaEvent,
  mediaEventKey,
} from "./mt5-media";

describe("media is broker-confirmed and isolated", () => {
  it("ignores manual trades even with a matching ticket", () => {
    expect(
      ownsMediaTicket(
        {
          status: "executed",
          action: "BUY",
          comment: "manual",
          symbol: "XAUUSD",
          result: { ticket: 123, success: true },
        },
        123,
        "XAUUSD",
      ),
    ).toBe(false);
  });
  it("accepts only the same confirmed bot ticket and metal", () => {
    const c = {
      status: "executed",
      action: "BUY",
      comment: "brain scalp",
      symbol: "XAUUSD",
      result: { ticket: 123, success: true },
    };
    expect(ownsMediaTicket(c, 123, "XAUUSD")).toBe(true);
    expect(ownsMediaTicket(c, 124, "XAUUSD")).toBe(false);
    expect(ownsMediaTicket(c, 123, "XAGUSD")).toBe(false);
  });
  it("never announces a partial or a stop as a final target", () => {
    expect(brokerMediaEvent(1, 5, true)).toBe("partial");
    expect(brokerMediaEvent(1, 4, false)).toBe("close");
    expect(brokerMediaEvent(1, 5, false)).toBe("tp");
    expect(brokerMediaEvent(2, 5, false)).toBeNull();
  });
  it("rejects arbitrary files and limits media to 15 MiB", () => {
    expect(validMediaBytes(new TextEncoder().encode("not an image file"), "chart")).toBe(false);
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    expect(validMediaBytes(png, "chart")).toBe(true);
    expect(validMediaBytes(new Uint8Array(MEDIA_LIMIT + 1), "video")).toBe(false);
  });
  it("rejects unsafe IDs and fabricated events", () => {
    expect(
      MediaEvent.safeParse({
        op: "event",
        event: "touch",
        deal: 1,
        ticket: 2,
        symbol: "XAUUSD",
        price: 10,
        volume: 0.02,
        profit: 0,
        time: 1,
      }).success,
    ).toBe(false);
  });
  it("caps automatic media to entry, one partial and one final event per bot trade", () => {
    expect(mediaEventKey("order-123", "partial")).toBe("trade:order-123:partial");
    expect(mediaEventKey("order-123", "tp")).toBe(mediaEventKey("order-123", "close"));
    expect(mediaEventKey("order-123", "entry")).not.toBe(mediaEventKey("order-124", "entry"));
  });
});
