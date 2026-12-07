import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

// AI health check: protected by the cron secret; never reveals keys or the base URL.
export const Route = createFileRoute("/api/public/ai/health")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const authFailure = await authenticateCronRequest(request);
        if (authFailure) return authFailure;
        const { aiEnabled, aiChat, aiModel } = await import("@/lib/ai.server");
        if (!aiEnabled()) return Response.json({ enabled: false, ok: false, model: null, latency_ms: null });
        const t = Date.now();
        const reply = await aiChat([{ role: "user", content: "Reply with: ok" }], { maxTokens: 5, timeoutMs: 15_000, retries: 0 });
        return Response.json({ enabled: true, ok: reply !== null, model: aiModel(), latency_ms: Date.now() - t });
      },
    },
  },
});
