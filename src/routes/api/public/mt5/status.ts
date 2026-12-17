import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { bridgeDb, rateLimit, verifyBridge, withRequestLog } from "@/lib/mt5-bridge.server";
import { closedTrades } from "@/lib/closed-trades";
import { notifyOwners } from "@/lib/mt5-telegram.server";

// Simple v3: relay posts the EA's account snapshot here (balance + open positions). Status only, never leases commands.
const Body = z
  .object({
    connected: z.boolean().optional(),
    balance: z.number().optional(),
    equity: z.number().optional(),
    free_margin: z.number().optional(),
    positions: z.array(z.record(z.string(), z.unknown())).max(200).optional(),
  })
  .passthrough();

export const Route = createFileRoute("/api/public/mt5/status")({
  server: {
    handlers: {
      POST: ({ request }) =>
        withRequestLog("status", request, async () => {
          const limited = await rateLimit(request, "status", 60, 60);
          if (limited) return limited;
          const denied = await verifyBridge(request);
          if (denied) return denied;
          const parsed = Body.safeParse(await request.json().catch(() => null));
          if (!parsed.success) return Response.json({ error: "invalid body" }, { status: 400 });
          const db = await bridgeDb();
          const { data: prev } = await db
            .from("mt5_status")
            .select("payload")
            .eq("id", 1)
            .maybeSingle();
          // Broker candles arrive every ~10s; keep the last set between plain status posts.
          const pp = (prev?.payload ?? {}) as { candles?: unknown; candles_at?: number };
          const next: Record<string, unknown> = { ...parsed.data };
          if (next["candles"] && typeof next["candles"] === "object")
            next["candles_at"] = Date.now();
          else if (pp.candles) {
            next["candles"] = pp.candles;
            next["candles_at"] = pp.candles_at;
          }
          await db
            .from("mt5_status")
            .upsert({ id: 1, payload: next as any, updated_at: new Date().toISOString() });
          const { recordSessionDeals } = await import("@/lib/trading-session.server");
          await recordSessionDeals(db, next);
          const { observeProfitMilestones } = await import("@/lib/p8-monitor.server");
          await observeProfitMilestones(db, next);
          // Public channel posts: reporting only, errors stay inside the observer.
          const { observeChannel } = await import("@/lib/channel-broadcast.server");
          await observeChannel(db, prev?.payload, next);
          if (parsed.data.connected !== false && Array.isArray(parsed.data.positions)) {
            // Manual trades are invisible: only tickets the bot itself opened may produce close alerts.
            const prevPayload = (prev?.payload ?? {}) as { positions?: { ticket?: unknown }[] };
            const prevTickets = (prevPayload.positions ?? [])
              .map((x) => Number(x.ticket))
              .filter((t) => t > 0);
            let botTickets = new Set<number>();
            if (prevTickets.length) {
              const { data: cmds } = await db
                .from("mt5_commands")
                .select("ticket,result")
                .eq("status", "executed")
                .in("action", ["BUY", "SELL"])
                .like("comment", "brain%")
                .or(`ticket.in.(${prevTickets.join(",")}),result->>ticket.in.(${prevTickets.join(",")})`);
              botTickets = new Set(
                (cmds ?? [])
                  .map((c: any) => Number(c.result?.ticket ?? c.ticket))
                  .filter((t: number) => t > 0 && prevTickets.includes(t)),
              );
            }
            const botPrev = {
              ...prevPayload,
              positions: (prevPayload.positions ?? []).filter((x) =>
                botTickets.has(Number(x.ticket)),
              ),
            };
            const msgs = closedTrades(botPrev as any, parsed.data as any);
            for (const m of msgs) {
              try {
                await notifyOwners(m, "HTML");
              } catch (e) {
                console.error("close notify", e);
              }
            }
          }
          return Response.json({ ok: true });
        }),
    },
  },
});
