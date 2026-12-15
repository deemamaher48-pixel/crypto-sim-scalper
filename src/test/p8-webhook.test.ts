import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
const state = vi.hoisted(() => ({ owner: true, reported: 0, messages: [] as any[] }));
vi.mock('@tanstack/react-router', () => ({ createFileRoute: () => (v: any) => v }));
vi.mock('@/integrations/supabase/client.server', () => ({ supabaseAdmin: {
  from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: state.owner ? { user_id: 'owner' } : null }) }; return q; },
  rpc: async () => ({ data: false }),
} }));
vi.mock('@/lib/telegram.server', () => ({ tg: async (_method: string, body: any) => { state.messages.push(body); return { ok: true }; } }));
vi.mock('@/lib/mt5-telegram.server', () => ({}));
vi.mock('@/lib/p8-monitor.server', () => ({ p8Report: async () => { state.reported++; return 'تقرير P8'; } }));
import { Route } from '@/routes/api/public/telegram/webhook';
const handler = (Route as unknown as { server: { handlers: { POST: (arg: { request: Request }) => Promise<Response> } } }).server.handlers.POST;
beforeEach(() => { state.owner = true; state.reported = 0; state.messages = []; vi.stubEnv('TELEGRAM_BOT_TOKEN', 'unit-test-only'); });
afterEach(() => vi.unstubAllEnvs());
const request = (signed = true) => new Request('https://test.local/api/public/telegram/webhook', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': signed ? createHash('sha256').update('telegram-webhook:unit-test-only').digest('base64url') : 'invalid' },
  body: JSON.stringify({ update_id: 1, message: { chat: { id: 1 }, from: { id: 1 }, text: '/p8report' } }),
});
describe('owner P8 Telegram command', () => {
  it('sends the requested report instead of the normal panel', async () => {
    expect((await handler({ request: request() })).status).toBe(200);
    expect(state.reported).toBe(1); expect(state.messages).toEqual([{ chat_id: 1, text: 'تقرير P8' }]);
  });
  it('never exposes the report to a non-owner', async () => {
    state.owner = false; await handler({ request: request() });
    expect(state.reported).toBe(0); expect(state.messages).toHaveLength(0);
  });
  it('rejects unsigned requests before reading a report', async () => {
    expect((await handler({ request: request(false) })).status).toBe(401);
    expect(state.reported).toBe(0); expect(state.messages).toHaveLength(0);
  });
});
