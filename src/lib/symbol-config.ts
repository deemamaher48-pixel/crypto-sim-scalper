export const BOT_SYMBOLS = ["XAUUSD", "XAGUSD"] as const;
export type BotSymbol = (typeof BOT_SYMBOLS)[number];
export const GOLD_LABEL = "🥇 الذهب XAUUSD";
export const SILVER_LABEL = "🥈 الفضة XAGUSD";
export const SYMBOL_LABEL: Record<BotSymbol, string> = { XAUUSD: GOLD_LABEL, XAGUSD: SILVER_LABEL };
export const enabledField = (symbol: BotSymbol) =>
  symbol === "XAGUSD" ? "silver_enabled" : "gold_enabled";
/** Broker aliases are explicit; unrelated instruments must never enter the metals engine. */
export function symbolOf(s: unknown): BotSymbol | null {
  const name = String(s ?? "").toUpperCase();
  if (name === "XAUUSD" || name === "XAUUSD.INZO" || name === "GOLD") return "XAUUSD";
  if (name === "XAGUSD" || name === "XAGUSD.INZO") return "XAGUSD";
  return null;
}
