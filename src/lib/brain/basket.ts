// Basket take (pure): only when two different bot strategies hold the same symbol+side at 0.02 each (0.04 total)
// and their combined floating profit reaches the threshold, close 0.01 of each and move both stops to entry.
// Single trades are never touched.
export const BASKET = { minProfitUsd: 30, lot: 0.02, closeLot: 0.01 };

export type BasketPos = {
  ticket: number;
  symbol: string;
  side: "long" | "short";
  volume: number;
  profit: number;
  entry: number;
  strategy: "swing" | "scalp" | "momentum";
};

export function basketTake(positions: BasketPos[], minProfit = BASKET.minProfitUsd): BasketPos[][] {
  const groups = new Map<string, BasketPos[]>();
  for (const p of positions) {
    const k = `${p.symbol}:${p.side}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  const out: BasketPos[][] = [];
  for (const g of groups.values()) {
    if (g.length !== 2 || g[0]!.strategy === g[1]!.strategy) continue;
    if (!g.every((p) => Math.abs(p.volume - BASKET.lot) < 1e-9)) continue;
    if (g.reduce((s, p) => s + p.profit, 0) >= minProfit) out.push(g);
  }
  return out;
}
