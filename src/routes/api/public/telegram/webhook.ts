import { createFileRoute } from "@tanstack/react-router";
import { createHash, timingSafeEqual } from "crypto";
import { parseBrokerCandles } from "@/lib/broker-candles";
import { BRAND, LINE as L, html } from "@/lib/brand";

function syncEnv() {
  const g = (globalThis as unknown as { __env__?: Record<string, unknown> }).__env__;
  if (g && typeof g === "object" && typeof process !== "undefined") {
    for (const [k, v] of Object.entries(g)) {
      if (typeof v === "string" && process.env[k] === undefined) {
        process.env[k] = v;
      }
    }
  }
}

function eq(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const Route = createFileRoute("/api/public/telegram/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        syncEnv();
        const key = process.env["TELEGRAM_BOT_TOKEN"] ?? process.env["TELEGRAM_API_KEY"];
        if (!key) return new Response("not configured", { status: 500 });
        const expected = createHash("sha256").update(`telegram-webhook:${key}`).digest("base64url");
        if (!eq(request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "", expected))
          return new Response("Unauthorized", { status: 401 });
        const u = await request.json();
        try {
          await handle(u);
        } catch (e) {
          console.error("tg webhook", e);
        }
        return Response.json({ ok: true });
      },
    },
  },
});

async function handle(u: any) {
  const T = await import("@/lib/telegram.server");
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const msg = u.message,
    cb = u.callback_query;
  const chatId: number | undefined = msg?.chat?.id ?? cb?.message?.chat?.id;
  const fromId: number | undefined = msg?.from?.id ?? cb?.from?.id;
  if (!chatId || !fromId) return;
  const { data: adm } = await db
    .from("telegram_admins")
    .select("user_id")
    .eq("chat_id", fromId)
    .maybeSingle();

  // Owner only (user rule): everyone else is blocked; they get one notice per hour and nothing else.
    // Owner only (user rule): everyone else is blocked; they get one notice per hour and nothing else.
  if (!adm) {
    const { data: first } = await db.rpc("mt5_rate_hit", {
      p_bucket: `tgblock:${fromId}`,
      p_max: 1,
      p_window_sec: 3600,
    });
    if (first)
      await T.tg("sendMessage", {
        chat_id: chatId,
        text: "◆ <b>MT5 X DIAB</b>\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n🔒 هذا النظام خاص ومغلق، ومخصّص لإدارة منظومة X DIAB فقط.\n\n📢 إذا حابب تتابع أخبار المشروع وإشارات التداول، انضم لقناتنا الرسمية على تلغرام:\n@FXDIAB",
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: {
          inline_keyboard: [
            [{ text: "📢 الانضمام إلى قناة FXDIAB", url: "https://t.me/FXDIAB" }],
          ],
        },
      });
    return;
  }


  const M = await import("@/lib/mt5-telegram.server");
  const show = async (v: { text: string; kb: any; parse_mode?: "HTML" }) => {
    const format = v.parse_mode ? { parse_mode: v.parse_mode } : {};
    if (cb) {
      const r = await T.tg("editMessageText", {
        chat_id: chatId,
        message_id: cb.message.message_id,
        text: v.text,
        ...format,
        reply_markup: { inline_keyboard: v.kb },
      });
      if (r.ok || String(r.description ?? "").includes("not modified")) return;
    }
    await T.tg("sendMessage", {
      chat_id: chatId,
      text: v.text,
      ...format,
      reply_markup: { inline_keyboard: v.kb },
    });
  };

  const raw: string = (msg?.text ?? "")
    .trim()
    .replace(/[٠-٩]/g, (c: string) => String("٠١٢٣٤٥٦٧٨٩".indexOf(c)));
  if (msg) {
    if (/^\/p8report(?:@[A-Za-z0-9_]+)?$/i.test(raw)) {
      const { p8Report } = await import("@/lib/p8-monitor.server");
      await T.tg("sendMessage", { chat_id: chatId, text: await p8Report(db) });
      return;
    }
    // Persistent bottom button: one tap = quick system health check.
    const kbd = { keyboard: [[{ text: CHECK_BTN }]], resize_keyboard: true, is_persistent: true };
    await T.tg("sendMessage", { chat_id: chatId, text: await healthText(db), parse_mode: "HTML", reply_markup: kbd });
    if (raw.includes("فحص النظام")) return;
    return show(await M.mt5Panel());
  }

  // Answer the button immediately so Telegram stops the loading spinner.
  await T.tg("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => null);
  const d: string = cb?.data ?? "mt5";
  let view;
  try {
    view =
      d === "mt5:health"
        ? {
            text: await healthText(db),
            parse_mode: "HTML" as const,
            kb: [
              [
                { text: "🔄 تحديث", style: "primary", callback_data: "mt5:health" },
                { text: "🏠 اللوحة", callback_data: "mt5" },
              ],
            ],
          }
        : d.startsWith("mt5:")
          ? await M.mt5Action(d.slice(4), fromId)
          : await M.mt5Panel();
  } catch (e) {
    view = await M.mt5Panel(`⚠️ صار خطأ: ${(e as Error).message}`);
  }
  return show(view);
}

const CHECK_BTN = "📡 فحص النظام";

async function healthText(db: any): Promise<string> {
  const { tradingState } = await import("@/lib/trading-session.server");
  const session = await tradingState(db);
  const silver = await tradingState(db, "XAGUSD");
  const day0 = new Date();
  day0.setUTCHours(0, 0, 0, 0);
  const [{ data: st }, { data: c }, { data: sig }, { data: today }] = await Promise.all([
    db.from("mt5_status").select("updated_at,payload").eq("id", 1).maybeSingle(),
    db
      .from("mt5_control")
      .select("emergency_stop,gold_enabled,brain_mode")
      .eq("id", 1)
      .maybeSingle(),
    db
      .from("brain_signals")
      .select("side,type,created_at")
      .eq("symbol", "XAUUSD")
      .in("type", ["fvg", "ob"])
      .gte("created_at", session.started ?? new Date().toISOString())
      .order("created_at", { ascending: false })
      .limit(1),
    db
      .from("brain_signals")
      .select("id")
      .eq("symbol", "XAUUSD")
      .gte(
        "created_at",
        new Date(
          Math.max(day0.getTime(), Date.parse(session.started ?? new Date().toISOString())),
        ).toISOString(),
      ),
  ]);
  const p = (st?.payload ?? {}) as any;
  const age = st?.updated_at ? Math.round((Date.now() - Date.parse(st.updated_at)) / 1000) : null;
  const live = age != null && age < 60 && p.connected !== false;
  const cAge = p.candles_at ? Math.round((Date.now() - Number(p.candles_at)) / 1000) : null;
  const pos = Array.isArray(p.positions)
    ? p.positions.filter((x: any) =>
        String(x.symbol ?? "")
          .toUpperCase()
          .startsWith("XAU"),
      ).length
    : 0;
  const frames = (["5m", "15m", "1h", "4h"] as const)
    .map(
      (f) =>
        `${f === "4h" ? "4H" : f === "1h" ? "1H" : f === "5m" ? "5M" : "15M"} ${parseBrokerCandles(p, f, Date.now(), 180_000) ? "✅" : "⚠️"}`,
    )
    .join(" · ");
  const mode = c?.emergency_stop
    ? "⏸️ متوقف (طوارئ)"
    : c?.brain_mode === "live"
      ? "🟢 تداول حي"
      : c?.brain_mode === "off"
        ? "⏸️ مطفي"
        : "👁️ مراقبة بس";
  const last = sig?.[0];
  const lastLine = last
    ? `${last.side === "long" ? "🟢 شراء" : "🔴 بيع"} · ${last.type === "fvg" ? "FVG" : "Order Block"} · قبل ${Math.round((Date.now() - Date.parse(last.created_at)) / 60000)} د`
    : "لا إشارات بعد";
  const spread = typeof p.spread === "number" ? p.spread : null;
  const ready = (x: { blockers: string[]; statusText: string }) =>
    x.blockers.length ? x.blockers.map((b) => `⛔ ${html(b)}`).join("\n") : `🟢 ${html(x.statusText)}`;
  return [
    `${BRAND} ┃ 📡 فحص النظام`,
    L,
    live
      ? `🟢 MT5 متصل · قبل <code>${age}</code> ث`
      : `🚨 MT5 فاصل${age != null ? ` · آخر نبض قبل <code>${age}</code> ث` : ""}`,
    cAge != null && cAge < 180 ? `🕯️ الشموع واصلة · قبل <code>${cAge}</code> ث` : "⚠️ الشموع غير واصلة",
    `📊 ${frames}`,
    `🧠 العقل: <b>${mode}</b>`,
    L,
    `🥇 <b>الذهب</b> · سبريد <code>${spread != null ? spread.toFixed(2) : "—"}</code>`,
    ready(session),
    `🥈 <b>الفضة</b>`,
    ready(silver),
    L,
    `📅 إشارات الذهب اليوم <code>${today?.length ?? 0}</code> · 📂 مفتوح <code>${pos}</code>`,
    `💼 الرصيد <code>${p.balance != null ? Number(p.balance).toFixed(2) + "$" : "—"}</code>`,
    `⚡ آخر إشارة: ${lastLine}`,
  ].join("\n");
}
