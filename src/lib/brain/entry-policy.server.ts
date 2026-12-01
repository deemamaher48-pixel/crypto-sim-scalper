import { entryDataBlock } from "@/lib/mt5-entry-safety";
import type { BotSymbol } from "@/lib/symbol-config";
import type { Side } from "./htf";
import { unprotectedSameSide, type CoordinatedPosition } from "./entry-policy";

/** Exposure is re-read while a uniquely inserted database lease is held through publication.
 * Release after publication: secured trades do not suffer an arbitrary timed cooldown. */
export async function withCoordinatedEntry(db: any, symbol: BotSymbol, side: Side, started: string, publish: () => Promise<void>): Promise<boolean> {
  const bucket = `entry:coord:${started}:${symbol}:${side}`;
  const token = new Date().toISOString();
  const { error: pruneError } = await db.from("mt5_rate_limits").delete().eq("bucket", bucket)
    .lt("window_start", new Date(Date.now() - 300_000).toISOString());
  if (pruneError) throw pruneError;
  const { error: leaseError } = await db.from("mt5_rate_limits").insert({ bucket, hits: 1, window_start: token });
  if (leaseError?.code === "23505") return false;
  if (leaseError) throw leaseError;
  try {
    if (!await exposureAllowsEntry(db, symbol, side, started)) return false;
    await publish();
    return true;
  } finally {
    const { error: releaseError } = await db.from("mt5_rate_limits").delete().eq("bucket", bucket).eq("window_start", token);
    if (releaseError) throw releaseError;
  }
}

async function exposureAllowsEntry(db: any, symbol: BotSymbol, side: Side, started: string): Promise<boolean> {
  const { data: st, error: stError } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
  if (stError || entryDataBlock(st, Date.now())) return false;
  const { data: signals, error } = await db.from("brain_signals")
    .select("command_id,broker_ticket").eq("symbol", symbol).eq("side", side)
    .eq("execution_mode", "live").gte("created_at", started).is("outcome", null).limit(100);
  if (error) throw error;
  const ids = (signals ?? []).map((s: any) => s.command_id).filter(Boolean);
  const positions: CoordinatedPosition[] = [];
  if (ids.length) {
    const { data: commands, error: cmdError } = await db.from("mt5_commands")
      .select("status,result,ticket").in("id", ids).limit(100);
    if (cmdError) throw cmdError;
    if (commands?.length !== ids.length) return false;
    const raw = Array.isArray(st?.payload?.positions) ? st.payload.positions : [];
    for (const cmd of commands ?? []) {
      if (["pending", "leased", "unknown"].includes(cmd.status)) return false;
      if (cmd.status !== "executed") continue;
      const ticket = Number(cmd.result?.ticket ?? cmd.ticket);
      const pos = raw.find((p: any) => Number(p.ticket) === ticket);
      if (!ticket) return false;
      if (!pos) {
        // A missing position isn't a confirmed close until the broker ledger reads back.
        const { data: closed, error: closeError } = await db.from("mt5_trade_pnl")
          .select("ticket").eq("session_started_at", started).eq("ticket", ticket).limit(1);
        if (closeError) throw closeError;
        if (!closed?.length) return false;
        continue;
      }
      positions.push({ symbol: pos.symbol, side, entry: Number(pos.price_open), sl: Number(pos.sl) });
    }
  }
  if (unprotectedSameSide(positions, symbol, side)) return false;
  return true;
}