import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { bridgeDb, rateLimit, verifyBridge, withRequestLog } from "@/lib/mt5-bridge.server";
import { vpsResultMessage } from "@/lib/vps-tasks";

const Body = z
  .object({
    task_id: z.string().uuid(),
    success: z.boolean(),
    output: z.string().max(3500).default(""),
  })
  .strict();

export const Route = createFileRoute("/api/public/mt5/vps-result")({
  server: {
    handlers: {
      POST: ({ request }) =>
        withRequestLog("vps-result", request, async () => {
          const limited = await rateLimit(request, "vps-result", 60, 60);
          if (limited) return limited;
          const denied = await verifyBridge(request);
          if (denied) return denied;
          const parsed = Body.safeParse(await request.json().catch(() => null));
          if (!parsed.success) return Response.json({ error: "invalid body" }, { status: 400 });
          const r = parsed.data;
          const db = await bridgeDb();
          const { data, error } = await db
            .from("vps_tasks")
            .update({
              status: r.success ? "done" : "failed",
              result: r.output,
              reported_at: new Date().toISOString(),
            })
            .eq("id", r.task_id)
            .eq("status", "leased")
            .select("task");
          if (error) return Response.json({ error: "save_failed" }, { status: 500 });
          if (data?.length) {
            try {
              const { notifyOwners } = await import("@/lib/mt5-telegram.server");
              await notifyOwners(
                vpsResultMessage((data[0] as any).task, r.success, r.output),
                "HTML",
              );
            } catch (e) {
              console.error("notify", e);
            }
          }
          return Response.json({ ok: true });
        }),
    },
  },
});
