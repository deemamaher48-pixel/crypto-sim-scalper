/**
 * Public channel broadcaster (server-only). It only reports broker-confirmed tickets; it never queues,
 * changes or blocks a trade, and every entry point swallows its own errors so bridge replies stay fast.
 */
import { tg, tgMultipart } from "@/lib/telegram.server";
import {
  CHANNEL_DEFAULT_CHAT,
  type ChannelSignal,
  channelPlan,
  channelStrategy,
  closeCaption,
  closeKind,
  openCaption,
  rAt,
  readPositions,
  stopCaption,
  stopUpdate,
} from "@/lib/channel-broadcast";

type Db = { from: (t: string) => any };
export type ChannelPhoto = Blob | string;
export type PublishResult = { sent: boolean; reason?: string; messageId?: number };

export const channelChat = (): string => process.env["TELEGRAM_CHANNEL_ID"] || CHANNEL_DEFAULT_CHAT;

/** Sends one post: photo with caption when a chart is ready, plain text otherwise or when the photo is refused. */
export async function sendChannelPost(
  chat: string | number,
  text: string,
  opts: { replyTo?: number | null; photo?: ChannelPhoto | null } = {},
): Promise<{ ok: boolean; messageId?: number; error?: string }> {
  // A deleted entry post must not block the update: Telegram then posts it without the reply.
  const reply = opts.replyTo
    ? { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } }
    : {};
  if (opts.photo) {
    try {
      let j: any;
      if (typeof opts.photo === "string") {
        j = await tg("sendPhoto", { chat_id: chat, photo: opts.photo, caption: text, parse_mode: "HTML", ...reply });
      } else {
        const form = new FormData();
        form.set("chat_id", String(chat));
        form.set("photo", opts.photo, "chart.png");
        form.set("caption", text);
        form.set("parse_mode", "HTML");
        if (opts.replyTo) form.set("reply_parameters", JSON.stringify(reply.reply_parameters));
        j = await tgMultipart("sendPhoto", form);
      }
      if (j?.ok) {
        const id = Number(j.result?.message_id);
        return id ? { ok: true, messageId: id } : { ok: true };
      }
    } catch (e) {
      console.error("channel photo failed, falling back to text", String(e).slice(0, 200));
    }
  }
  const j = await tg("sendMessage", {
    chat_id: chat,
    text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...reply,
  });
  if (j?.ok) {
    const id = Number(j.result?.message_id);
    return id ? { ok: true, messageId: id } : { ok: true };
  }
  return { ok: false, error: String(j?.description ?? "telegram rejected").slice(0, 300) };
}

/**
 * Publishes one event for one ticket exactly once: the unique (ticket, event_key) row is claimed before
 * sending. A definite Telegram refusal is marked failed and may be retried; a thrown/unknown send is never resent.
 */
export async function publishChannelEvent(
  db: Db,
  input: { ticket: number; eventKey: string; text: string; photo?: ChannelPhoto | null },
): Promise<PublishResult> {
  try {
    const { data: control } = await db
      .from("mt5_control")
      .select("channel_broadcast_enabled")
      .eq("id", 1)
      .single();
    if (!control?.channel_broadcast_enabled) return { sent: false, reason: "disabled" };
    const { data: signal } = await db
      .from("channel_signals")
      .select("ticket,message_id")
      .eq("ticket", input.ticket)
      .single();
    if (!signal) return { sent: false, reason: "unknown_ticket" };
    // A trade whose entry was never announced gets no orphan updates.
    if (input.eventKey !== "OPEN" && !signal.message_id) return { sent: false, reason: "no_entry_post" };
    const { error: claim } = await db
      .from("channel_signal_events")
      .insert({ ticket: input.ticket, event_key: input.eventKey, status: "sending" });
    if (claim) {
      if (claim.code !== "23505") return { sent: false, reason: "claim_failed" };
      const { data: retry } = await db
        .from("channel_signal_events")
        .update({ status: "sending", error: null })
        .eq("ticket", input.ticket)
        .eq("event_key", input.eventKey)
        .eq("status", "failed")
        .select("id");
      if (!retry?.length) return { sent: false, reason: "duplicate" };
    }
    // Reserve the close-photo marker before sending; a concurrent late upload must not send a second image.
    const closePhoto = input.eventKey === "CLOSE" && !!input.photo;
    if (closePhoto) {
      const { error: photoClaim } = await db.from("channel_signal_events")
        .insert({ ticket: input.ticket, event_key: "CHART_CLOSE", status: "sending" });
      if (photoClaim && photoClaim.code !== "23505") {
        await db.from("channel_signal_events").update({ status: "failed", error: "photo_claim_failed" })
          .eq("ticket", input.ticket).eq("event_key", input.eventKey);
        return { sent: false, reason: "claim_failed" };
      }
    }
    const isOpen = input.eventKey === "OPEN";
    const res = await sendChannelPost(channelChat(), input.text, {
      replyTo: isOpen ? null : (signal.message_id ?? null),
      photo: input.photo ?? null,
    });
    await db
      .from("channel_signal_events")
      .update(
        res.ok
          ? { status: "sent", message_id: res.messageId ?? null }
          : { status: "failed", error: res.error ?? "failed" },
      )
      .eq("ticket", input.ticket)
      .eq("event_key", input.eventKey);
    if (closePhoto) await db.from("channel_signal_events")
      .update(res.ok ? { status: "sent", message_id: res.messageId ?? null } : { status: "failed", error: res.error ?? "failed" })
      .eq("ticket", input.ticket).eq("event_key", "CHART_CLOSE");
    if (res.ok && isOpen && res.messageId)
      await db.from("channel_signals").update({ message_id: res.messageId }).eq("ticket", input.ticket);
    return res.ok
      ? res.messageId
        ? { sent: true, messageId: res.messageId }
        : { sent: true }
      : { sent: false, reason: "telegram_failed" };
  } catch (e) {
    console.error("channel publish failed", input.ticket, input.eventKey, String(e).slice(0, 300));
    return { sent: false, reason: "error" };
  }
}

const rowToSignal = (r: any): ChannelSignal => ({
  ticket: Number(r.ticket),
  symbol: String(r.symbol),
  side: r.side === "BUY" ? "BUY" : "SELL",
  strategy: String(r.strategy ?? "swing"),
  entry: Number(r.entry),
  sl: r.sl == null ? null : Number(r.sl),
  tp: r.tp == null ? null : Number(r.tp),
});

/** Entry post for a broker-confirmed ticket (real fill price). Stored even while broadcasting is off. */
export async function broadcastOpen(
  db: Db,
  s: ChannelSignal & { lot?: number | null; slPts?: number | null },
  photo?: ChannelPhoto | null,
): Promise<PublishResult> {
  try {
    const { error } = await db.from("channel_signals").insert({
      ticket: s.ticket,
      symbol: s.symbol,
      side: s.side,
      strategy: s.strategy,
      lot: s.lot ?? null,
      entry: s.entry,
      sl: s.sl,
      current_sl: s.sl,
      tp: s.tp,
      sl_pts: s.slPts ?? null,
    });
    if (error && error.code !== "23505") return { sent: false, reason: "store_failed" };
    return await publishChannelEvent(db, { ticket: s.ticket, eventKey: "OPEN", text: openCaption(s), photo: photo ?? null });
  } catch (e) {
    console.error("channel open failed", s.ticket, String(e).slice(0, 300));
    return { sent: false, reason: "error" };
  }
}

/** Stop move confirmed by the broker: replies once at break-even, then only on +0.5R steps of locked profit. */
export async function broadcastStop(db: Db, ticket: number, newSl: number): Promise<PublishResult> {
  try {
    const { data: row } = await db.from("channel_signals").select("*").eq("ticket", ticket).single();
    if (!row || row.status === "closed") return { sent: false, reason: "not_open" };
    const s = rowToSignal(row);
    const up = stopUpdate(
      s,
      { secured: row.status === "secured", lastBroadcastR: Number(row.last_broadcast_r) || 0 },
      newSl,
    );
    if (!up) return { sent: false, reason: "below_step" };
    const res = await publishChannelEvent(db, {
      ticket,
      eventKey: up.key,
      text: stopCaption(s, newSl, up.key, up.lockedR),
    });
    if (res.sent)
      await db
        .from("channel_signals")
        .update({
          status: "secured",
          current_sl: newSl,
          last_broadcast_r: Math.max(0, up.lockedR),
          updated_at: new Date().toISOString(),
        })
        .eq("ticket", ticket);
    return res;
  } catch (e) {
    console.error("channel stop failed", ticket, String(e).slice(0, 300));
    return { sent: false, reason: "error" };
  }
}

/** Final broker-confirmed close: target, trailing win, secured break-even, real loss or manual. */
export async function broadcastClose(
  db: Db,
  ticket: number,
  close: { price: number; reason?: number | null; pnl?: number | null },
  photo?: ChannelPhoto | null,
): Promise<PublishResult> {
  try {
    const { data: row } = await db.from("channel_signals").select("*").eq("ticket", ticket).single();
    if (!row) return { sent: false, reason: "unknown_ticket" };
    const s = rowToSignal(row);
    const r = rAt(s, close.price);
    const kind = closeKind(close.reason, r);
    await db
      .from("channel_signals")
      .update({
        status: "closed",
        close_price: close.price,
        realized_pnl: close.pnl ?? null,
        r_multiple: r,
        close_kind: kind,
        closed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("ticket", ticket);
    return await publishChannelEvent(db, {
      ticket,
      eventKey: "CLOSE",
      text: closeCaption(s, close.price, kind),
      photo: photo ?? null,
    });
  } catch (e) {
    console.error("channel close failed", ticket, String(e).slice(0, 300));
    return { sent: false, reason: "error" };
  }
}

/**
 * Called after each broker account snapshot: announces new bot tickets, published stop steps and
 * broker-confirmed closes. It only reads trading data and never throws into the bridge.
 */
export async function observeChannel(db: Db, prev: any, next: any): Promise<void> {
  try {
    if (!next || next.connected === false || !Array.isArray(next.positions)) return;
    await flushChannelCloses(db);
    const { data: rows, error } = await db
      .from("channel_signals")
      .select("ticket,symbol,side,strategy,lot,entry,sl,current_sl,tp,status,last_broadcast_r,message_id")
      .neq("status", "closed");
    if (error) return;
    const tracked = (rows ?? []).map((r: any) => ({
      ...rowToSignal(r),
      lot: r.lot == null ? null : Number(r.lot),
      currentSl: r.current_sl == null ? null : Number(r.current_sl),
      secured: r.status === "secured",
      lastBroadcastR: Number(r.last_broadcast_r) || 0,
      posted: r.message_id != null,
    }));
    const plan = channelPlan(tracked, readPositions(prev?.positions), readPositions(next.positions), next.deals);
    if (plan.opens.length) {
      const ids = plan.opens.map((p) => p.ticket).join(",");
      // Only tickets the bot itself opened: an executed brain command must carry the same broker ticket.
      const { data: cmds } = await db
        .from("mt5_commands")
        .select("ticket,result")
        .eq("status", "executed")
        .in("action", ["BUY", "SELL"])
        .like("comment", "brain%")
        .or(`ticket.in.(${ids}),result->>ticket.in.(${ids})`);
      const bot = new Set((cmds ?? []).map((c: any) => Number(c.result?.ticket ?? c.ticket)));
      for (const p of plan.opens)
        if (bot.has(p.ticket)) {
          await prepareChannelOpen(db, {
            ticket: p.ticket,
            symbol: p.symbol,
            side: p.side,
            strategy: channelStrategy(p.comment),
            entry: p.entry,
            sl: p.sl,
            tp: p.tp,
            lot: p.lot,
            price: Number(next.positions.find((x: any) => Number(x.ticket) === p.ticket)?.price_current ?? next.positions.find((x: any) => Number(x.ticket) === p.ticket)?.price) || p.entry,
            profit: Number(next.positions.find((x: any) => Number(x.ticket) === p.ticket)?.profit) || 0,
          });
        }
    }
    for (const s of plan.stops) await broadcastStop(db, s.ticket, s.sl);
    for (const c of plan.closes) {
      if (c.price !== null) await prepareChannelClose(db, c.ticket, { price: c.price, reason: c.reason, pnl: c.pnl });
      else
        await db
          .from("channel_signals")
          .update({ status: "closed", realized_pnl: c.pnl, closed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq("ticket", c.ticket);
    }
  } catch (e) {
    console.error("channel observe failed", String(e).slice(0, 300));
  }
}

/** Persisted wait, checked on broker snapshots: no sleeping worker or trading delay. */
export async function prepareChannelOpen(
  db: Db,
  s: ChannelSignal & { lot?: number | null; price?: number; profit?: number },
  now = Date.now(),
): Promise<PublishResult> {
  try {
    const { data: control } = await db.from("mt5_control").select("channel_broadcast_enabled").eq("id", 1).single();
    if (!control?.channel_broadcast_enabled) return { sent: false, reason: "disabled" };
    const { error: stored } = await db.from("channel_signals").insert({
      ticket: s.ticket, symbol: s.symbol, side: s.side, strategy: s.strategy,
      lot: s.lot ?? null, entry: s.entry, sl: s.sl, current_sl: s.sl, tp: s.tp,
    });
    if (stored && stored.code !== "23505") return { sent: false, reason: "store_failed" };
    const { data: signal, error: readError } = await db.from("channel_signals").select("*").eq("ticket", s.ticket).single();
    if (readError || !signal) return { sent: false, reason: "store_failed" };
    if (signal.message_id) return { sent: false, reason: "duplicate" };
    const fallback = () => publishChannelEvent(db, { ticket: s.ticket, eventKey: "OPEN", text: openCaption(rowToSignal(signal)) });
    const key = `channel:${s.ticket}:open`;
    const { data: job, error: jobError } = await db.from("mt5_media_jobs").select("status,created_at,expires_at")
      .eq("event_key", key).single();
    if (jobError && jobError.code !== "PGRST116") return { sent: false, reason: "queue_failed" };
    if (job) {
      const age = now - Date.parse(job.created_at);
      if (["failed", "expired", "done"].includes(job.status) || !Number.isFinite(age) || age >= 15_000 ||
          Date.parse(job.expires_at) <= now) return fallback();
      return { sent: false, reason: "waiting_chart" };
    }
    const { data: settings } = await db.from("mt5_media_settings").select("capabilities,heartbeat_at").eq("id", 1).single();
    if (!settings?.capabilities?.renderer || now - Date.parse(settings.heartbeat_at ?? "") > 60_000 ||
        !Number.isFinite(Date.parse(settings?.heartbeat_at ?? ""))) return fallback();
    const { error } = await db.from("mt5_media_jobs").insert({
      event_key: key, event: "snapshot", symbol: s.symbol, ticket: s.ticket,
      created_at: new Date(now).toISOString(),
      context: { ...rowToSignal(signal), lot: signal.lot, price: s.price ?? s.entry,
        profit: s.profit ?? 0, channel_ticket: s.ticket, channel_event: "OPEN", sl_pts: Math.abs(s.entry - (s.sl ?? s.entry)),
        captured_at: new Date(now).toISOString().replace("T", " ").slice(0, 19) },
    });
    if (error && error.code !== "23505") return fallback();
    return { sent: false, reason: "waiting_chart" };
  } catch (e) {
    console.error("channel chart queue", String(e).slice(0, 200));
    return { sent: false, reason: "error" };
  }
}

/** Close waits only for media, never execution. Failed/unavailable charts fall back immediately. */
export async function prepareChannelClose(
  db: Db,
  ticket: number,
  close: { price: number; reason?: number | null; pnl?: number | null },
  now = Date.now(),
): Promise<PublishResult> {
  try {
    const { data: row, error } = await db.from("channel_signals").select("*").eq("ticket", ticket).single();
    if (error || !row) return { sent: false, reason: "unknown_ticket" };
    const s = rowToSignal(row);
    const r = rAt(s, close.price);
    const kind = closeKind(close.reason, r);
    const closedAt = row.closed_at ?? new Date(now).toISOString();
    const { error: stored } = await db.from("channel_signals").update({
      status: "closed", close_price: close.price, realized_pnl: close.pnl ?? null,
      r_multiple: r, close_kind: kind, closed_at: closedAt, updated_at: new Date(now).toISOString(),
    }).eq("ticket", ticket);
    if (stored) return { sent: false, reason: "store_failed" };
    const fallback = () => publishChannelEvent(db, { ticket, eventKey: "CLOSE", text: closeCaption(s, close.price, kind) });
    const { data: control } = await db.from("mt5_control").select("channel_broadcast_enabled").eq("id", 1).single();
    if (!control?.channel_broadcast_enabled || !row.message_id) return fallback();
    const key = `channel:${ticket}:close`;
    const { data: job, error: jobError } = await db.from("mt5_media_jobs").select("status,created_at,expires_at")
      .eq("event_key", key).single();
    if (jobError && jobError.code !== "PGRST116") return fallback();
    if (job) {
      const age = now - Date.parse(job.created_at);
      if (["failed", "expired", "done"].includes(job.status) || !Number.isFinite(age) || age >= 15_000 ||
          Date.parse(job.expires_at) <= now) return fallback();
      return { sent: false, reason: "waiting_chart" };
    }
    const { data: settings } = await db.from("mt5_media_settings").select("capabilities,heartbeat_at").eq("id", 1).single();
    const heartbeat = Date.parse(settings?.heartbeat_at ?? "");
    if (!settings?.capabilities?.renderer || !Number.isFinite(heartbeat) || now - heartbeat > 60_000) return fallback();
    const { error: queued } = await db.from("mt5_media_jobs").insert({
      event_key: key, event: "close", symbol: s.symbol, ticket,
      created_at: new Date(now).toISOString(),
      context: { ...s, lot: row.lot, sl_pts: Math.abs(s.entry - (s.sl ?? s.entry)),
        sl: row.current_sl ?? s.sl, price: close.price, profit: close.pnl ?? 0,
        channel_ticket: ticket, channel_event: "CLOSE", close_kind: kind,
        captured_at: closedAt.replace("T", " ").slice(0, 19) },
    });
    if (queued && queued.code !== "23505") return fallback();
    return { sent: false, reason: "waiting_chart" };
  } catch (e) {
    console.error("channel close chart queue", String(e).slice(0, 200));
    return broadcastClose(db, ticket, close);
  }
}

/** Closed tickets no longer appear in the open-position plan, so reconcile their persisted media waits. */
async function flushChannelCloses(db: Db): Promise<void> {
  const { data: jobs, error } = await db.from("mt5_media_jobs").select("id,ticket,status,context")
    .like("event_key", "channel:%:close").in("status", ["pending", "leased", "failed", "expired"])
    .or("result.is.null,result.neq.close text handled").order("created_at").limit(20);
  if (error) return;
  for (const job of jobs ?? []) {
    const price = Number(job.context?.price);
    if (!(price > 0)) continue;
    const reason = job.context?.close_kind === "tp" ? 5 : ["sl", "be", "trail"].includes(job.context?.close_kind) ? 4 : null;
    const result = await prepareChannelClose(db, Number(job.ticket), { price, reason, pnl: job.context?.profit });
    if (result.sent || ["duplicate", "disabled", "no_entry_post"].includes(result.reason ?? ""))
      await db.from("mt5_media_jobs").update({ result: "close text handled" }).eq("id", job.id);
  }
}

export async function deliverChannelChart(db: Db, ticket: number, photo: Blob, event: "OPEN" | "CLOSE" = "OPEN"): Promise<PublishResult> {
  const { data: row, error } = await db.from("channel_signals").select("*").eq("ticket", ticket).single();
  if (error || !row) return { sent: false, reason: "unknown_ticket" };
  if (event === "CLOSE") {
    const price = Number(row.close_price);
    if (!(price > 0) || row.status !== "closed") return { sent: false, reason: "unconfirmed_close" };
    if (!row.message_id) return { sent: false, reason: "no_entry_post" };
    const text = closeCaption(rowToSignal(row), price, row.close_kind);
    const result = await publishChannelEvent(db, { ticket, eventKey: "CLOSE", photo, text });
    if (result.sent) return result;
    // A timeout text won CLOSE; a late chart gets its own idempotent threaded claim.
    if (result.reason === "duplicate") {
      const { data: prior } = await db.from("channel_signal_events").select("status")
        .eq("ticket", ticket).eq("event_key", "CLOSE").single();
      if (prior?.status === "sent") return publishChannelEvent(db, { ticket, eventKey: "CHART_CLOSE", photo, text });
    }
    return result;
  }
  // OPEN is the same durable claim for the photo and timeout text: only one can win.
  if (!row.message_id) {
    const result = await publishChannelEvent(db, {
      ticket, eventKey: "OPEN", photo, text: openCaption(rowToSignal(row)),
    });
    if (result.sent) await db.from("channel_signal_events").insert({
      ticket, event_key: "CHART_OPEN", status: "sent", message_id: result.messageId ?? null,
    });
    return result;
  }
  return publishChannelEvent(db, { ticket, eventKey: "CHART_OPEN", photo,
    text: "📸 <b>@FXDIAB</b> · شارت الصفقة المؤكدة\nالصورة للتوضيح؛ مستويات التنفيذ من الوسيط، وقد تتغير بعد التصوير." });
}

/** Owner-only preview: the same texts sent to a private chat as a thread, without touching the channel or its records. */
export async function channelPreview(chat: number | string, photo?: ChannelPhoto | null): Promise<boolean> {
  const s: ChannelSignal = {
    ticket: 12662527,
    symbol: "XAUUSD",
    side: "SELL",
    strategy: "swing",
    entry: 3705.46,
    sl: 3730.86,
    tp: 3603.86,
  };
  const tag = (t: string) => `🧪 <i>معاينة خاصة — لم تُنشر بالقناة</i>\n${t}`;
  const first = await sendChannelPost(chat, tag(openCaption(s)), { photo: photo ?? null });
  if (!first.ok) return false;
  const replyTo = first.messageId ?? null;
  const posts = [
    stopCaption(s, 3705.46, "BE", 0),
    stopCaption(s, 3671.55, "TRAIL_2", rAt(s, 3671.55) ?? 0),
    closeCaption(s, 3671.55, "trail"),
  ];
  let ok = true;
  for (const p of posts) ok = (await sendChannelPost(chat, tag(p), { replyTo })).ok && ok;
  return ok;
}
