// Basket take runner: maps open broker positions to bot strategies via executed entry commands, then for the
// scalp+momentum (or any two-strategy) 0.04 scenario closes 0.01 of each at +30$ combined and secures both at entry.
import { basketTake, BASKET, type BasketPos } from "./basket";
import { strategyOfComment } from "@/lib/mt5-telegram-controls";
import { symbolOf } from "@/lib/symbol-config";

const AR: Record<string, string> = { XAUUSD: "🥇 ذهب", XAGUSD: "🥈 فضة" };
const TAG = { swing: "brain", scalp: "brain scalp", momentum: "brain mom" } as const;

export async function basketTick(db: any) {
  const { data: c } = await db.from("mt5_control").select("brain_mode").eq("id", 1).maybeSingle();
  if (c?.brain_mode !== "live") return;
  const { data: st } = await db.from("mt5_status").select("payload").eq("id", 1).maybeSingle();
  const raw: any[] = Array.isArray(st?.payload?.positions) ? st.payload.positions : [];
  if (raw.length < 2) return;
  const { data: cmds, error } = await db
    .from("mt5_commands")
    .select("comment,result")
    .in("action", ["BUY", "SELL"])
    .eq("status", "executed")
    .like("comment", "brain%")
    .gte("created_at", new Date(Date.now() - 7 * 86_400_000).toISOString());
  if (error) throw error;
  const strat = new Map<number, BasketPos["strategy"]>();
  for (const k of cmds ?? []) if (k.result?.ticket) strat.set(Number(k.result.ticket), strategyOfComment(k.comment));
  const positions: BasketPos[] = [];
  for (const x of raw) {
    const s = strat.get(Number(x.ticket)),
      sym = symbolOf(x.symbol);
    if (!s || !sym) continue; // manual trades are ignored
    positions.push({
      ticket: Number(x.ticket),
      symbol: sym,
      side: x.type === "BUY" ? "long" : "short",
      volume: Number(x.volume) || 0,
      profit: Number(x.profit) || 0,
      entry: Number(x.price_open) || 0,
      strategy: s,
    });
  }
  const { notifyOwners } = await import("@/lib/mt5-telegram.server");
  for (const g of basketTake(positions)) {
    const tickets = g.map((p) => p.ticket);
    const { data: done } = await db
      .from("mt5_commands")
      .select("id")
      .in("ticket", tickets)
      .eq("action", "CLOSE_PARTIAL")
      .limit(1);
    if (done?.length) continue; // a partial already happened on one leg: no double close
    const exp = new Date(Date.now() + 30_000).toISOString();
    const rows = g.flatMap((p) => [
      { action: "CLOSE_PARTIAL", symbol: p.symbol, ticket: p.ticket, lot: BASKET.closeLot, status: "pending", comment: `${TAG[p.strategy]} basket ${p.ticket}`, expires_at: exp },
      { action: "BREAKEVEN", symbol: p.symbol, ticket: p.ticket, sl: p.entry, status: "pending", comment: `${TAG[p.strategy]} basket be ${p.ticket}`, expires_at: exp },
    ]);
    const { error: e } = await db.from("mt5_commands").insert(rows);
    if (e) throw e;
    const sum = g.reduce((s, p) => s + p.profit, 0);
    await notifyOwners(
      `💰 MT5 X DIAB ┃ جني أرباح مشترك\n━━━━━━━━━━━━━━\n${AR[g[0]!.symbol]} ┃ صفقتين مع بعض (0.04) ┃ +${sum.toFixed(2)}$\n✂️ طلب سكّر 0.01 من كل صفقة\n🛡️ الباقي على الدخول ليكمل الموجة\n⏳ بانتظار تأكيد MT5`,
    ).catch(() => {});
  }
}
