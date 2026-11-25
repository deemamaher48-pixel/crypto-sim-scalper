// Gold only (user choice): XAUUSD is the single traded symbol.
export type BotSymbol = "XAUUSD";
export const GOLD_LABEL = "🥇 الذهب XAUUSD";
/** Broker name -> bot symbol; anything that isn't gold is ignored by the bot. */
export function symbolOf(s: unknown): BotSymbol | null {
  return String(s ?? "").toUpperCase().startsWith("XAU") ? "XAUUSD" : null;
}
