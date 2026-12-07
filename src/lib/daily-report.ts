// Pure nightly Telegram summary of today's MT5 trades (bot vs manual, wins/losses, net, best/worst reasons).
export type ReportTrade = {
  side: "long" | "short";
  pnl: number;
  swing: boolean;
  manual: boolean;
  entry?: string;
  exits?: string[];
};

const ENTRY: Record<string, string> = { fvg: "SMC + ICT · FVG", ob: "SMC + ICT · Order Block" };
const EXIT: Record<string, string> = { BREAKEVEN: "وقف التعادل", CLOSE_PARTIAL: "إغلاق جزئي +1R" };

export function entryReason(comment: string): string {
  const tag = comment.split(" ")[1] ?? "";
  return ENTRY[tag] ?? (tag && !tag.startsWith("pts:") ? tag : "SMC + ICT");
}

export function tradeReason(t: ReportTrade): string {
  const exits = (t.exits ?? []).map((e) => EXIT[e] ?? e);
  const end = exits.length ? exits.join(" + ") : t.pnl > 0 ? "جني أرباح" : "وقف خسارة";
  return `${t.side === "long" ? "شراء" : "بيع"} — ${t.entry ?? "SMC + ICT"} ← ${end}`;
}

export type ReportCmd = { action: string; comment: string | null; ticket?: number | null };
export type BrokerDeal = { ticket: number; profit: number };

/** Closed, ticket-confirmed broker results only; missing results and deposits never become profit. */
export function buildReportTrades(
  cmds: ReportCmd[],
  deals: BrokerDeal[] | null,
  endBal: number | null,
): { trades: ReportTrade[]; start: number | null; exact: boolean } {
  const byTk = new Map((deals ?? []).map((d) => [Number(d.ticket), Number(d.profit)]));
  const rows: {
    side: "long" | "short";
    comment: string;
    bal: number;
    ticket: number;
    exits: string[];
  }[] = [];
  for (const r of cmds) {
    const c = String(r.comment ?? "");
    if (r.action === "BUY" || r.action === "SELL") {
      rows.push({
        side: r.action === "BUY" ? "long" : "short",
        comment: c,
        bal: Number(/bal:(-?[\d.]+)/.exec(c)?.[1]),
        ticket: Number(r.ticket) || 0,
        exits: [],
      });
      continue;
    }
    if (!c.startsWith("mgr")) continue;
    const [, tk, act, why] = c.split(" ");
    const tag = r.action === "BREAKEVEN" ? "BREAKEVEN" : (why ?? act ?? r.action);
    const own = rows.find((x) => x.ticket > 0 && x.ticket === Number(tk)) ?? rows[rows.length - 1];
    own?.exits.push(tag);
  }
  const exact = deals != null;
  const trades: ReportTrade[] = rows
    .filter((r) => byTk.has(r.ticket))
    .map((r) => ({
      side: r.side,
      pnl: +(byTk.get(r.ticket) ?? 0).toFixed(2),
      swing: false,
      manual: !r.comment.startsWith("brain"),
      entry: entryReason(r.comment),
      exits: [...new Set(r.exits)],
    }));
  const start = null;
  return { trades, start, exact };
}

export function dailyReport(
  trades: ReportTrade[],
  startBal: number | null,
  endBal: number | null,
): string {
  const bot = trades.filter((t) => !t.manual);
  const wins = bot.filter((t) => t.pnl > 0),
    losses = bot.filter((t) => t.pnl < 0);
  const rate = bot.length ? Math.round((wins.length / bot.length) * 100) : 0;
  const sum = (a: ReportTrade[]) => +a.reduce((s, t) => s + t.pnl, 0).toFixed(2);
  const sign = (n: number) => `${n >= 0 ? "🟢 +" : "🔴 "}${n.toFixed(2)}$`;
  const net = sum(trades);
  const pct = net != null && startBal ? ` (${((net / startBal) * 100).toFixed(2)}%)` : "";
  const best = bot.length ? bot.reduce((a, b) => (b.pnl > a.pnl ? b : a)) : null;
  const worst = bot.length ? bot.reduce((a, b) => (b.pnl < a.pnl ? b : a)) : null;
  const manual = trades.length - bot.length;
  const lines = [
    "◈ MT5 X DIAB ┃ حصيلة الذهب والفضة اليومية",
    "━━━━━━━━━━━━━━",
    startBal != null ? `🏦 رصيد البداية: ${startBal.toFixed(2)}$` : "🏦 الرصيد غير متوفر",
    endBal != null ? `🏁 رصيد النهاية: ${endBal.toFixed(2)}$` : "",
    "━━━━━━━━━━━━━━",
    `🟢 إجمالي الربح: +${sum(wins).toFixed(2)}$`,
    `🔴 إجمالي الخسارة: ${sum(losses).toFixed(2)}$`,
    `💰 صافي البوت: ${sign(sum(bot))}`,
    net != null ? `💼 صافي الصفقات المؤكدة: ${sign(net)}${pct}` : "",
    "━━━━━━━━━━━━━━",
    `🤖 صفقات البوت: ${bot.length}`,
    `✅ رابحة: ${wins.length}`,
    `❌ خاسرة: ${losses.length}`,
    `🎯 نسبة النجاح: ${rate}%`,
    "━━━━━━━━━━━━━━",
    `🧠 MT5 X DIAB: ${bot.length} صفقة ${sign(sum(bot))}`,
    manual ? `✋ صفقات يدوية: ${manual} (خارج التقييم)` : "",
    best ? "━━━━━━━━━━━━━━" : "",
    best ? `🏆 أفضل صفقة: ${sign(best.pnl)}` : "",
    best ? `📝 السبب: ${tradeReason(best)}` : "",
    worst ? `⚠️ أسوأ صفقة: ${sign(worst.pnl)}` : "",
    worst ? `📝 السبب: ${tradeReason(worst)}` : "",
    "━━━━━━━━━━━━━━",
    !bot.length
      ? "😴 ما في صفقات تلقائية اليوم — السوق ما أعطى إشارة مكتملة."
      : rate >= 55
        ? "✅ حصيلة نتائج MT5 المؤكدة؛ الأداء السابق لا يضمن النتائج المقبلة."
        : losses.length >= 3
          ? "💡 يوم متذبذب: خسائر متكررة — حد الخسارة اليومي ملغي؛ الحماية الأسبوعية والستوبات باقية."
          : "📊 نقيّم النتائج الفعلية بدون تقديرات.",
  ];
  return lines.filter(Boolean).join("\n");
}
