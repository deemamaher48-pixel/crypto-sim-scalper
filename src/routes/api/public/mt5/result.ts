import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { REJECTION_AR } from "@/lib/p8-monitor";
import { BRAND, LINE, html } from "@/lib/brand";
import { bridgeDb, rateLimit, verifyBridge, withRequestLog } from "@/lib/mt5-bridge.server";

const Body = z
  .object({
    command_id: z.string().uuid(),
    success: z.boolean(),
    ticket: z.number().int().nonnegative().optional(),
    price: z.number().optional(),
    error: z.string().max(500).optional(),
  })
  .strict();

// Simple v3 protocol: record the final result once. Repeats return ok (idempotent).
export const Route = createFileRoute("/api/public/mt5/result")({
  server: {
    handlers: {
      POST: ({ request }) =>
        withRequestLog("result", request, async () => {
          const limited = await rateLimit(request, "result", 120, 60);
          if (limited) return limited;
          const denied = await verifyBridge(request);
          if (denied) return denied;
          const parsed = Body.safeParse(await request.json().catch(() => null));
          if (!parsed.success) return Response.json({ error: "invalid body" }, { status: 400 });
          const r = parsed.data;
          const db = await bridgeDb();
          const now = new Date().toISOString();
          const { data, error } = await db
            .from("mt5_commands")
            .update({
              status: r.success ? "executed" : "failed",
              result: r,
              reported_at: now,
              updated_at: now,
            })
            .eq("id", r.command_id)
            .in("status", r.success ? ["pending", "leased", "cancelled", "unknown"] : ["pending", "leased"])
            .select("id,action,ticket,comment,lot,symbol,sl,tp");
          if (error) {
            console.error("result save", error);
            return Response.json({ error: "save_failed" }, { status: 500 });
          }
          // Restore only rejected entry signals, never overwrite realized outcomes.
          if (r.success && r.ticket && r.ticket > 0) {
            const { data: command } = await db.from("mt5_commands").select("action,status,result,ticket")
              .eq("id", r.command_id).maybeSingle();
            if (command?.status === "executed" && Number(command.result?.ticket ?? command.ticket) === r.ticket &&
                (command.action === "BUY" || command.action === "SELL")) {
              const { error: relinkError } = await db.from("brain_signals")
                .update({ outcome: null, resolved_at: null, broker_ticket: r.ticket })
                .eq("command_id", r.command_id).eq("outcome", "rejected");
              if (relinkError) return Response.json({ error: "signal_relink_failed" }, { status: 500 });
            }
          }
          if (data?.length) {
            const c: any = data[0];
            if (r.success && (c.action === "BUY" || c.action === "SELL")) {
              const side = c.action === "BUY" ? "🟢 شراء" : "🔴 بيع";
              const cm = String(c.comment ?? "");
              const kind = cm.startsWith("brain")
                ? "🧠 تلقائي"
                : cm.startsWith("auto")
                  ? "🤖 تلقائي"
                  : "✋ يدوي";
              const name: Record<string, string> = { XAUUSD: "🥇 ذهب", XAGUSD: "🥈 فضة" };
              const { data: sg } = await db
                .from("brain_signals")
                .select("strategy,entry,stop,target,why")
                .eq("command_id", c.id)
                .maybeSingle();
              const strat: Record<string, string> = { swing: "🏄 سوينغ H1", scalp: "⚡ سكالب M5", momentum: "🚀 انفجار M15", news: "📰 أخبار M1" };
              const rr = sg && Math.abs(sg.entry - sg.stop) > 0 ? (Math.abs(sg.target - sg.entry) / Math.abs(sg.entry - sg.stop)).toFixed(1) : null;
              const why = sg?.why ? String(sg.why).split(" | ").filter(Boolean).map((w) => `• ${html(w)}`).join("\n") : "";
              const omsg = [
                `${BRAND} ┃ ✅ تم فتح صفقة`,
                LINE,
                `<b>${html(name[c.symbol] ?? c.symbol ?? "🥇 ذهب")}</b> · ${side} · <code>${html(c.lot ?? "-")}</code> لوت`,
                ...(sg ? [`🧭 ${html(strat[sg.strategy] ?? sg.strategy)}`] : []),
                `🎯 التنفيذ <code>${html(r.price ?? "-")}</code>`,
                ...(c.sl ? [`🛑 الستوب <code>${html(c.sl)}</code>`] : []),
                ...(c.tp ? [`🏁 الهدف <code>${html(c.tp)}</code>${rr ? ` (<code>${rr}R</code>)` : ""}`] : []),
                ...(why ? [`<blockquote><b>سبب الدخول</b>\n${why}</blockquote>`] : []),
                `🎫 <code>${r.ticket || "-"}</code> · ${kind}`,
              ].join("\n");
              try {
                const { notifyOwners } = await import("@/lib/mt5-telegram.server");
                await notifyOwners(omsg, "HTML");
                // Never run paid inference on the execution acknowledgement path.
                if (cm.startsWith("brain")) {
                  const { data: snapshot } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
                  const age = snapshot ? Date.now() - Date.parse(snapshot.updated_at) : Infinity;
                  if (snapshot?.payload?.connected && age >= 0 && age <= 60_000) {
                    const { advisorPositions, hasConflict } = await import("@/lib/brain/advisor");
                    if (hasConflict(advisorPositions(snapshot.payload.positions), c.symbol, c.action))
                      await notifyOwners(`${BRAND} ┃ 💡 تنبيه تعارض\n${LINE}\n<blockquote>انفتحت صفقة بوت عكس صفقة قائمة على نفس المعدن. هذا ليس حكماً بخطأ الصفقة.</blockquote>افتح 📂 الصفقات ثم 💡 المستشار للتحليل؛ لم يتغيّر أي أمر تداول.`, "HTML");
                  }
                }
              } catch (e) {
                console.error("notify", e);
              }
            }
            // Success is NOT announced here: the relay's ack can lie. verifyProtective() confirms from the live broker snapshot.
            // Any failed command alerts the owners (user rule: never fail silently).
            if (!r.success) {
              if (c.action === "BREAKEVEN" && r.error === "position_not_found") {
                return Response.json({ ok: true });
              }
              const name: Record<string, string> = {
                BUY: "فتح شراء",
                SELL: "فتح بيع",
                CLOSE: "الإغلاق",
                CLOSE_PARTIAL: "الإغلاق الجزئي",
                BREAKEVEN: "حماية الستوب",
              };
              const rejectionReason = String(r.error ?? "").split(" ")[0] ?? "";
              // Existing failure alert remains the single Telegram notice; this sink is isolated.
              if (["BUY", "SELL"].includes(c.action) && String(c.comment ?? "").startsWith("brain") &&
                  ["slippage_guard_exceeded", "spread_wide", "momentum_other_metal_open", "opposite_swing_unsecured", "opposite_position_open"].includes(rejectionReason)) {
                try {
                  const { data: signal } = await db.from("brain_signals").select("symbol,strategy,side,entry,sl_pts,bar_time").eq("command_id", c.id).maybeSingle();
                  if (signal) {
                    const { recordRejection } = await import("@/lib/p8-monitor.server");
                    await recordRejection(db, { symbol: signal.symbol, strategy: signal.strategy, side: signal.side,
                      entry: Number(signal.entry), slPts: Number(signal.sl_pts), barTime: Number(signal.bar_time ?? 0) },
                      rejectionReason, { source: "ea", message: r.error ?? "", result: r }, c.id, false);
                  }
                } catch (e) { console.error("P8 EA rejection observation failed", e); }
              }
              const why =
                r.error === "ea_not_running"
                  ? "الميتاتريدر فاصل أو الإكسبيرت واقف على الـ VPS — لازم إعادة تشغيل"
                  : (REJECTION_AR[rejectionReason] ?? r.error ?? "غير معروف");
              const msg = [
                `${BRAND} ┃ 🚨 أمر لم يُنفّذ`,
                LINE,
                `⚠️ <b>${html(name[c.action] ?? c.action)}</b> · ${html(c.symbol)}${c.lot ? ` · <code>${html(c.lot)}</code> لوت` : ""}`,
                `🎫 <code>${html(c.ticket || "-")}</code>`,
                `<blockquote><b>السبب:</b> ${html(why)}</blockquote>`,
              ].join("\n");
              try {
                const { notifyOwners } = await import("@/lib/mt5-telegram.server");
                await notifyOwners(msg, "HTML");
              } catch (e) {
                console.error("notify", e);
              }
            }
            return Response.json({ ok: true });
          }
          const { data: row } = await db
            .from("mt5_commands")
            .select("status")
            .eq("id", r.command_id)
            .maybeSingle();
          if (!row) return Response.json({ ok: false, error: "not_found" }, { status: 404 });
          return Response.json({ ok: true, already_final: true, status: row.status });
        }),
    },
  },
});
