import { beforeEach, describe, expect, it, vi } from 'vitest';
import { recordRejection, sendP8Once, observeProfitMilestones, p8Report } from './p8-monitor.server';
import { tg } from './telegram.server';
vi.mock('./telegram.server', () => ({ tg: vi.fn(async () => ({ ok: true })) }));
beforeEach(() => vi.clearAllMocks());
function fakeDb() {
  const records: Record<string, any[]> = { telegram_admins: [{ chat_id: 1 }], brain_rejections: [], p8_notifications: [],
    p8_monitor_settings: [{ id: 1, activated_at: '2026-12-15T21:01:06.807694Z' }],
    mt5_commands: [{ id: 'c1', result: { ticket: 100 }, status: 'executed' }],
    brain_signals: [{ execution_mode: 'live', command_id: 'c1', side: 'long', sl_pts: 10, strategy: 'scalp', symbol: 'XAUUSD' }], };
  let failure: string | null = null;
  const db: any = { from(table: string) {
    let insert: any, update: any, single = false; const filters: ((r: any) => boolean)[] = [];
    const q: any = { select() { return q; }, eq(k: string, v: unknown) { filters.push(r => r[k] === v); return q; },
      in() { return q; }, like() { return q; }, gte() { return q; }, or() { return q; }, neq() { return q; },
      single() { single = true; return q; }, insert(v: any) { insert = v; return q; }, update(v: any) { update = v; return q; },
      then(resolve: (v: any) => void) {
        if (failure === table) return Promise.resolve({ data: null, error: { message: 'offline' } }).then(resolve);
        const rows = records[table]!;
        if (insert) {
          if (rows.some(r => r.event_key === insert.event_key && r.chat_id === insert.chat_id)) return Promise.resolve({ data: null, error: { code: '23505' } }).then(resolve);
          rows.push(insert);
        }
        const matched = rows.filter(r => filters.every(f => f(r)));
        if (update) matched.forEach(r => Object.assign(r, update));
        return Promise.resolve({ data: single ? matched[0] : matched, error: null }).then(resolve);
      } }; return q;
  } };
  return { db, records, fail: (table: string) => { failure = table; } };
}
const candidate = { symbol: 'XAUUSD', strategy: 'scalp', side: 'long', entry: 100, slPts: 10, barTime: 1000 };
describe('isolated durable P8 notifications', () => {
  it('records and sends a valid rejection once despite repeat ticks', async () => {
    const { db, records } = fakeDb();
    await recordRejection(db, candidate, 'same_side_unsecured');
    await recordRejection(db, candidate, 'same_side_unsecured');
    expect(records['brain_rejections']).toHaveLength(1); expect(tg).toHaveBeenCalledTimes(1);
  });
  it('insertion failure never throws into trading', async () => {
    const { db, fail } = fakeDb(); fail('brain_rejections');
    await expect(recordRejection(db, candidate, 'news_freeze')).resolves.toBeUndefined();
    expect(tg).not.toHaveBeenCalled();
  });
  it('failed Telegram response is recorded and not blindly delivered twice', async () => {
    const { db, records } = fakeDb(); vi.mocked(tg).mockResolvedValueOnce({ ok: false });
    await sendP8Once(db, 'profit:100:1R', 'test'); await sendP8Once(db, 'profit:100:1R', 'test');
    expect(tg).toHaveBeenCalledTimes(1); expect(records['p8_notifications']?.[0]?.status).toBe('failed');
  });
  it('repeated snapshots alert each reached R once; ignores manual tickets', async () => {
    const { db, records } = fakeDb();
    const payload = { connected: true, positions: [{ ticket: 100, price_open: 100, price_current: 120, profit: 20 }, { ticket: 999, price_open: 100, price_current: 130 }] };
    await observeProfitMilestones(db, payload); await observeProfitMilestones(db, payload);
    expect(tg).toHaveBeenCalledTimes(2);
    expect(records['p8_notifications']?.map(x => x.event_key)).toEqual(['profit:100:1R', 'profit:100:2R']);
    await observeProfitMilestones(db, { ...payload, connected: false }); expect(tg).toHaveBeenCalledTimes(2);
  });
  it('EA recording preserves existing single failure alert', async () => {
    const { db, records } = fakeDb(); await recordRejection(db, candidate, 'spread_wide', { source: 'ea' }, 'c1', false);
    expect(records['brain_rejections']).toHaveLength(1); expect(tg).not.toHaveBeenCalled();
  });
  it('unconfirmed activation cannot mix old trades into a report', async () => {
    const { db, records } = fakeDb(); records['p8_monitor_settings']![0].activated_at = null;
    expect(await p8Report(db)).toContain('بانتظار');
  });
});
