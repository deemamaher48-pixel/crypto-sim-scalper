import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { bridgeDb, rateLimit, verifyBridge, withRequestLog } from "@/lib/mt5-bridge.server";

const Body = z.object({
  command_id: z.string().uuid(),
  success: z.boolean(),
  ticket: z.number().int().nonnegative().optional(),
  price: z.number().optional(),
  error: z.string().max(500).optional(),
}).strict();

// Simple v3 protocol: record the final result once. Repeats return ok (idempotent).
export const Route = createFileRoute("/api/public/mt5/result")({
  server: {
    handlers: {
      POST: ({ request }) => withRequestLog("result", request, async () => {
        const limited = await rateLimit(request, "result", 120, 60);
        if (limited) return limited;
        const denied = await verifyBridge(request);
        if (denied) return denied;
        const parsed = Body.safeParse(await request.json().catch(() => null));
        if (!parsed.success) return Response.json({ error: "invalid body" }, { status: 400 });
        const r = parsed.data;
        const db = await bridgeDb();
        const now = new Date().toISOString();
        const { data, error } = await db.from("mt5_commands")
          .update({ status: r.success ? "executed" : "failed", result: r, reported_at: now, updated_at: now })
          .eq("id", r.command_id).in("status", ["pending", "leased"]).select("id,action,ticket,comment,lot,symbol");
        if (error) { console.error("result save", error); return Response.json({ error: "save_failed" }, { status: 500 }); }
        if (data?.length) {
          const c: any = data[0];
          if (r.success && (c.action === "BUY" || c.action === "SELL")) {
            const side = c.action === "BUY" ? "🟢 شراء" : "🔴 بيع";
            const msg = `📢 دخلنا صفقة جديدة\n${side} ${c.symbol ?? "XAUUSD"}\n📦 اللوت: ${c.lot ?? "-"}${r.price ? `\n💲 سعر الدخول: ${r.price}` : ""}`;
            try { const { notifyFollowers } = await import("@/lib/mt5-telegram.server"); await notifyFollowers(msg); } catch (e) { console.error("followers", e); }
            const kind = String(c.comment ?? "").startsWith("auto") ? (String(c.comment).includes(" SW ") ? "سوينغ" : "تيربو") : "يدوي";
            const omsg = `✅ تأكيد من MT5: انفتحت الصفقة فعلياً\n${side} ${c.symbol ?? "XAUUSD"} | 📦 ${c.lot ?? "-"}\n🎫 ${r.ticket || "-"}${r.price ? `\n💲 سعر التنفيذ: ${r.price}` : ""}\n🧠 ${kind}`;
            try { const { notifyOwners } = await import("@/lib/mt5-telegram.server"); await notifyOwners(omsg); } catch (e) { console.error("notify", e); }
          }
          // Success is NOT announced here: the relay's ack can lie. verifyProtective() confirms from the live broker snapshot.
          // Any failed command alerts the owners (user rule: never fail silently).
          if (!r.success) {
            const name: Record<string, string> = { BUY: "فتح شراء", SELL: "فتح بيع", CLOSE: "الإغلاق", CLOSE_PARTIAL: "الإغلاق الجزئي", BREAKEVEN: "التأمين" };
            const why = r.error === "ea_not_running" ? "الميتاتريدر فاصل أو الإكسبيرت واقف على الـ VPS — لازم إعادة تشغيل" : (r.error ?? "غير معروف");
            const msg = `⚠️ تنبيه: ${name[c.action] ?? c.action} ما تنفذ على MT5!\n${c.lot ? `📦 اللوت: ${c.lot}\n` : ""}🎫 ${c.ticket || "-"}\nالسبب: ${why}`;
            try { const { notifyOwners } = await import("@/lib/mt5-telegram.server"); await notifyOwners(msg); } catch (e) { console.error("notify", e); }
          }
          return Response.json({ ok: true });
        }
        const { data: row } = await db.from("mt5_commands").select("status").eq("id", r.command_id).maybeSingle();
        if (!row) return Response.json({ ok: false, error: "not_found" }, { status: 404 });
        return Response.json({ ok: true, already_final: true, status: row.status });
      }),
    },
  },
});
