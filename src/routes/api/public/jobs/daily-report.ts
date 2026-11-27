import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import { buildReportTrades, dailyReport, type BrokerDeal } from "@/lib/daily-report";

// Nightly Telegram summary (scheduled 21:00 UTC = midnight Damascus).
export const Route = createFileRoute("/api/public/jobs/daily-report")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authFailure = await authenticateCronRequest(request);
        if (authFailure) return authFailure;
        const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
        const { tradingState } = await import("@/lib/trading-session.server");
        const session = await tradingState(db);
        const day = new Date();
        day.setUTCHours(0, 0, 0, 0);
        const [{ data: all }, { data: st }] = await Promise.all([
          db
            .from("mt5_commands")
            .select("action,comment,ticket,result")
            .eq("status", "executed")
            .in("symbol", ["XAUUSD", "XAGUSD"])
            .gte("created_at", session.started ?? new Date().toISOString())
            .order("created_at", { ascending: true }),
          db.from("mt5_status").select("payload").eq("id", 1).maybeSingle(),
        ]);
        const p = (st?.payload ?? {}) as any;
        const end = typeof p.balance === "number" ? (p.balance as number) : null;
        const cmds = ((all ?? []) as any[]).map((r) => ({
          action: r.action,
          comment: r.comment,
          ticket: Number(r.result?.ticket ?? r.ticket) || 0,
        }));
        const { data: realized, error: pe } = await db
          .from("mt5_trade_pnl")
          .select("ticket,profit")
          .eq("session_started_at", session.started ?? new Date().toISOString())
          .eq("day", day.toISOString().slice(0, 10));
        if (pe) throw pe;
        const deals = (realized ?? []).map((x: any) => ({
          ticket: Number(x.ticket),
          profit: Number(x.profit),
        })) as BrokerDeal[];
        const { trades, start } = buildReportTrades(cmds, deals, end);
        const { notifyOwners, notifyFollowers } = await import("@/lib/mt5-telegram.server");
        const report = dailyReport(trades, start, end);
        await notifyOwners(report + "\n✅ نتائج MT5 المؤكدة منذ البداية الجديدة");
        // Followers get the same report as plain text, without control buttons.
        try {
          await notifyFollowers(report);
        } catch (e) {
          console.error("followers report", e);
        }
        return Response.json({ ok: true, trades: trades.length });
      },
    },
  },
});
