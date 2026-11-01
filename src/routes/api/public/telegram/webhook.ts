import { createFileRoute } from '@tanstack/react-router';
import { createHash, timingSafeEqual } from 'crypto';
import { TELEGRAM_SYMBOLS, SYMBOL_LABELS, symbolEnabled } from '@/lib/mt5-telegram-controls';
import { getSymbolConfig, symbolTurbo, nasTimeBlock, daxTimeBlock } from '@/lib/symbol-config';
import { parseBrokerCandles } from '@/lib/broker-candles';
import { swingSignal } from '@/lib/swing';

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

  // Public / subscriber side
  if (!adm) {
    const text: string = msg?.text ?? '';
    if (text.startsWith('/redeem')) {
      const code = text.split(/\s+/)[1]?.trim();
      const { data: k } = code ? await db.from('tg_license_keys').select('*').eq('code', code).is('used_by', null).maybeSingle() : { data: null };
      if (!k) return T.tg('sendMessage', { chat_id: chatId, text: '❌ الكود غير صالح أو مستخدم' });
      const { data: cur } = await db.from('tg_subscribers').select('expires_at').eq('chat_id', fromId).maybeSingle();
      const base = Math.max(Date.now(), cur ? Date.parse(cur.expires_at) : 0);
      const exp = new Date(base + k.days * 864e5).toISOString();
      await db.from('tg_license_keys').update({ used_by: fromId, used_at: new Date().toISOString() }).eq('code', code!);
      await db.from('tg_subscribers').upsert({ chat_id: fromId, expires_at: exp });
      return T.tg('sendMessage', { chat_id: chatId, text: `💎 تم تفعيل اشتراكك حتى ${exp.slice(0, 10)}` });
    }
    const { data: sub } = await db.from('tg_subscribers').select('expires_at').eq('chat_id', fromId).maybeSingle();
    const active = sub && Date.parse(sub.expires_at) > Date.now();
    const days = active ? Math.ceil((Date.parse(sub!.expires_at) - Date.now()) / 864e5) : 0;
    return T.tg('sendMessage', { chat_id: chatId, text: `👋 أهلاً بك\nمعرفك: ${fromId}\nالعضوية: ${active ? `💎 VIP نشط — متبقي ${days} يوم` : '🆓 غير مفعل'}\n\nلتفعيل اشتراك أرسل:\n/redeem الكود` });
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
  // Accept "/follow@bot 123", "follow 123" etc.
  const text = raw.replace(/^\/?(\w+)(@\w+)?/, (_m, c) => `/${String(c).toLowerCase()}`);
  if (msg) {
    const fid = Number((text.match(/\d{5,}/) ?? [])[0]);
    if (text.startsWith('/follow') && !text.startsWith('/followers') && !fid) {
      return T.tg('sendMessage', { chat_id: chatId, text: 'اكتب الأمر مع الرقم:\n/follow 123456789' });
    }
    if (text.startsWith('/follow') && !text.startsWith('/followers') && fid) {
      await db.from('tg_followers').upsert({ chat_id: fid });
      return T.tg('sendMessage', { chat_id: chatId, text: `✅ انضاف ${fid} — رح توصله إشعارات دخول الصفقات فقط\n(لازم يكون ضاغط Start بالبوت)` });
    }
    if (text.startsWith('/unfollow') && fid) {
      await db.from('tg_followers').delete().eq('chat_id', fid);
      return T.tg('sendMessage', { chat_id: chatId, text: `🗑️ انشال ${fid} من الإشعارات` });
    }
    if (text.startsWith('/followers')) {
      const { data: f } = await db.from('tg_followers').select('chat_id');
      return T.tg('sendMessage', { chat_id: chatId, text: `👥 المتابعين (${f?.length ?? 0}):\n${(f ?? []).map((r: any) => r.chat_id).join('\n') || '—'}\n\nإضافة: /follow ID\nحذف: /unfollow ID` });
    }
    if (text.startsWith('/key')) {
      const days = Math.min(365, Math.max(1, Number(text.split(/\s+/)[1]) || 30));
      const code = `VIP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      await db.from('tg_license_keys').insert({ code, days });
      return T.tg('sendMessage', { chat_id: chatId, text: `🔑 كود تفعيل ${days} يوم:\n${code}\n\nالزبون يرسل للبوت: /redeem ${code}` });
    }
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
   try { view = d === 'mt5:health' ? { text: await healthText(db), kb: [[{ text: '🔃 تحديث الفحص', callback_data: 'mt5:health' }, { text: '🔙 اللوحة', callback_data: 'mt5' }]] } : d.startsWith('mt5:') ? await M.mt5Action(d.slice(4)) : await M.mt5Panel(); }
  catch (e) { view = await M.mt5Panel(`⚠️ صار خطأ: ${(e as Error).message}`); }
  return show(view);
}

const CHECK_BTN = '📡 فحص النظام والسيرفر';

async function healthText(db: any): Promise<string> {
  const [{ data: st }, { data: c }, { data: tk }] = await Promise.all([
    db.from('mt5_status').select('updated_at,payload').eq('id', 1).maybeSingle(),
     db.from('mt5_control').select('emergency_stop,gold_enabled,nas_enabled,dax_enabled').eq('id', 1).maybeSingle(),
    (db as any).from('mt5_rate_limits').select('bucket,window_start').like('bucket', 'tick:%').limit(1),
  ]);
  const p = (st?.payload ?? {}) as any;
  const age = st?.updated_at ? Math.round((Date.now() - Date.parse(st.updated_at)) / 1000) : null;
  const live = age != null && age < 60 && p.connected !== false;
  const cAge = p.candles_at ? Math.round((Date.now() - Number(p.candles_at)) / 1000) : null;
  const pos = Array.isArray(p.positions) ? p.positions.length : 0;
  const L = '━━━━━━━━━━━━━━━━━━━━';
  const sp = typeof p.spread === 'number' ? p.spread : null;
  return [
    L, '📡 رادار النظام والسيرفر', L,
    live ? `🟢 الاتصال: الميتاتريدر والسيرفر متصلين (قبل ${age} ث)` : `🚨 الاتصال: فاصل ❌${age != null ? ` (آخر نبض قبل ${age} ث)` : ''}`,
    cAge != null && cAge < 180 ? `🕯️ الشموع: واصلة من إنزو (قبل ${cAge} ث)` : '⚠️ الشموع: ما عم توصل',
    c?.emergency_stop ? '⏸️ البوت: متوقف' : `⚡ البوت: شغّال ${pos ? `— ${pos} صفقة مفتوحة` : '— ناطر فرصة'}`,
    p.balance != null ? `💰 الرصيد: ${p.balance}$` : '💰 الرصيد غير متوفر',
     ...TELEGRAM_SYMBOLS.map((s) => {
       const cfg = getSymbolConfig(s), spread = p[s === 'US100' ? 'spread_nas' : s === 'GER30' ? 'spread_dax' : 'spread'];
       const bars = parseBrokerCandles(p, '1m', Date.now(), 60_000, s);
       const time = s === 'US100' ? nasTimeBlock(Date.now()) : s === 'GER30' ? daxTimeBlock(Date.now()) : null;
       const m15 = parseBrokerCandles(p, '15m', Date.now(), 60_000, s), h1 = parseBrokerCandles(p, '1h', Date.now(), 60_000, s);
       const last = bars?.at(-1);
       const sw = m15 && h1 && last ? swingSignal(m15.slice(0, -1), h1.slice(0, -1), last.close, { minSl: cfg.swingSlMin, maxSl: cfg.swingSlMax, slPad: cfg.swingSlBuffer, halfAbove: Infinity }) : null;
       return `\n${SYMBOL_LABELS[s]} ${symbolEnabled(c ?? {}, s) ? c?.emergency_stop ? '🛑 إيقاف عام' : '✅ مفعّل' : '⏸️ متوقف'}\n📏 سبريد ${typeof spread === 'number' ? `${spread.toFixed(2)} ${spread <= cfg.maxSpread ? '✅' : '⚠️ واسع'}` : 'غير متوفر'}\n🕯️ ${bars ? `${bars.length} شمعة M1 · آخر شمعة ${new Date((last?.time ?? 0) * 1000).toISOString().slice(0, 16)} UTC` : 'ناقصة أو قديمة'}${time ? `\n🕐 ${time}` : ''}${s !== 'XAUUSD' ? `\n⚡ تحليل التيربو: ${bars ? symbolTurbo(bars.slice(0, -1), cfg).reason : 'لا بيانات'}\n🌊 تحليل السوينغ: ${sw?.reason ?? 'لا بيانات'}` : ''}`;
     }),
    '', L, '🧠 شو عم يعمل البوت هلق', L,
    tickLine(tk?.[0]),
    await flexLines(sp),
  ].join('\n');
}

async function flexLines(spread: number | null): Promise<string> {
  const L = '━━━━━━━━━━━━━━━━━━━━';
  try {
    const { loadGoldKlines } = await import('@/functions/gold.functions');
    const { botFlexibility, swingFlexibility } = await import('@/lib/flexibility');
    const { dailyPivot } = await import('@/lib/session-engine');
    const [k1, k15, kh] = await Promise.all([loadGoldKlines({ interval: '1m' }), loadGoldKlines({ interval: '15m' }), loadGoldKlines({ interval: '1h' })]);
    const c1 = k1.rows.slice(0, -1) as any, m15 = k15.rows.slice(0, -1) as any, h1 = kh.rows.slice(0, -1) as any;
     const last = k1.rows.at(-1);
     if (!last) return 'لا يوجد سعر';
     const price = last.close, now = Date.now();
    const piv = dailyPivot(kh.rows.map((k: any) => ({ ...k, time: k.time * 1000 })), now);
    const t = botFlexibility(c1, spread), w = swingFlexibility(m15, h1, price, piv?.P ?? null, now);
    return ['', L, `⚡ التيربو (1 دقيقة) — المرونة ${t.pct}%`, L, ...t.lines, '', L, `🌊 السوينغ (15 دقيقة) — المرونة ${w.pct}%`, L, ...w.lines].join('\n');
  } catch { return '🎛️ المرونة: ما قدرت أقرأ الشموع'; }
}

const ACT: Record<string, string> = { queued: '🚀 بعت أمر دخول', manage: '🧭 عم يدير الصفقة المفتوحة', wait: '⏳ ناطر', idle: '😴 واقف', blocked: '🛑 ممنوع', vetoed: '🤖 الذكاء رفض الدخول' };
const WHY: Record<string, string> = { recent_entry: 'فتح صفقة من شوي', entry_in_queue: 'في أمر عم يتنفذ', spread_wide: 'السبريد واسع', rollover: 'وقت التسوية', weekend: 'عطلة', emergency_stop: 'البوت موقف', daily_limit: 'الحد اليومي' };
function tickLine(row?: { bucket: string; window_start: string }) {
  if (!row) return '🧠 البوت: ما في قراءة لسا';
  try {
     const t = JSON.parse(row.bucket.slice(5)) as { a: string; r: string; s: string; n?: string; d?: string };
    const ago = Math.round((Date.now() - Date.parse(row.window_start)) / 1000);
    const why = WHY[t.r] ?? t.r;
     return `🥇 التيربو: ${ACT[t.a] ?? t.a}${why ? ` — ${why}` : ''}\n🌊 السوينغ: ${t.s ? t.s.replace(/^سوينغ:\s*/, '') : 'لا سبب محفوظ'}\n📈 الناسداك: ${t.n ?? 'لا قراءة محفوظة'}\n🇩🇪 الداكس: ${t.d ?? 'بانتظار أول قراءة بعد التحديث'}\n🕐 آخر قراءة قبل ${ago} ث`;
  } catch { return '🧠 البوت: ما في قراءة لسا'; }
}
