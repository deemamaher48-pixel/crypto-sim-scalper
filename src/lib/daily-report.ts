import { BRAND, LINE, html } from "./brand";
// Pure nightly Telegram (HTML) summary of today's MT5 trades (bot vs manual, wins/losses, net, best/worst reasons).
export type ReportTrade = {
  side: "long" | "short";
  pnl: number;
  swing: boolean;
  manual: boolean;
  entry?: string;
  exits?: string[];
};

const ENTRY: Record<string, string> = { fvg: "SMC + ICT · FVG", ob: "SMC + ICT · Order Block" };
const EXIT: Record<string, string> = { BREAKEVEN: "حماية شاندلير" };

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
  const net = sum(trades);
  const pct = net != null && startBal ? ` (${((net / startBal) * 100).toFixed(2)}%)` : "";
  const best = bot.length ? bot.reduce((a, b) => (b.pnl > a.pnl ? b : a)) : null;
  const worst = bot.length ? bot.reduce((a, b) => (b.pnl < a.pnl ? b : a)) : null;
  const manual = trades.length - bot.length;
  const usd = (n: number) =>
    `${n >= 0 ? "🟢" : "🔴"} <code>${n >= 0 ? "+" : ""}${n.toFixed(2)}$</code>`;
  const lines = [
    `${BRAND} ┃ 🌙 الحصيلة اليومية`,
    LINE,
    startBal != null ? `🏦 رصيد البداية <code>${startBal.toFixed(2)}$</code>` : "",
    endBal != null ? `🏁 رصيد النهاية <code>${endBal.toFixed(2)}$</code>` : "🏦 الرصيد غير متوفر",
    LINE,
    `🤖 صفقات البوت <code>${bot.length}</code> · ✅ <code>${wins.length}</code> · ❌ <code>${losses.length}</code> · نجاح <code>${rate}%</code>`,
    `الربح <code>+${sum(wins).toFixed(2)}$</code> · الخسارة <code>${sum(losses).toFixed(2)}$</code>`,
    `💰 صافي البوت ${usd(sum(bot))}`,
    net != null && manual ? `💼 صافي كل الصفقات المؤكدة ${usd(net)}${pct}` : "",
    manual ? `✋ صفقات يدوية <code>${manual}</code> (خارج التقييم)` : "",
    best ? LINE : "",
    best ? `🏆 الأفضل ${usd(best.pnl)}\n<blockquote>${html(tradeReason(best))}</blockquote>` : "",
    worst && worst !== best
      ? `⚠️ الأسوأ ${usd(worst.pnl)}\n<blockquote>${html(tradeReason(worst))}</blockquote>`
      : "",
    LINE,
    !bot.length
      ? "<i>لا صفقات تلقائية اليوم — السوق لم يعطِ إشارة مكتملة.</i>"
      : "<i>نتائج MT5 المؤكدة فقط؛ الأداء السابق لا يضمن النتائج المقبلة.</i>",
  ];
  return lines.filter(Boolean).join("\n");
}
