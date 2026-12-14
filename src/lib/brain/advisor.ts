import { z } from "zod";
import { symbolOf } from "../symbol-config";
export const AdvisorPosition = z.object({
  symbol: z.string(), type: z.enum(["BUY", "SELL"]), ticket: z.number().positive(),
  volume: z.number().positive(), price_open: z.number().positive(),
  price_current: z.number().positive(), sl: z.number(), tp: z.number(),
  profit: z.number(), comment: z.string().default(""),
});
export type AdvisorPosition = z.infer<typeof AdvisorPosition>;
export function advisorPositions(raw: unknown): AdvisorPosition[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row) => {
    const p = AdvisorPosition.safeParse(row);
    return p.success && symbolOf(p.data.symbol) && p.data.comment.startsWith("brain") ? [p.data] : [];
  });
}
export function netLots(pos: AdvisorPosition[]): Record<string, number> {
  const net: Record<string, number> = {};
  for (const p of pos) {
    const sym = symbolOf(p.symbol)!;
    net[sym] = Number(((net[sym] ?? 0) + p.volume * (p.type === "BUY" ? 1 : -1)).toFixed(4));
  }
  return net;
}
export function hasConflict(pos: AdvisorPosition[], symbol: string, side: string): boolean {
  const sym = symbolOf(symbol);
  return !!sym && pos.some((p) => symbolOf(p.symbol) === sym && p.type !== side);
}
