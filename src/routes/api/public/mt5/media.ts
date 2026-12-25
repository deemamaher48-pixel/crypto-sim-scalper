import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { bridgeDb, verifyBridge, rateLimit } from "@/lib/mt5-bridge.server";
import {
  MediaEvent,
  ownsMediaTicket,
  validMediaBytes,
  MEDIA_LIMIT,
  PHOTO_LIMIT,
  mediaCaption,
  mediaEventKey,
} from "@/lib/mt5-media";

const Heartbeat = z
  .object({
    op: z.literal("heartbeat"),
    capabilities: z
      .object({
        renderer: z.boolean(),
        video: z.boolean(),
        ea_capture: z.boolean(),
        version: z.string().max(20),
      })
      .strict(),
  })
  .strict();
const Complete = z
  .object({
    op: z.literal("complete"),
    id: z.string().uuid(),
    success: z.boolean(),
    output: z.string().max(500),
  })
  .strict();

export const Route = createFileRoute("/api/public/mt5/media")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = await verifyBridge(request);
        if (denied) return denied;
        const limited = await rateLimit(request, "media-poll", 20, 60);
        if (limited) return limited;
        const db = await bridgeDb(),
          now = new Date().toISOString();
        const { data: settings, error: se } = await db
          .from("mt5_media_settings")
          .select("*")
          .eq("id", 1)
          .single();
        if (se) return Response.json({ error: "settings_failed" }, { status: 500 });
        await db
          .from("mt5_media_jobs")
          .update({ status: "expired", result: "انتهت مهلة التوثيق" })
          .in("status", ["pending", "leased"])
          .lte("expires_at", now);
        const { data: pending, error } = await db
          .from("mt5_media_jobs")
          .select("*")
          .eq("status", "pending")
          .gt("expires_at", now)
          .order("created_at")
          .limit(3);
        if (error) return Response.json({ error: "queue_failed" }, { status: 500 });
        const jobs = [];
        for (const j of pending ?? []) {
          const { data: leased, error: le } = await db
            .from("mt5_media_jobs")
            .update({ status: "leased", leased_at: now })
            .eq("id", j.id)
            .eq("status", "pending")
            .select("id");
          if (!le && leased?.length) jobs.push(j);
        }
        return Response.json({ settings, jobs });
      },
      POST: async ({ request }) => {
        const denied = await verifyBridge(request);
        if (denied) return denied;
        const limited = await rateLimit(request, "media-write", 30, 60);
        if (limited) return limited;
        if (Number(request.headers.get("content-length") ?? 0) > MEDIA_LIMIT * 2)
          return Response.json({ error: "too_large" }, { status: 413 });
        const db = await bridgeDb();
        if (request.headers.get("content-type")?.startsWith("multipart/form-data"))
          return deliver(request, db);
        const body = await request.json().catch(() => null);
        const hb = Heartbeat.safeParse(body);
        if (hb.success) {
          const { error } = await db
            .from("mt5_media_settings")
            .update({ capabilities: hb.data.capabilities, heartbeat_at: new Date().toISOString() })
            .eq("id", 1);
          return Response.json({ ok: !error }, { status: error ? 500 : 200 });
        }
        const done = Complete.safeParse(body);
        if (done.success) {
          const r = done.data;
          // A channel upload records completion itself (no owner delivery rows).
          const { data: channelJob } = await db.from("mt5_media_jobs")
            .select("status,context").eq("id", r.id).single();
          if (channelJob?.context?.channel_ticket && channelJob.status === "done")
            return Response.json({ ok: true });
          if (r.success) {
            const { data: deliveries, error: de } = await db
              .from("mt5_media_deliveries")
              .select("status")
              .eq("job_id", r.id)
              .limit(20);
            if (de || !deliveries?.length || deliveries.some((d: any) => d.status !== "sent"))
              return Response.json({ error: "delivery_not_confirmed" }, { status: 409 });
          }
          const { error } = await db
            .from("mt5_media_jobs")
            .update({
              status: r.success ? "done" : "failed",
              result: r.output,
              completed_at: new Date().toISOString(),
            })
            .eq("id", r.id)
            .eq("status", "leased");
          return Response.json({ ok: !error }, { status: error ? 500 : 200 });
        }
        const parsed = MediaEvent.safeParse(body);
        if (!parsed.success) return Response.json({ error: "invalid_event" }, { status: 400 });
        const e = parsed.data;
        // Late/out-of-order broker results are retried by the independent media outbox.
        if (Math.abs(Date.now() / 1000 - e.time) > 1800)
          return Response.json({ error: "expired_event" }, { status: 410 });
        const { data: candidates, error: ce } = await db
          .from("mt5_commands")
          .select("id,status,action,comment,symbol,result,lot,sl,tp")
          .eq("symbol", e.symbol)
          .in("action", ["BUY", "SELL"])
          .eq("status", "executed")
          .like("comment", "brain%")
          .eq("result->>ticket", String(e.ticket))
          .order("created_at", { ascending: false })
          .limit(2);
        if (ce) return Response.json({ error: "ownership_failed" }, { status: 500 });
        const command = (candidates ?? []).find((c: any) => ownsMediaTicket(c, e.ticket, e.symbol));
        if (!command) return Response.json({ error: "unconfirmed_ticket" }, { status: 409 });
        const { data: settings } = await db
          .from("mt5_media_settings")
          .select("enabled")
          .eq("id", 1)
          .single();
        if (!settings?.enabled) return Response.json({ ok: true, skipped: true });
        const [{ data: signal }, { data: status }] = await Promise.all([
          db
            .from("brain_signals")
            .select("strategy,why,entry,stop,target")
            .eq("command_id", command.id)
            .maybeSingle(),
          db.from("mt5_status").select("payload").eq("id", 1).maybeSingle(),
        ]);
        const p = (status?.payload?.positions ?? []).find(
          (x: any) => Number(x.ticket) === e.ticket,
        );
        const context = {
          strategy: signal?.strategy ?? "swing",
          why: signal?.why ?? "",
          side: command.action,
          lot: e.volume,
          entry: command.result?.price ?? signal?.entry,
          sl: p?.sl ?? signal?.stop ?? command.sl,
          tp: p?.tp ?? signal?.target ?? command.tp,
          price: e.price,
          profit: e.profit,
          captured_at: new Date(e.time * 1000).toISOString().replace("T", " ").slice(0, 19),
        };
        const { error } = await db
          .from("mt5_media_jobs")
          .insert({
            event_key: mediaEventKey(command.id, e.event),
            event: e.event,
            symbol: e.symbol,
            ticket: e.ticket,
            context,
          });
        if (error && error.code !== "23505")
          return Response.json({ error: "save_failed" }, { status: 500 });
        return Response.json({ ok: true });
      },
    },
  },
});

async function deliver(request: Request, db: Awaited<ReturnType<typeof bridgeDb>>) {
  const form = await request.formData().catch(() => null);
  if (!form) return Response.json({ error: "invalid_form" }, { status: 400 });
  const id = form.get("id");
  if (!z.string().uuid().safeParse(id).success)
    return Response.json({ error: "invalid_job" }, { status: 400 });
  const chart = form.get("chart"),
    video = form.get("video");
  if (
    !(chart instanceof File) ||
    chart.size > PHOTO_LIMIT ||
    (video instanceof File && video.size > MEDIA_LIMIT)
  )
    return Response.json({ error: "invalid_file" }, { status: 400 });
  if (
    !validMediaBytes(new Uint8Array(await chart.arrayBuffer()), "chart") ||
    (video instanceof File && !validMediaBytes(new Uint8Array(await video.arrayBuffer()), "video"))
  )
    return Response.json({ error: "invalid_format" }, { status: 400 });
  const { data: job, error } = await db.from("mt5_media_jobs").select("*").eq("id", id).single();
  if (error || !job || job.status !== "leased" || Date.parse(job.expires_at) <= Date.now())
    return Response.json({ error: "inactive_job" }, { status: 410 });
  // Channel-only job: primary photo+entry caption, or a reply after a text fallback; never owners.
  if (job.context?.channel_ticket && Number(job.context.channel_ticket) === Number(job.ticket)) {
    const { deliverChannelChart } = await import("@/lib/channel-broadcast.server");
    const result = await deliverChannelChart(db, Number(job.ticket), chart, job.context.channel_event === "CLOSE" || job.event === "close" ? "CLOSE" : "OPEN");
    const done = result.sent || result.reason === "duplicate" || result.reason === "disabled" || result.reason === "no_entry_post";
    if (done) await db.from("mt5_media_jobs").update({ status: "done", result: "channel chart handled",
      completed_at: new Date().toISOString() }).eq("id", id).eq("status", "leased");
    return Response.json({ ok: done }, { status: done ? 200 : 422 });
  }
  const { data: settings } = await db
    .from("mt5_media_settings")
    .select("enabled,video_enabled")
    .eq("id", 1)
    .single();
  if (job.event !== "snapshot" && !settings?.enabled)
    return Response.json({ ok: true, skipped: true });
  const { data: owners, error: oe } = await db.from("telegram_admins").select("chat_id").limit(20);
  if (oe || !owners?.length) return Response.json({ error: "no_owner" }, { status: 503 });
  const { tgMultipart } = await import("@/lib/telegram.server");
  let failed = false;
  for (const owner of owners) {
    // Reserve before sending. A network timeout is UNKNOWN, never blindly resent.
    const { error: reserve } = await db
      .from("mt5_media_deliveries")
      .insert({ job_id: id, kind: "chart", chat_id: owner.chat_id });
    if (reserve) {
      if (reserve.code !== "23505") {
        failed = true;
        continue;
      }
      const { data: previous } = await db
        .from("mt5_media_deliveries")
        .select("status")
        .eq("job_id", id)
        .eq("kind", "chart")
        .eq("chat_id", owner.chat_id)
        .single();
      if (previous?.status !== "sent") failed = true;
      continue;
    }
    try {
      const payload = new FormData();
      payload.set("chat_id", String(owner.chat_id));
      const caption = mediaCaption(job);
      let method = "sendPhoto";
      if (video instanceof File && settings?.video_enabled) {
        method = "sendMediaGroup";
        payload.set(
          "media",
          JSON.stringify([
            { type: "photo", media: "attach://chart", caption, parse_mode: "HTML" },
            { type: "video", media: "attach://video", supports_streaming: true },
          ]),
        );
        payload.set("chart", chart, "chart.png");
        payload.set("video", video, "trade.mp4");
      } else {
        payload.set("photo", chart, "chart.png");
        payload.set("caption", caption);
        payload.set("parse_mode", "HTML");
      }
      const result = await tgMultipart(method, payload);
      const messageId = Array.isArray(result.result)
        ? result.result[0]?.message_id
        : result.result?.message_id;
      const { error: saved } = await db
        .from("mt5_media_deliveries")
        .update({ status: "sent", message_id: messageId ?? null })
        .eq("job_id", id)
        .eq("kind", "chart")
        .eq("chat_id", owner.chat_id);
      if (saved) failed = true;
    } catch (e) {
      failed = true;
      await db
        .from("mt5_media_deliveries")
        .update({ status: "unknown", error: String(e).slice(0, 400) })
        .eq("job_id", id)
        .eq("kind", "chart")
        .eq("chat_id", owner.chat_id);
    }
  }
  return Response.json(
    { ok: !failed, error: failed ? "delivery_failed_or_unknown_check_panel" : null },
    { status: failed ? 422 : 200 },
  );
}
