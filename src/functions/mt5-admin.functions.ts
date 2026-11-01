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

// Admin-only per-symbol on/off switch (gold and NASDAQ are fully independent).
export const setSymbolEnabled = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ symbol: z.enum(["XAUUSD", "US100", "GER30"]), enabled: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const db = await assertAdmin(context);
    const col = data.symbol === "US100" ? "nas_enabled" : data.symbol === "GER30" ? "dax_enabled" : "gold_enabled";
    const { error } = await db.from("mt5_control").update({ [col]: data.enabled, updated_by: context.userId, updated_at: new Date().toISOString() }).eq("id", 1);
    if (error) throw new Error("Update failed");
    return { ok: true };
  });

type Pos = { ticket?: number; type?: string; volume?: number; price_open?: number; profit?: number; sl?: number; tp?: number; comment?: string; symbol?: string };

/** Read-only MT5 overview for the dashboard (never queues commands). */
export const getMt5Overview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await assertAdmin(context);
    const [{ data: st }, { data: c }, { data: cmds }] = await Promise.all([
      db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle(),
      db.from("mt5_control").select("emergency_stop,strategy,lot,tp_points,sl_points,max_per_day,gold_enabled,nas_enabled,nas_lot,dax_enabled,dax_lot").eq("id", 1).maybeSingle(),
      db.from("mt5_commands").select("id,action,symbol,status,lot,price:result,created_at,comment").in("action", ["BUY", "SELL", "CLOSE"]).order("created_at", { ascending: false }).limit(15),
    ]);
    const p = (st?.payload ?? {}) as { balance?: number; equity?: number; connected?: boolean; positions?: Pos[]; spread?: number; spread_nas?: number; spread_dax?: number; candles?: { nas?: unknown; dax?: unknown } };
    const age = st?.updated_at ? Date.now() - Date.parse(st.updated_at) : Infinity;
    return {
      connected: age < 90_000 && p.connected !== false,
      updatedAt: (st?.updated_at as string | undefined) ?? null,
      balance: p.balance ?? null,
      spread: typeof p.spread === "number" ? p.spread : null,
      spreadNas: typeof p.spread_nas === "number" ? p.spread_nas : null,
      nasCandles: !!p.candles?.nas,
      spreadDax: typeof p.spread_dax === "number" ? p.spread_dax : null,
      daxCandles: !!p.candles?.dax,
      equity: p.equity ?? null,
      positions: (Array.isArray(p.positions) ? p.positions : []).map((x) => ({
        ticket: Number(x.ticket ?? 0), type: String(x.type ?? ""), volume: Number(x.volume ?? 0),
        price: Number(x.price_open ?? 0), profit: Number(x.profit ?? 0), nas: /100|NAS|USTEC/i.test(String(x.symbol ?? "")), dax: /GER|DE40|DAX/i.test(String(x.symbol ?? "")),
      })),
      control: c ? { stop: !!c.emergency_stop, strategy: String(c.strategy), lot: Number(c.lot), tp: Number(c.tp_points), sl: Number(c.sl_points), gold: c.gold_enabled !== false, nasdaq: c.nas_enabled === true, nasLot: Number(c.nas_lot ?? 0.01), dax: (c as any).dax_enabled === true, daxLot: Number((c as any).dax_lot ?? 0.01) } : null,
      commands: ((cmds ?? []) as any[]).map((x): { id: string; action: string; status: string; lot: number | null; at: string; auto: boolean; nas: boolean; dax: boolean } => ({ id: String(x.id), nas: x.symbol === "US100", dax: x.symbol === "GER30", action: String(x.action), status: String(x.status), lot: x.lot == null ? null : Number(x.lot), at: String(x.created_at), auto: String(x.comment ?? "").startsWith("auto") })),
    };
  });
