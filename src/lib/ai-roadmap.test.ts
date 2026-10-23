import { describe, expect, it } from "vitest";
import { decodeRoadmap, encodeRoadmap, roadmapGate } from "./ai-roadmap";

const now = Date.parse("2026-10-23T18:00:00Z");
const fresh = { bias: "short" as const, confidence: 80, at: now - 10 * 60_000 };

describe("roadmapGate", () => {
  it("blocks a buy against a fresh confident sell roadmap", () => {
    expect(roadmapGate(fresh, "long", now)).not.toBeNull();
  });
  it("allows trades with the roadmap", () => {
    expect(roadmapGate(fresh, "short", now)).toBeNull();
  });
  it("does not block when confidence is below 70", () => {
    expect(roadmapGate({ ...fresh, confidence: 60 }, "long", now)).toBeNull();
  });
  it("ignores a roadmap older than 45 minutes", () => {
    expect(roadmapGate({ ...fresh, at: now - 50 * 60_000 }, "long", now)).toBeNull();
  });
  it("never blocks without a roadmap", () => {
    expect(roadmapGate(null, "long", now)).toBeNull();
  });
  it("round-trips encoding", () => {
    const r = decodeRoadmap(encodeRoadmap({ bias: "long", confidence: 77 }), new Date(now).toISOString());
    expect(r).toEqual({ bias: "long", confidence: 77, at: now });
  });
});
