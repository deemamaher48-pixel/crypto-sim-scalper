import { bridgeDb } from "@/lib/mt5-bridge.server";
import { MEDIA_EVENTS } from "@/lib/mt5-media";

export async function requestChart(symbol: "XAUUSD" | "XAGUSD", eventKey = crypto.randomUUID()) {
  const db = await bridgeDb();
  const { data: st, error: se } = await db
    .from("mt5_status")
    .select("updated_at,payload")
    .eq("id", 1)
    .maybeSingle();
  if (
    se ||
    !st ||
    Date.now() - Date.parse(st.updated_at) > 60_000 ||
    st.payload?.connected === false
  )
    throw new Error("MT5 غير متصل — ما انطلبت لقطة قديمة");
  const { data: settings } = await db
    .from("mt5_media_settings")
    .select("capabilities,heartbeat_at")
    .eq("id", 1)
    .single();
  if (
    !settings?.capabilities?.renderer ||
    !settings.heartbeat_at ||
    Date.now() - Date.parse(settings.heartbeat_at) > 60_000
  )
    throw new Error("التصوير مو جاهز بعد — حدّثي الريلي وجهّزي الوسائط من الأزرار");
  const { error } = await db
    .from("mt5_media_jobs")
    .insert({
      event_key: `snapshot:${eventKey}`,
      event: "snapshot",
      symbol,
      context: { captured_at: new Date().toISOString().replace("T", " ").slice(0, 19) },
    });
  if (error && error.code !== "23505") throw new Error("تعذّر حفظ طلب الصورة");
}

export async function mediaPanel(
  note?: string,
): Promise<{
  text: string;
  parse_mode: "HTML";
  kb: { text: string; callback_data: string; style?: "primary" | "success" | "danger" }[][];
}> {
  const db = await bridgeDb();
  const [{ data: s, error }, { data: jobs }] = await Promise.all([
    db.from("mt5_media_settings").select("*").eq("id", 1).single(),
    db
      .from("mt5_media_jobs")
      .select("event,symbol,status,result,created_at")
      .order("created_at", { ascending: false })
      .limit(5),
  ]);
  if (error || !s) throw new Error("تعذّر قراءة مركز الوسائط");
  const live = s.heartbeat_at && Date.now() - Date.parse(s.heartbeat_at) < 60_000;
  const cap = s.capabilities ?? {};
  const esc = (v: unknown) =>
    String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  const status: Record<string, string> = {
    pending: "⏳ بالانتظار",
    leased: "🎬 تجهيز",
    done: "✅ أُرسل",
    failed: "❌ تعذّر",
    expired: "⌛ انتهى",
  };
  return {
    parse_mode: "HTML" as const,
    text: [
      "🎬 <b>MT5 X DIAB ┃ مركز الوسائط</b>",
      "━━━━━━━━━━━━━━",
      `التوثيق التلقائي: <b>${s.enabled ? "🟢 مفعّل" : "⏸ متوقف"}</b>`,
      `📸 صور وبطاقات: ${live && cap.renderer ? "🟢 جاهزة" : "⚠️ بحاجة تجهيز الريلي"}`,
      `🎞 فيديو: ${live && cap.video ? "🟢 جاهز" : "⚠️ بحاجة تجهيز الوسائط"} · ${s.video_enabled ? "مفعّل" : "متوقف"}`,
      `🔊 صوت الفيديو: ${s.audio_enabled ? "مفعّل" : "صامت"}`,
      `🖥 لقطة MT5 الأصلية: ${live && cap.ea_capture ? "🟢 جاهزة" : "⚠️ بحاجة تحديث الإكسبرت"}`,
      "━━━━━━━━━━━━━━",
      "<b>آخر التوثيقات</b>",
      ...(jobs?.length
        ? jobs.map(
            (j: any) =>
              `${j.symbol === "XAUUSD" ? "🥇" : "🥈"} ${MEDIA_EVENTS[j.event] ?? "صورة"} · ${status[j.status] ?? j.status}${j.result ? `\n<i>${esc(j.result).slice(0, 160)}</i>` : ""}`,
          )
        : ["لا يوجد توثيق بعد"]),
      ...(note ? ["━━━━━━━━━━━━━━", esc(note)] : []),
    ].join("\n"),
    kb: [
      [
        { text: "📸 الذهب", style: "primary", callback_data: "mt5:shot:XAUUSD" },
        { text: "📸 الفضة", style: "primary", callback_data: "mt5:shot:XAGUSD" },
      ],
      [
        {
          text: s.enabled ? "⏸ إيقاف التوثيق" : "▶ تفعيل التوثيق",
          callback_data: `mt5:mediaon:${s.enabled ? "0" : "1"}`,
        },
      ],
      [
        {
          text: s.video_enabled ? "🎞 إيقاف الفيديو" : "🎞 تفعيل الفيديو",
          callback_data: `mt5:mediavideo:${s.video_enabled ? "0" : "1"}`,
        },
        {
          text: s.audio_enabled ? "🔇 كتم الصوت" : "🔊 تفعيل الصوت",
          callback_data: `mt5:mediaaudio:${s.audio_enabled ? "0" : "1"}`,
        },
      ],
      [{ text: "🧰 تجهيز الوسائط", style: "primary", callback_data: "mt5:vpsrun:MEDIA_SETUP" }],
      [
        { text: "🔄 تحديث الريلي", callback_data: "mt5:vpsask:UPDATE_RELAY" },
        { text: "🔄 تحديث الإكسبرت", callback_data: "mt5:vpsask:UPDATE_EA" },
      ],
      [
        { text: "🔄 تحديث", callback_data: "mt5:media" },
        { text: "🏠 اللوحة", callback_data: "mt5" },
      ],
    ],
  };
}
