// Per-minute Fibonacci management for open scalp/momentum tickets: TP grows with the wave (SET_TP),
// SL follows structure from +0.5R (never before entry after +1R) (BREAKEVEN with sl, EA SafeSL is tighten-only). Silent; at most one of each per ticket per minute.
import { atrSeries, type Bar, type Side } from "./htf";
import { fibAdjust } from "./fib";
import { MOMENTUM } from "./momentum";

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
    ...(a.tag === "mom" ? { maxTpRR: MOMENTUM.maxRR } : {}),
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
  // Structure stop (tighten only; before entry allowed between +0.5R and +1R). EA SafeSL rejects looser stops.
  if (adj.sl != null) await send("BREAKEVEN", "sl", adj.sl);
}
