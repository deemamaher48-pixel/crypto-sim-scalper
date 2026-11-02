import { createFileRoute } from '@tanstack/react-router';
import { createHash, timingSafeEqual } from 'crypto';
import { TELEGRAM_SYMBOLS, SYMBOL_LABELS, symbolEnabled } from '@/lib/mt5-telegram-controls';
import { getSymbolConfig } from '@/lib/symbol-config';
import { parseBrokerCandles } from '@/lib/broker-candles';

function eq(a: string, b: string) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }

export const Route = createFileRoute('/api/public/telegram/webhook')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const key = process.env['TELEGRAM_API_KEY'];
        if (!key) return new Response('not configured', { status: 500 });
        const expected = createHash('sha256').update(`telegram-webhook:${key}`).digest('base64url');
        if (!eq(request.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '', expected)) return new Response('Unauthorized', { status: 401 });
        const u = await request.json();
        try { await handle(u); } catch (e) { console.error('tg webhook', e); }
        return Response.json({ ok: true });
      },
    },
  },
});

async function handle(u: any) {
  const T = await import('@/lib/telegram.server');
  const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
  const msg = u.message, cb = u.callback_query;
  const chatId: number | undefined = msg?.chat?.id ?? cb?.message?.chat?.id;
  const fromId: number | undefined = msg?.from?.id ?? cb?.from?.id;
  if (!chatId || !fromId) return;
  const { data: adm } = await db.from('telegram_admins').select('user_id').eq('chat_id', fromId).maybeSingle();

  // Owner only (user rule): everyone else is blocked; they get one notice per hour and nothing else.
  if (!adm) {
    const { data: first } = await db.rpc('mt5_rate_hit', { p_bucket: `tgblock:${fromId}`, p_max: 1, p_window_sec: 3600 });
    if (first) await T.tg('sendMessage', { chat_id: chatId, text: '⛔ MT5 X DIAB\n━━━━━━━━━━━━━━\nهذا النظام خاص ومغلق.\nسيتم حظرك من النظام مؤقتاً.' });
    return;
  }

  const M = await import('@/lib/mt5-telegram.server');
  const show = async (v: { text: string; kb: any }) => {
    if (cb) {
      const r = await T.tg('editMessageText', { chat_id: chatId, message_id: cb.message.message_id, text: v.text, reply_markup: { inline_keyboard: v.kb } });
      if (r.ok || String(r.description ?? '').includes('not modified')) return;
    }
    await T.tg('sendMessage', { chat_id: chatId, text: v.text, reply_markup: { inline_keyboard: v.kb } });
  };

  const raw: string = (msg?.text ?? '').trim().replace(/[٠-٩]/g, (c: string) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)));
  if (msg) {
    // Persistent bottom button: one tap = quick system health check.
    const kbd = { keyboard: [[{ text: CHECK_BTN }]], resize_keyboard: true, is_persistent: true };
    await T.tg('sendMessage', { chat_id: chatId, text: await healthText(db), reply_markup: kbd });
    if (raw.includes('فحص النظام')) return;
    return show(await M.mt5Panel());
  }

  // Answer the button immediately so Telegram stops the loading spinner.
  await T.tg('answerCallbackQuery', { callback_query_id: cb.id });
  const d: string = cb?.data ?? 'mt5';
  let view;
   try { view = d === 'mt5:health' ? { text: await healthText(db), kb: [[{ text: '🔃 تحديث', callback_data: 'mt5:health' }, { text: '🏠 اللوحة', callback_data: 'mt5' }]] } : d.startsWith('mt5:') ? await M.mt5Action(d.slice(4)) : await M.mt5Panel(); }
  catch (e) { view = await M.mt5Panel(`⚠️ صار خطأ: ${(e as Error).message}`); }
  return show(view);
}

const CHECK_BTN = '📡 فحص النظام';
const L = '━━━━━━━━━━━━━━';

async function healthText(db: any): Promise<string> {
  const [{ data: st }, { data: c }, { data: sig }] = await Promise.all([
    db.from('mt5_status').select('updated_at,payload').eq('id', 1).maybeSingle(),
    db.from('mt5_control').select('emergency_stop,gold_enabled,nas_enabled,dax_enabled,brain_mode').eq('id', 1).maybeSingle(),
    db.from('brain_signals').select('symbol,side,score,outcome,created_at,why').order('created_at', { ascending: false }).limit(1),
  ]);
  const p = (st?.payload ?? {}) as any;
  const age = st?.updated_at ? Math.round((Date.now() - Date.parse(st.updated_at)) / 1000) : null;
  const live = age != null && age < 60 && p.connected !== false;
  const cAge = p.candles_at ? Math.round((Date.now() - Number(p.candles_at)) / 1000) : null;
  const pos = Array.isArray(p.positions) ? p.positions.length : 0;
  const { marketPhase } = await import('@/lib/brain/market-clock');
  const { sessionScenario } = await import('@/lib/brain/brain');
  const SC: Record<string, string> = { sweep: '🪤 كسر كاذب', trend: '📐 ارتداد ترند', breakout: '🚀 كسر', range: '↔️ ارتداد نطاق', opening: '🔔 كسر الافتتاح' };
  const nowSec = Math.floor(Date.now() / 1000);
  const mode = c?.emergency_stop ? '⏸️ متوقف (طوارئ)' : c?.brain_mode === 'live' ? '🟢 تداول حي' : c?.brain_mode === 'off' ? '⏸️ مطفي' : '👁️ مراقبة بس';
  const last = sig?.[0];
  const lastLine = last ? `${SYMBOL_LABELS[last.symbol as 'XAUUSD'] ?? last.symbol} ${last.side === 'long' ? '🟢 شراء' : '🔴 بيع'} ┃ ⭐ ${last.score}/5${(String(last.why ?? '').match(/🔎 تأكيد (\S+ \d\/3)/)?.[1] ? ` ┃ 🔎 ${String(last.why).match(/🔎 تأكيد (\S+ \d\/3)/)![1]}` : '')} ┃ قبل ${Math.round((Date.now() - Date.parse(last.created_at)) / 60000)} د` : 'لسا ما في إشارات';
  const syms = TELEGRAM_SYMBOLS.map((s) => {
    const cfg = getSymbolConfig(s), spread = p[s === 'US100' ? 'spread_nas' : s === 'GER30' ? 'spread_dax' : 'spread'];
    const bars = parseBrokerCandles(p, '1m', Date.now(), 60_000, s);
    const on = symbolEnabled(c ?? {}, s) && !c?.emergency_stop;
    const mp = marketPhase(s as any, nowSec);
    const scen = mp.phase === 'closed' ? '😴 السوق مسكّر' : sessionScenario(s as any, mp.phase, mp.label).slice(0, 2).map((x) => SC[x] ?? x).join(' • ');
    return [
      `${on ? '🟢' : '🔴'} ${SYMBOL_LABELS[s]}`,
      `   🕒 ${mp.label}`,
      `   🎬 سيناريو الجلسة: ${scen}`,
      `   📏 سبريد ${typeof spread === 'number' ? `${spread.toFixed(2)} ${spread <= cfg.maxSpread ? '✅' : '⚠️'}` : '—'} ┃ 🕯️ ${bars ? `${bars.length} شمعة ✅` : 'ناقصة ⚠️'}`,
    ].join('\n');
  });
  return [
    '📡 MT5 X DIAB ┃ فحص النظام', L,
    live ? `🟢 الميتاتريدر متصل ┃ قبل ${age} ث` : `🚨 الميتاتريدر فاصل${age != null ? ` ┃ آخر نبض قبل ${age} ث` : ''}`,
    cAge != null && cAge < 180 ? `🕯️ الشموع واصلة ┃ قبل ${cAge} ث` : '⚠️ الشموع ما عم توصل',
    `🧠 العقل: ${mode}`,
    `📂 مفتوح: ${pos ? `${pos} صفقة` : 'ولا صفقة — ناطر فرصة 🎯'}`,
    `💰 الرصيد: ${p.balance != null ? Number(p.balance).toFixed(2) + '$' : '—'}`,
    L, syms.join('\n\n'), L,
    '🔎 تأكيد القوة بالخلفية: VWAP • سيناريو الجلسة • الزخم (للمعلومة بس، ما بيمنع دخول)',
    `⚡ آخر إشارة: ${lastLine}`,
  ].join('\n');
}
