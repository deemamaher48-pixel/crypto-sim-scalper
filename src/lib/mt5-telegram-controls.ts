import { z } from "zod";
import type { BotSymbol } from "@/lib/symbol-config";

export const TELEGRAM_SYMBOLS: BotSymbol[] = ["XAUUSD", "US100"]; // DAX removed (user choice)
export const SYMBOL_LABELS: Record<BotSymbol, string> = { XAUUSD: "🥇 الذهب XAUUSD", US100: "📈 الناسداك US100", GER30: "🇩🇪 الداكس GER30" };
export const SYMBOL_COLUMNS = { XAUUSD: "gold_enabled", US100: "nas_enabled", GER30: "dax_enabled" } as const;

/** Explicit desired state makes repeated/stale Telegram button deliveries safe. */
export function parseSymbolSwitch(action: string): { symbol: BotSymbol; enabled: boolean } | null {
  const result = z.tuple([z.literal("symbol"), z.enum(["XAUUSD", "US100", "GER30"]), z.enum(["0", "1"])]).safeParse(action.split(":"));
  return result.success ? { symbol: result.data[1], enabled: result.data[2] === "1" } : null;
}

export function symbolEnabled(c: Record<string, unknown>, symbol: BotSymbol): boolean {
  return symbol === "XAUUSD" ? c['gold_enabled'] !== false : c[SYMBOL_COLUMNS[symbol]] === true;
}