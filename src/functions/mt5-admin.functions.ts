import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { BOT_SYMBOLS, enabledField, symbolOf } from "@/lib/symbol-config";

async function assertAdmin(context: { supabase: any; userId: string }) {
  const { data: isAdmin } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "admin",
  });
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
    const { error } = await db
      .from("mt5_control")
      .update({
        emergency_stop: data.stop,
        resume_pending: false,
        updated_by: context.userId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", 1);
    if (error) throw new Error("Update failed");
    return { emergency_stop: data.stop };
  });

type Pos = {
  ticket?: number;
  type?: string;
  volume?: number;
  price_open?: number;
  profit?: number;
  sl?: number;
  tp?: number;
  symbol?: string;
};
export const setMetalEnabled = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ symbol: z.enum(["XAUUSD", "XAGUSD"]), enabled: z.boolean() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const db = await assertAdmin(context);
    const field = enabledField(data.symbol);
    const { data: saved, error } = await db
      .from("mt5_control")
      .update({
        [field]: data.enabled,
        updated_by: context.userId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", 1)
      .select(field)
      .single();
    if (error || saved?.[field] !== data.enabled) throw new Error("ما انحفظ تغيير الرمز");
    return { symbol: data.symbol, enabled: data.enabled };
  });

/** Read-only gold overview for the dashboard (never queues commands). */
export const getMt5Overview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await assertAdmin(context);
    const { tradingState } = await import("@/lib/trading-session.server");
    const session = await tradingState(db);
    const silver = await tradingState(db, "XAGUSD");
    const start = session.started ?? new Date().toISOString();
    const [{ data: st }, { data: c }, { data: cmds }, { data: sigs }] = await Promise.all([
      db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle(),
      db
        .from("mt5_control")
        .select("emergency_stop,brain_mode,gold_enabled,silver_enabled")
        .eq("id", 1)
        .maybeSingle(),
      db
        .from("mt5_commands")
        .select("id,action,symbol,status,lot,created_at,comment")
        .in("symbol", [...BOT_SYMBOLS])
        .in("action", ["BUY", "SELL", "CLOSE", "CLOSE_PARTIAL", "BREAKEVEN"])
        .gte("created_at", start)
        .order("created_at", { ascending: false })
        .limit(15),
      db
        .from("brain_signals")
        .select("id,symbol,side,type,entry,stop,target,lot,outcome,created_at")
        .in("symbol", [...BOT_SYMBOLS])
        .in("type", ["fvg", "ob"])
        .gte("created_at", start)
        .eq("execution_mode", session.c.brain_mode)
        .order("created_at", { ascending: false })
        .limit(10),
    ]);
    const p = (st?.payload ?? {}) as {
      balance?: number;
      equity?: number;
      connected?: boolean;
      positions?: Pos[];
      spread?: number;
      candles_at?: number;
    };
    const age = st?.updated_at ? Date.now() - Date.parse(st.updated_at) : Infinity;
    return {
      silver: {
        blockers: silver.blockers,
        status: silver.statusText,
        analyzedAt: silver.analysisAt,
      },
      trading: {
        blockers: session.blockers,
        status: session.statusText,
        analyzedAt: session.analysisAt,
        startedAt: session.started as string | null,
        startingBalance: Number(session.c.starting_balance) || 0,
        todayPnl: session.risk.todayPnl,
        weekPnl: session.risk.weekPnl,
        totalPnl: session.risk.totalPnl,
      },
      connected: age < 90_000 && p.connected !== false,
      candlesOk: !!p.candles_at && Date.now() - p.candles_at < 180_000,
      balance: p.balance ?? null,
      equity: p.equity ?? null,
      spread: typeof p.spread === "number" ? p.spread : null,
      positions: (Array.isArray(p.positions) ? p.positions : [])
        .filter((x) => symbolOf(x.symbol) != null)
        .map((x) => ({
          symbol: symbolOf(x.symbol) ?? "XAUUSD",
          ticket: Number(x.ticket ?? 0),
          type: String(x.type ?? ""),
          volume: Number(x.volume ?? 0),
          price: Number(x.price_open ?? 0),
          sl: Number(x.sl ?? 0),
          tp: Number(x.tp ?? 0),
          profit: Number(x.profit ?? 0),
        })),
      control: c
        ? {
            stop: !!c.emergency_stop,
            mode: String(c.brain_mode ?? "shadow"),
            gold: c.gold_enabled !== false,
            silver: c.silver_enabled === true,
          }
        : null,
      signals: ((sigs ?? []) as any[]).map((x) => ({
        id: String(x.id),
        symbol: String(x.symbol),
        side: String(x.side),
        type: String(x.type),
        entry: Number(x.entry),
        stop: Number(x.stop),
        target: Number(x.target),
        lot: Number(x.lot),
        outcome: (x.outcome as string | null) ?? null,
        at: String(x.created_at),
      })),
      commands: ((cmds ?? []) as any[]).map((x) => ({
        id: String(x.id),
        symbol: String(x.symbol),
        action: String(x.action),
        status: String(x.status),
        lot: x.lot == null ? null : Number(x.lot),
        at: String(x.created_at),
        auto: String(x.comment ?? "").startsWith("brain"),
      })),
    };
  });
