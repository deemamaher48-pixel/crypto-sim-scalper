import { REJECTION_AR, observedLevels, statsLine, type P8Stats } from './p8-monitor';

export type RejectionCandidate = { symbol: string; strategy: string; side: string; entry: number; slPts: number; barTime: number };
/** Database uniqueness claims each owner/event once; ambiguous Telegram failures are not blindly replayed. */
export async function sendP8Once(db: any, key: string, text: string): Promise<void> {
  const { data: owners, error } = await db.from('telegram_admins').select('chat_id');
  if (error) throw error;
  const { tg } = await import('./telegram.server');
  for (const owner of owners ?? []) {
    const chatId = Number(owner.chat_id);
    const { error: claim } = await db.from('p8_notifications').insert({ event_key: key, chat_id: chatId });
    if (claim?.code === '23505') continue;
    if (claim) throw claim;
    try {
      const response = await tg('sendMessage', { chat_id: chatId, text });
      const { error: saved } = await db.from('p8_notifications').update({ status: response.ok ? 'sent' : 'failed' }).eq('event_key', key).eq('chat_id', chatId);
      if (saved || !response.ok) console.error('P8 notification failed', key, saved ?? response.description);
    } catch (e) {
      console.error('P8 notification outcome unknown', key, e);
      await db.from('p8_notifications').update({ status: 'unknown' }).eq('event_key', key).eq('chat_id', chatId);
    }
  }
}
export async function recordRejection(db: any, c: RejectionCandidate, reason: string, details: Record<string, unknown> = {}, commandId?: string, notify = true): Promise<void> {
  try {
    const key = commandId ? `ea:${commandId}:${reason}` : `cloud:${c.symbol}:${c.strategy}:${c.side}:${c.barTime}:${reason}`;
    const { error } = await db.from('brain_rejections').insert({ event_key: key, symbol: c.symbol, strategy: c.strategy, side: c.side, reason, planned_entry: c.entry, sl_pts: c.slPts, details });
    if (error?.code === '23505') return;
    if (error) throw error;
    if (notify) await sendP8Once(db, `rejection:${key}`, `⛔ P8 ┃ إشارة مرفوضة\n${c.symbol} · ${c.strategy.toUpperCase()} · ${c.side === 'long' ? 'شراء' : 'بيع'}\nالسبب: ${REJECTION_AR[reason] ?? reason}\nالسعر المخطط: ${c.entry} · مسافة الستوب: ${c.slPts}\n${String(details['message'] ?? '')}\nما انفتحت صفقة بسبب هالإشارة.`);
  } catch (e) { console.error('P8 rejection observation failed', e); }
}
export async function observeCandidate(db: any, c: RejectionCandidate, message: string, reason = "smart_entry_block"): Promise<void> {
  await recordRejection(db, c, reason, { source: 'cloud', message });
}
export async function observeProfitMilestones(db: any, payload: any): Promise<void> {
  try {
    if (payload.connected !== true || !Array.isArray(payload.positions) || !payload.positions.length) return;
    const { data: settings, error: settingsError } = await db.from('p8_monitor_settings').select('activated_at').eq('id', 1).single();
    if (settingsError) throw settingsError;
    if (!settings?.activated_at) return;
    const tickets = payload.positions.map((p: any) => Number(p.ticket)).filter((t: number) => t > 0);
    if (!tickets.length) return;
    const { data: commands, error } = await db.from('mt5_commands').select('id,ticket,result,created_at')
      .eq('status', 'executed').in('action', ['BUY', 'SELL']).like('comment', 'brain%')
      .gte('created_at', settings.activated_at).or(`ticket.in.(${tickets.join(',')}),result->>ticket.in.(${tickets.join(',')})`);
    if (error) throw error;
    const ids = (commands ?? []).map((c: any) => c.id);
    if (!ids.length) return;
    const { data: signals, error: se } = await db.from('brain_signals').select('command_id,symbol,strategy,side,sl_pts,type')
      .in('command_id', ids).eq('execution_mode', 'live').neq('type', 'news');
    if (se) throw se;
    for (const c of commands ?? []) {
      const ticket = Number(c.result?.ticket ?? c.ticket);
      const pos = payload.positions.find((p: any) => Number(p.ticket) === ticket);
      const s = (signals ?? []).find((s: any) => s.command_id === c.id);
      if (!s || !pos) continue;
      for (const level of observedLevels(s.side, Number(pos.price_open), Number(pos.price_current), Number(s.sl_pts))) {
        await sendP8Once(db, `profit:${ticket}:${level}R`, `📈 P8 ┃ الصفقة وصلت ${level}R\n${s.symbol} · ${s.strategy.toUpperCase()} · ${s.side === 'long' ? 'شراء' : 'بيع'}\n🎫 ${ticket} · ربح عائم ${Number(pos.profit ?? 0).toFixed(2)}$\nحسب سعر الوسيط الحالي ومسافة الستوب الأصلية. مو ربح محقق ولا ضمان للإغلاق.`);
      }
    }
  } catch (e) { console.error('P8 milestone observation failed', e); }
}
export async function p8Report(db: any, now = new Date()): Promise<string> {
  const { data: settings, error } = await db.from('p8_monitor_settings').select('activated_at').eq('id', 1).single();
  if (error) throw error;
  if (!settings?.activated_at) return '📊 تقرير P8 غير جاهز: بانتظار تأكيد تاريخ ووقت تفعيل النسخة حتى ما نخلط الصفقات القديمة.';
  const from = new Date(Math.max(Date.parse(settings.activated_at), now.getTime() - 7 * 86400_000)).toISOString();
  const { data: report, error: re } = await db.rpc('p8_report_stats', { p_from: from, p_to: now.toISOString() });
  if (re) throw re;
  const r = report as { regular: P8Stats; holiday: P8Stats; groups: { strategy: string; side: string; stats: P8Stats }[]; rejections: { reason: string; count: number }[] };
  const summary = (s: P8Stats): string => {
    const n = Number(s.count);
    const pf = Number(s.gross_loss) > 0 ? (Number(s.gross_win) / Number(s.gross_loss)).toFixed(2) : Number(s.gross_win) > 0 ? '∞ (بلا خسائر)' : '—';
    const averageR = s.avg_r == null ? 'غير متاح' : Number(s.avg_r).toFixed(2);
    return `• الصفقات المغلقة: ${n} · نسبة النجاح: ${n ? (Number(s.wins) / n * 100).toFixed(1) : '0'}%\n\n• الصافي: ${Number(s.net).toFixed(2)}$ · PF: ${pf} · متوسط R: ${averageR} (${Number(s.r_count)}/${n})`;
  };
  return ['📊 P8 ┃ تقييم الأداء (UTC)',
    `الفترة: ${from.slice(0, 16).replace('T', ' ')} ← ${now.toISOString().slice(0, 16).replace('T', ' ')}`,
    `🔹 العينة العادية:\n\n${summary(r.regular)}`,
    ...(r.groups?.length ? [`تفصيل حسب المحرك والاتجاه:\n\n${r.groups.map(g => `• ${g.strategy === 'all' ? 'كل المحركات' : g.strategy.toUpperCase()} · ${g.side === 'all' ? 'الاتجاهين' : g.side === 'long' ? 'شراء' : 'بيع'}: ${statsLine(g.stats)}`).join('\n')}`] : []),
    `🎄 فترة الأعياد (24/12 – 02/01 — منفصلة):\n\n${summary(r.holiday)}`,
    `🚫 الإشارات المرفوضة:\n\n${r.rejections?.length ? r.rejections.map(x => `• ${REJECTION_AR[x.reason] ?? x.reason}: ${x.count}`).join('\n') : '• لا توجد إشارات مرفوضة خلال الفترة'}`,
    'ℹ️ ملاحظة: تُحتسب الصفقات المغلقة المؤكدة من الوسيط فقط (الصفقات المفتوحة لا تُدرج حتى تُغلق)، ولا تُستبدل المخاطرة الناقصة بصفر؛ بدون صفقات يدوية أو أخبار.'].join('\n\n');
}
