import { createFileRoute } from "@tanstack/react-router";
import { bridgeDb, rateLimit, verifyBridge, withRequestLog } from "@/lib/mt5-bridge.server";

// Relay pulls whitelisted VPS maintenance tasks. Each pending task is leased once (at-most-once).
export const Route = createFileRoute("/api/public/mt5/vps-tasks")({
  server: {
    handlers: {
      GET: ({ request }) =>
        withRequestLog("vps-tasks", request, async () => {
          const limited = await rateLimit(request, "vps-tasks", 60, 60);
          if (limited) return limited;
          const denied = await verifyBridge(request);
          if (denied) return denied;
          const db = await bridgeDb();
          const now = new Date().toISOString();
          const { data: own, error: ownError } = await db
            .from("mt5_commands")
            .select("result")
            .in("action", ["BUY", "SELL"])
            .eq("status", "executed")
            .like("comment", "brain%")
            .gte("created_at", new Date(Date.now() - 14 * 86_400_000).toISOString());
          if (ownError) return Response.json({ error: "ownership_check_failed" }, { status: 500 });
          const botTickets = (own ?? [])
            .map((c: any) => Number(c.result?.ticket))
            .filter((t: number) => t > 0);
          await db
            .from("vps_tasks")
            .update({ status: "expired" })
            .eq("status", "pending")
            .lte("expires_at", now);
          const { data, error } = await db
            .from("vps_tasks")
            .update({ status: "leased", leased_at: now })
            .eq("status", "pending")
            .gt("expires_at", now)
            .select("id,task");
          if (error) return Response.json({ error: "read_failed" }, { status: 500 });
          return Response.json({
            tasks: (data ?? []).map((t: any) => ({
              task_id: t.id,
              task: t.task,
              bot_tickets: botTickets,
            })),
          });
        }),
    },
  },
});
