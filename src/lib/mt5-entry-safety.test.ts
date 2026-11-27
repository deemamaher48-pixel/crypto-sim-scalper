import { describe, expect, it } from "vitest";
import { entryDataBlock } from "@/lib/mt5-entry-safety";

const now = Date.UTC(2026, 10, 1, 22);
const snapshot = (age = 0, candleAge = 0) => ({
  updated_at: new Date(now - age).toISOString(),
  payload: { connected: true, positions: [], candles_at: now - candleAge, candles: {} },
});

describe("entry data protection", () => {
  it("blocks missing or disconnected MT5 even with fresh candles", () => {
    expect(entryDataBlock(null, now)).toBe("mt5_disconnected");
    const st = snapshot();
    st.payload.connected = false;
    expect(entryDataBlock(st, now)).toBe("mt5_disconnected");
  });
  it("blocks account snapshots older than one minute", () => {
    expect(entryDataBlock(snapshot(60_001), now)).toBe("mt5_snapshot_stale");
    expect(entryDataBlock(snapshot(60_000), now)).toBeNull();
  });
  it("blocks candles older than one minute separately from heartbeat", () => {
    expect(entryDataBlock(snapshot(0, 60_001), now)).toBe("mt5_candles_stale");
    expect(entryDataBlock(snapshot(0, 60_000), now)).toBeNull();
  });
  it("never interprets missing positions as an empty account", () => {
    expect(
      entryDataBlock(
        { ...snapshot(), payload: { connected: true, candles_at: now, candles: {} } },
        now,
      ),
    ).toBe("mt5_snapshot_stale");
  });
  it("automatically allows entries when both data sources recover", () => {
    expect(entryDataBlock(snapshot(120_000, 120_000), now)).not.toBeNull();
    expect(entryDataBlock(snapshot(), now)).toBeNull();
  });
});
