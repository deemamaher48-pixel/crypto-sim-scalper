/** Observational only. Never imported by pure trading engines. */
export const REJECTION_AR: Record<string, string> = {
  opposite_position_open: 'توجد صفقة بوت مفتوحة بالاتجاه المعاكس على نفس المعدن',
  opposite_swing_unsecured: 'سوينغ معاكس لسا مو مؤمّن',
  momentum_other_metal_open: 'مومنتم مفتوح على المعدن الآخر',
  same_side_unsecured: 'صفقة بنفس الاتجاه لسا مو مؤمّنة',
  news_freeze: 'تجميد الدخول بسبب الأخبار',
  smart_entry_block: 'فلتر حماية الدخول',
  slippage_guard_exceeded: 'السعر تحرّك أكثر من حد الانزلاق',
  spread_wide: 'السبريد واسع',
};
export function observedLevels(side: string, entry: number, current: number, originalStop: number): number[] {
  if (!['long', 'short'].includes(side) || ![entry, current, originalStop].every(Number.isFinite) || entry <= 0 || current <= 0 || originalStop <= 0) return [];
  const r = (side === 'long' ? current - entry : entry - current) / originalStop;
  return [1, 2, 3].filter(level => r >= level);
}
export function holidayTrade(at: string): boolean {
  return at >= '2026-12-24' && at < '2027-01-03';
}
export type P8Stats = { count: number; wins: number; net: number; avg_r: number | null; r_count: number; gross_win: number; gross_loss: number };
export function statsLine(s: P8Stats): string {
  const n = Number(s.count), wins = Number(s.wins);
  const pf = Number(s.gross_loss) > 0 ? (Number(s.gross_win) / Number(s.gross_loss)).toFixed(2) : Number(s.gross_win) > 0 ? '∞ (بلا خسائر)' : '—';
  return `${n} صفقة · نجاح ${n ? (wins / n * 100).toFixed(1) : '0'}% · صافي ${Number(s.net).toFixed(2)}$ · متوسط R ${s.avg_r == null ? 'غير متاح' : Number(s.avg_r).toFixed(2)} · PF ${pf}`;
}
