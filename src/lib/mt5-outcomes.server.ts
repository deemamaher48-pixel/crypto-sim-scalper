import { symbolOf } from "@/lib/symbol-config";
import { strategyOf, type TicketOutcome } from "@/lib/mt5-entry-safety";

/** Broker profits only. Persist first observation once per position; never use balance changes as a closure. */
export async function readTicketOutcomes(db: any, payload: unknown, now: number): Promise<TicketOutcome[]> {
  const p = payload as { deals?: unknown; positions?: { ticket?: number }[] } | null;
  const open = new Set((p?.positions ?? []).map(x => Number(x.ticket)));
  const deals = Array.isArray(p?.deals) ? p.deals : [];
  const entries: any[] = [];
  const since = new Date(now - 7 * 86_400_000).toISOString();
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from("mt5_commands").select("id,action,symbol,comment,result,created_at")
      .in("action", ["BUY", "SELL"]).eq("status", "executed").like("comment", "auto%")
      .gte("created_at", since).order("created_at", { ascending: true }).order("id", { ascending: true }).range(offset, offset + 499);
    if (error) throw error;
    entries.push(...(data ?? []));
    if ((data ?? []).length < 500) break;
  }
  const known = new Map<string, string>();
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from("mt5_rate_limits").select("bucket,window_start").like("bucket", "outcome:%")
      .order("bucket", { ascending: true }).range(offset, offset + 499);
    if (error) throw error;
    for (const row of data ?? []) known.set(String(row.bucket), String(row.window_start));
    if ((data ?? []).length < 500) break;
  }
  for (const deal of deals) {
    const ticket = Number(deal?.ticket), pnl = Number(deal?.profit);
    if (!(ticket > 0) || !Number.isFinite(pnl) || open.has(ticket)) continue;
    const entry = entries.find(e => Number(e.result?.ticket) === ticket);
    const strategy = entry ? strategyOf(String(entry.comment ?? "")) : null;
    if (!strategy) continue;
    const side = entry.action === "BUY" ? "long" : "short";
    // Prefix contains the ticket so replaying the same snapshot cannot restart the cooldown.
    const prefix = `outcome:${ticket}:`;
    if ([...known.keys()].some(k => k.startsWith(prefix))) continue;
    const bucket = `${prefix}${strategy}:${side}:${pnl}`;
    const at = new Date(now).toISOString();
    const { error: saveError } = await db.from("mt5_rate_limits").upsert({ bucket, window_start: at, hits: 0 }, { onConflict: "bucket", ignoreDuplicates: true });
    if (saveError) throw saveError;
    known.set(bucket, at);
  }
  const symOf = new Map(entries.map(e => [Number(e.result?.ticket), symbolOf(e.symbol)] as const));
  return [...known].flatMap<TicketOutcome>(([bucket, at]) => {
    const [, tk, strategy, side, profit] = bucket.split(":");
    const ticket = Number(tk), pnl = Number(profit), observedAt = Date.parse(at);
    if (!(ticket > 0) || !Number.isFinite(pnl) || !Number.isFinite(observedAt) ||
      (strategy !== "TURBO" && strategy !== "SWING") || (side !== "long" && side !== "short")) return [];
    return [{ ticket, strategy, side, pnl, observedAt, symbol: symOf.get(ticket) ?? "XAUUSD" }];
  }).sort((a, b) => a.observedAt - b.observedAt || a.ticket - b.ticket);
}