import { describe, expect, it } from 'vitest';
import { observedLevels, holidayTrade, statsLine } from './p8-monitor';
describe('P8 observation rules', () => {
  it('alerts only on 1R, 2R, 3R and never on a losing buy', () => {
    expect(observedLevels('long', 100, 109.99, 10)).toEqual([]);
    expect(observedLevels('long', 100, 110, 10)).toEqual([1]);
    expect(observedLevels('long', 100, 120, 10)).toEqual([1, 2]);
    expect(observedLevels('long', 100, 130, 10)).toEqual([1, 2, 3]);
    expect(observedLevels('long', 100, 90, 10)).toEqual([]);
  });
  it('sell milestones use broker fill rather than the planned entry or modified stop', () => {
    expect(observedLevels('short', 3705.46, 3680.06, 25.4)).toEqual([1]);
    expect(observedLevels('short', 100, 70, 10)).toEqual([1, 2, 3]);
    expect(observedLevels('short', 100, 110, 10)).toEqual([]);
    expect(observedLevels('short', 100, 90, 0)).toEqual([]);
  });
  it('separates all holiday dates inclusive through January 2', () => {
    expect(holidayTrade('2026-12-23T23:59:59Z')).toBe(false);
    expect(holidayTrade('2026-12-24T00:00:00Z')).toBe(true);
    expect(holidayTrade('2027-01-02T23:59:59Z')).toBe(true);
    expect(holidayTrade('2027-01-03T00:00:00Z')).toBe(false);
  });
  it('reports win rate, net, average R and profit factor without zero filling missing R', () => {
    const line = statsLine({ count: 3, wins: 2, net: 20, avg_r: 0.5, r_count: 2, gross_win: 40, gross_loss: 20 });
    expect(line).toContain('66.7%'); expect(line).toContain('20.00$');
    expect(line).toContain('0.50'); expect(line).toContain('PF 2.00');
    expect(statsLine({ count: 0, wins: 0, net: 0, avg_r: null, r_count: 0, gross_win: 0, gross_loss: 0 })).toContain('غير متاح');
  });
});
