// Pure: detect positions that disappeared between two broker snapshots and build the Telegram HTML text.
type Pos = {
  ticket?: unknown;
  type?: unknown;
  symbol?: unknown;
  volume?: unknown;
  price_open?: unknown;
  tp?: unknown;
  profit?: unknown;
};
type Snap = { balance?: number; positions?: Pos[] } | null | undefined;

import { symbolOf, SYMBOL_LABEL } from "./symbol-config";
import { BRAND, LINE, html } from "./brand";
const NAME = (s: unknown) => {
  const sym = symbolOf(s);
  return sym ? SYMBOL_LABEL[sym] : String(s ?? "");
};

/** Realized profit: balance delta only when it plausibly matches the last floating P&L (a deposit/account switch must never count as profit). */
export function realizedProfit(floating: number, delta: number | null, single: boolean): number {
  if (!single || delta === null || delta === 0) return floating;
  const tol = Math.max(3, Math.abs(floating) * 0.5);
  return Math.abs(delta - floating) <= tol ? delta : floating;
}

export function closedTrades(prev: Snap, next: Snap): string[] {
  const before = Array.isArray(prev?.positions) ? prev!.positions : [];
  const now = new Set(
    (Array.isArray(next?.positions) ? next!.positions : []).map((p) => Number(p.ticket)),
  );
  const gone = before.filter((p) => Number(p.ticket) > 0 && !now.has(Number(p.ticket)));
  if (!gone.length) return [];
  const delta =
    typeof prev?.balance === "number" && typeof next?.balance === "number"
      ? next.balance - prev.balance
      : null;
  return gone.map((p) => {
    const profit = realizedProfit(Number(p.profit ?? 0), delta, gone.length === 1);
    const win = profit >= 0;
    const side = p.type === "BUY" ? "🟢 شراء" : "🔴 بيع";
    const lines = [
      `${BRAND} ┃ ${win ? "💎 صفقة رابحة" : "🛡️ وقف خسارة"}`,
      LINE,
      `<b>${html(NAME(p.symbol))}</b> · ${side} · <code>${html(p.volume ?? "-")}</code> لوت`,
      `🎯 الدخول <code>${html(p.price_open ?? "-")}</code>`,
      `${win ? "💰" : "📉"} النتيجة <code>${win ? "+" : ""}${profit.toFixed(2)}$</code>`,
    ];
    if (typeof next?.balance === "number")
      lines.push(`🏦 الرصيد <code>${next.balance.toFixed(2)}$</code>`);
    lines.push(`🎫 <code>${Number(p.ticket)}</code>`);
    return lines.join("\n");
  });
}
