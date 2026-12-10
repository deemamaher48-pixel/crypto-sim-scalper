/** Shared publication only; each strategy still chooses its own structural stop. */
export async function sendManagedStop(db: any, a: { ticket: number; symbol: string; sl: number | null; comment: string }) {
  if (a.sl == null) return;
  const { data: pending, error: readError } = await db.from("mt5_commands").select("id")
    .eq("ticket", a.ticket).eq("action", "BREAKEVEN").in("status", ["pending", "leased", "unknown"])
    .gt("expires_at", new Date().toISOString()).limit(1);
  if (readError) throw readError;
  if (pending?.length) return;
  const { error } = await db.from("mt5_commands").insert({ action: "BREAKEVEN", symbol: a.symbol, ticket: a.ticket, sl: a.sl,
    status: "pending", comment: a.comment, expires_at: new Date(Date.now() + 30_000).toISOString() });
  if (error) throw error;
}