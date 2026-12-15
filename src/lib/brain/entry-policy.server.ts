import { entryDataBlock } from "@/lib/mt5-entry-safety";
import type { BotSymbol } from "@/lib/symbol-config";
import type { Bar, Side } from "./htf";
import { overextendedBlock, postTargetBlock, SMART, stopCapBlock, unprotectedSameSide, unprotectedOppositeSwing, type CoordinatedPosition } from "./entry-policy";
import { newsEntryBlock } from "./news-protocol.server";

/** Exposure is re-read while a uniquely inserted database lease is held through publication.
 * Release after publication: secured trades do not suffer an arbitrary timed cooldown. */
export async function withCoordinatedEntry(db: any, symbol: BotSymbol, side: Side, started: string, publish: () => Promise<void>, news = false, strategy?: "scalp" | "momentum", onBlocked?: (reason: string) => void, observe?: (reason: string) => Promise<void>): Promise<boolean> {
  const bucket = `entry:coord:${started}:${symbol}`;
  const token = new Date().toISOString();
  const { error: pruneError } = await db.from("mt5_rate_limits").delete().eq("bucket", bucket)
    .lt("window_start", new Date(Date.now() - 300_000).toISOString());
  if (pruneError) throw pruneError;
  const { error: leaseError } = await db.from("mt5_rate_limits").insert({ bucket, hits: 1, window_start: token });
  if (leaseError?.code === "23505") return false;
  if (leaseError) throw leaseError;
  try {
    if (!await exposureAllowsEntry(db, symbol, side, started, !news && strategy != null, onBlocked, observe)) return false;
    const block = await newsEntryBlock(news);
    if (block) { await safeObserve(observe, "news_freeze"); throw new Error(block); }
    await publish();
    return true;
  } finally {
    const { error: releaseError } = await db.from("mt5_rate_limits").delete().eq("bucket", bucket).eq("window_start", token);
    if (releaseError) throw releaseError;
  }
}

async function exposureAllowsEntry(db: any, symbol: BotSymbol, side: Side, started: string, guardSwing: boolean, onBlocked?: (reason: string) => void, observe?: (reason: string) => Promise<void>): Promise<boolean> {
  const { data: st, error: stError } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
  if (stError || entryDataBlock(st, Date.now())) return false;
  const { data: signals, error } = await db.from("brain_signals")
    .select("command_id,broker_ticket,side,strategy").eq("symbol", symbol)
    .eq("execution_mode", "live").gte("created_at", started).is("outcome", null).limit(100);
  if (error) throw error;
  const relevant = (signals ?? []).filter((s: any) => s.side === side || (guardSwing && s.strategy === "swing"));
  const ids = relevant.map((s: any) => s.command_id).filter(Boolean);
  const positions: CoordinatedPosition[] = [];
  if (ids.length) {
    const { data: commands, error: cmdError } = await db.from("mt5_commands")
      .select("id,status,result,ticket").in("id", ids).limit(100);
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
      const signal = relevant.find((s: any) => s.command_id === cmd.id);
      positions.push({ symbol: pos.symbol, side: signal?.side ?? side, strategy: signal?.strategy,
        entry: Number(pos.price_open), sl: Number(pos.sl) });
    }
  }
  if (guardSwing && unprotectedOppositeSwing(positions, symbol, side)) {
    onBlocked?.("blocked_opposite_unsecured_swing");
    await safeObserve(observe, "opposite_swing_unsecured");
    return false;
  }
  if (unprotectedSameSide(positions, symbol, side)) {
    await safeObserve(observe, "same_side_unsecured");
    return false;
  }
  return true;
}
/** Shared smart guard for all runners: stop cap (fixed-lot systems), overextension, post-target cooldown. */
export async function smartEntryBlock(db: any, symbol: BotSymbol, side: Side, bars: Bar[], slPts: number | null, nowSec: number, skipOverextended = false, observeReason?: (reason: string) => void): Promise<string | null> {
  const news = await newsEntryBlock();
  if (news) {
    try { observeReason?.("news_freeze"); } catch (e) { console.error("P8 observation failed", e); }
    return news;
  }
  const cap = slPts == null ? null : stopCapBlock(symbol, slPts);
  if (cap) return cap;
    if (!skipOverextended) {
    const ext = overextendedBlock(bars, side);
    if (ext) return ext;
    }
  const { data, error } = await db.from("brain_signals").select("resolved_at")
    .eq("symbol", symbol).eq("side", side).eq("execution_mode", "live").eq("outcome", "win")
    .gte("resolved_at", new Date((nowSec - SMART.cooldownSec) * 1000).toISOString())
    .order("resolved_at", { ascending: false }).limit(1);
  if (error) throw error;
  const at = data?.[0]?.resolved_at ? Math.floor(Date.parse(data[0].resolved_at) / 1000) : null;
  return postTargetBlock(bars, side, at, nowSec);
}

async function safeObserve(observe: ((reason: string) => Promise<void>) | undefined, reason: string) {
  try { await observe?.(reason); } catch (e) { console.error("P8 observation failed", e); }
}
