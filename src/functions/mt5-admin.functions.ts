import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function assertAdmin(context: { supabase: any; userId: string }) {
  const { data: isAdmin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
  if (!isAdmin) throw new Error("Forbidden");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

// Admin-only emergency stop. When on, /poll issues only CLOSE / CLOSE_PARTIAL / BREAKEVEN.
export const setEmergencyStop = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ stop: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const db = await assertAdmin(context);
    const { error } = await db.from("mt5_control")
      .update({ emergency_stop: data.stop, updated_by: context.userId, updated_at: new Date().toISOString() }).eq("id", 1);
    if (error) throw new Error("Update failed");
    return { emergency_stop: data.stop };
  });

type Pos = { ticket?: number; type?: string; volume?: number; price_open?: number; profit?: number; sl?: number; tp?: number; comment?: string };

/** Read-only MT5 overview for the dashboard (never queues commands). */
export const getMt5Overview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await assertAdmin(context);
    const [{ data: st }, { data: c }, { data: cmds }] = await Promise.all([
      db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle(),
      db.from("mt5_control").select("emergency_stop,strategy,lot,tp_points,sl_points,max_per_day").eq("id", 1).maybeSingle(),
      db.from("mt5_commands").select("id,action,status,lot,price:result,created_at,comment").in("action", ["BUY", "SELL", "CLOSE"]).order("created_at", { ascending: false }).limit(15),
    ]);
    const p = (st?.payload ?? {}) as { balance?: number; equity?: number; connected?: boolean; positions?: Pos[] };
    const age = st?.updated_at ? Date.now() - Date.parse(st.updated_at) : Infinity;
    return {
      connected: age < 90_000 && p.connected !== false,
      updatedAt: (st?.updated_at as string | undefined) ?? null,
      balance: p.balance ?? null,
      equity: p.equity ?? null,
      positions: (Array.isArray(p.positions) ? p.positions : []).map((x) => ({
        ticket: Number(x.ticket ?? 0), type: String(x.type ?? ""), volume: Number(x.volume ?? 0),
        price: Number(x.price_open ?? 0), profit: Number(x.profit ?? 0),
      })),
      control: c ? { stop: !!c.emergency_stop, strategy: String(c.strategy), lot: Number(c.lot), tp: Number(c.tp_points), sl: Number(c.sl_points) } : null,
      commands: ((cmds ?? []) as any[]).map((x): { id: string; action: string; status: string; lot: number | null; at: string; auto: boolean } => ({ id: String(x.id), action: String(x.action), status: String(x.status), lot: x.lot == null ? null : Number(x.lot), at: String(x.created_at), auto: String(x.comment ?? "").startsWith("auto") })),
    };
  });
