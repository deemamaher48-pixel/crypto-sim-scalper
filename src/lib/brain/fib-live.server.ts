// Per-minute Fibonacci management for open scalp/momentum tickets: TP grows with the wave (SET_TP),
// SL tightens after +1R (BREAKEVEN with sl, EA SafeSL is tighten-only). Silent; at most one of each per ticket per minute.
import { atrSeries, type Bar, type Side } from "./htf";
import { fibAdjust } from "./fib";

export async function fibManage(
  db: any,
  a: { tag: "scalp" | "mom"; sym: string; pos: any; side: Side; entry: number; slPts: number; price: number; bars: Bar[]; digits: number },
) {
  const atr = atrSeries(a.bars).at(-1) ?? 0;
  const adj = fibAdjust({
    side: a.side,
    entry: a.entry,
    price: a.price,
    slPts: a.slPts,
    curSl: Number(a.pos.sl) || 0,
    curTp: Number(a.pos.tp) || 0,
    bars: a.bars,
    atr,
    digits: a.digits,
  });
  const now = Date.now();
  const send = async (action: "SET_TP" | "BREAKEVEN", field: "tp" | "sl", value: number) => {
    const { data: recent } = await db
      .from("mt5_commands")
      .select("id")
      .eq("ticket", a.pos.ticket)
      .eq("action", action)
      .in("status", ["pending", "leased"])
      .limit(1);
    if (recent?.length) return;
    const { error } = await db.from("mt5_commands").insert({
      action,
      symbol: a.sym,
      ticket: a.pos.ticket,
      [field]: value,
      status: "pending",
      comment: `brain ${a.tag} fib ${a.pos.ticket}`,
      expires_at: new Date(now + 30_000).toISOString(),
    });
    if (error) throw error;
  };
  if (adj.tp != null) await send("SET_TP", "tp", adj.tp);
  // Only a stop at/after entry: a looser one would be skipped by the EA yet still delay the BE command.
  if (adj.sl != null && (adj.sl - a.entry) * (a.side === "long" ? 1 : -1) >= 0) await send("BREAKEVEN", "sl", adj.sl);
}
