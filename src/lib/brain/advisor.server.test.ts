import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), stream: vi.fn(), row: null as unknown }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: m.rpc, from: m.from } }));
vi.mock("@lovable.dev/ai-gateway", () => ({ streamResponse: m.stream, GatewayError: class extends Error {} }));
import { advisePositions } from "./advisor.server";
beforeEach(() => {
  vi.clearAllMocks();
  m.rpc.mockResolvedValue({ data: true });
  m.from.mockImplementation((table: string) => {
    expect(table).toBe("mt5_status");
    return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: m.row }) }) }) };
  });
});
describe("advisor safety", () => {
  it("rate-limits before reading context or calling AI", async () => {
    m.rpc.mockResolvedValue({ data: false });
    await advisePositions();
    expect(m.from).not.toHaveBeenCalled(); expect(m.stream).not.toHaveBeenCalled();
  });
  it("refuses stale broker data without inference", async () => {
    m.row = { updated_at: new Date(Date.now() - 120000).toISOString(), payload: { connected: true } };
    await advisePositions(); expect(m.stream).not.toHaveBeenCalled();
  });
  it("refuses missing candles without guessing", async () => {
    m.row = { updated_at: new Date().toISOString(), payload: { connected: true, positions: [], balance: 1000, equity: 1000, candles: {}, candles_at: Date.now() } };
    await advisePositions(); expect(m.stream).not.toHaveBeenCalled();
  });
  it("streams a complete advisory from read-only fresh context", async () => {
    const now = Date.now();
    const bars = Array.from({ length: 40 }, (_, i) => [Math.floor(now / 1000) - (41-i)*14400, 100+i, 102+i, 99+i, 101+i, 1]);
    m.row = { updated_at: new Date(now).toISOString(), payload: { connected: true, positions: [], balance: 1000, equity: 1000, candles_at: now, candles: { XAUUSD: { h4: bars, h1: bars, m15: bars, candles_at: now } } } };
    m.stream.mockResolvedValue((async function* () { yield { type: "response.output_text.delta", delta: "تحليل استشاري" }; yield { type: "response.completed" }; })());
    expect(await advisePositions()).toContain("تحليل استشاري");
    expect(m.stream).toHaveBeenCalledTimes(1);
    expect(m.from).toHaveBeenCalledTimes(1);
  });
});
