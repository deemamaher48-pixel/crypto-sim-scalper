import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ status: "cancelled", outcome: "rejected" as string | null, ticket: 0, denied: false, notifications: 0 }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (options: unknown) => options }));
vi.mock("@/lib/mt5-telegram.server", () => ({ notifyOwners: async () => { state.notifications++; } }));
vi.mock("@/lib/mt5-bridge.server", () => ({
  withRequestLog: (_: unknown, __: unknown, fn: () => unknown) => fn(),
  rateLimit: async () => null,
  verifyBridge: async () => state.denied ? new Response(null, { status: 401 }) : null,
  bridgeDb: async () => ({ from: (table: string) => {
    let patch: Record<string, unknown> | null = null;
    let statuses: string[] = [];
    const filters: Record<string, unknown> = {};
    const result = () => {
      if (table === "brain_signals") {
        if (patch && filters["outcome"] === state.outcome) { state.outcome = null; state.ticket = Number(patch["broker_ticket"]); }
        return { data: null, error: null };
      }
      if (patch && statuses.includes(state.status)) {
        state.status = String(patch["status"]);
        return { data: [{ id: "00000000-0000-4000-8000-000000000001", action: "BUY", symbol: "XAUUSD", comment: "brain", lot: 0.01 }], error: null };
      }
      return { data: patch ? [] : { action: "BUY", status: state.status, result: { ticket: 12596040 } }, error: null };
    };
    const q = {
      update: (v: Record<string, unknown>) => { patch = v; return q; },
      eq: (k: string, v: unknown) => { filters[k] = v; return q; },
      in: (_: string, v: string[]) => { statuses = v; return q; },
      select: () => q,
      maybeSingle: async () => result(),
      then: (resolve: (v: ReturnType<typeof result>) => unknown) => Promise.resolve(result()).then(resolve),
    };
    return q;
  } }),
}));
import { Route } from "./result";
const handler = (Route as unknown as { server: { handlers: { POST: (arg: { request: Request }) => Promise<Response> } } }).server.handlers.POST;
const send = (success = true) => handler({ request: new Request("https://test.local/api/public/mt5/result", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ command_id: "00000000-0000-4000-8000-000000000001", success, ticket: 12596040, price: 3663.72 }),
}) });
beforeEach(() => Object.assign(state, { status: "cancelled", outcome: "rejected", ticket: 0, denied: false, notifications: 0 }));
describe("late bridge execution", () => {
  it.each(["pending", "leased", "cancelled", "unknown"])("records broker success from %s and restores rejected signal", async status => {
    state.status = status;
    expect((await send()).status).toBe(200);
    expect(state.status).toBe("executed");
    expect(state.outcome).toBeNull();
    expect(state.ticket).toBe(12596040);
  });
  it("does not revive cancelled commands on failed replies", async () => {
    await send(false); expect(state.status).toBe("cancelled"); expect(state.outcome).toBe("rejected");
  });
  it("does not overwrite a realized outcome or announce repeated execution", async () => {
    state.outcome = "win";
    await send(); await send();
    expect(state.outcome).toBe("win"); expect(state.notifications).toBe(1);
  });
  it("rejects unverified callers before changing any records", async () => {
    state.denied = true;
    expect((await send()).status).toBe(401); expect(state.status).toBe("cancelled");
  });
});
