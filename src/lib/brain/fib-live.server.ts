// Per-minute Fibonacci management for open scalp/momentum tickets: TP grows with the wave (SET_TP),
// SL follows structure from +1R for scalp, +0.5R for momentum (never before entry after +1R). Silent; tighten-only.
import { atrSeries, type Bar, type Side } from "./htf";
import { fibAdjust } from "./fib";
import { protectedStop } from "./profit-policy";
import { sendManagedStop } from "./stop-manager.server";
import { MOMENTUM } from "./momentum";

export async function fibManage(
  db: any,
  a: { tag: "scalp" | "mom"; sym: string; pos: any; side: Side; entry: number; slPts: number; price: number; bars: Bar[]; digits: number; trailStartR?: number },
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
    ...(a.tag === "mom" ? { maxTpRR: MOMENTUM.maxRR } : { extendTp: false, trailStartR: 1 }),
    ...(a.trailStartR != null ? { trailStartR: a.trailStartR } : {}),
  });
  const now = Date.now();
  const send = async (action: "SET_TP" | "BREAKEVEN", field: "tp" | "sl", value: number) => {
    const { data: recent } = await db
      .from("mt5_commands")
      .select("id")
      .eq("ticket", a.pos.ticket)
      .eq("action", action)
      .in("status", ["pending", "leased"])
      .gt("expires_at", new Date(now).toISOString())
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
  const protection = protectedStop({ ...a, target: Number(a.pos.tp) || 0, curSl: Number(a.pos.sl) || 0,
    volume: Number(a.pos.volume) || 0, structure: adj.sl });
  // Harvest is evaluated against the broker TP BEFORE any extension; never move the finish line at 90%.
  if (!protection.harvesting && adj.tp != null) await send("SET_TP", "tp", adj.tp);
  await sendManagedStop(db, { ticket: Number(a.pos.ticket), symbol: a.sym, sl: protection.sl, comment: `brain ${a.tag} protect ${a.pos.ticket}` });
}
