import { quotaStart } from "@/lib/trading-session";
import { telegramWeekly } from "@/lib/telegram-weekly";
import { missedPnl } from "@/lib/telegram-missed";
// Telegram owner panel (metals, SMC): queues commands into mt5_commands; the brain manages its own lot and stops.
import { SYMBOL_LABEL, BOT_SYMBOLS, enabledField, symbolOf } from "@/lib/symbol-config";
import {
  parseGoldSwitch,
  parseMomentumSwitch,
  parseNewsSwitch,
  parseScalpSwitch,
  parseSilverSwitch,
} from "@/lib/mt5-telegram-controls";
import { SCALP } from "@/lib/brain/scalp";
import { MOMENTUM } from "@/lib/brain/momentum";
import { HTF } from "@/lib/brain/htf";
import { tradingState } from "@/lib/trading-session.server";
import { VPS_NEEDS_CONFIRM, VPS_TASK_AR, isVpsTask, type VpsTask } from "@/lib/vps-tasks";
import { mediaPanel, requestChart } from "@/lib/mt5-media.server";

type Kb = { text: string; callback_data: string; style?: "success" | "danger" | "primary" }[][];
type Panel = { text: string; kb: Kb; parse_mode?: "HTML" };
async function db() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as unknown as { from: (t: string) => any };
}

const STATUS_AR: Record<string, string> = {
  pending: "⏳ بالانتظار",
  leased: "📡 عم يتنفذ",
  executed: "✅ تنفّذ",
  failed: "❌ فشل",
  unknown: "❔ بدون رد",
  cancelled: "🚫 ملغي",
};
const ACT_AR: Record<string, string> = {
  BUY: "🟢 شراء",
  SELL: "🔴 بيع",
  CLOSE: "❌ إغلاق",
  CLOSE_PARTIAL: "✂️ إغلاق جزئي",
  BREAKEVEN: "🔒 تأمين",
};
const back = [{ text: "🏠 رجوع للوحة", callback_data: "mt5" }];
const LINE = "━━━━━━━━━━━━━━";

async function control() {
  const { data, error } = await (await db()).from("mt5_control").select("*").eq("id", 1).single();
  if (error || !data) throw new Error("تعذّر قراءة إعدادات الحساب");
  return data as {
    emergency_stop: boolean;
    brain_mode: string;
    gold_enabled: boolean;
    silver_enabled: boolean;
    scalp_enabled: boolean;
    momentum_enabled: boolean;
    nas_enabled: boolean;
  };
}

const TYPE_AR: Record<string, string> = { fvg: "🕳️ FVG", ob: "🧱 Order Block" };
const dam = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    timeZone: "Asia/Damascus",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

const sign = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(2)}$`;
const html = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const metalPositions = (p: any): any[] =>
  (Array.isArray(p.positions) ? p.positions : []).filter((x: any) => symbolOf(x.symbol) != null);

export async function mt5Panel(note?: string): Promise<Panel> {
  const d = await db(),
    session = await tradingState(d);
  const c = session.c,
    p = session.p;
  const day0 = new Date();
  day0.setUTCHours(0, 0, 0, 0);
  const start = quotaStart(c, day0.getTime(), session.started ?? new Date().toISOString());
  const counts = await Promise.all(
    BOT_SYMBOLS.map((symbol) =>
      d
        .from("mt5_commands")
        .select("id", { count: "exact", head: true })
        .eq("symbol", symbol)
        .in("action", ["BUY", "SELL"])
        .eq("status", "executed")
        .like("comment", "brain%")
        .not("comment", "like", "brain scalp%")
        .not("comment", "like", "brain mom%")
        .gte("created_at", start),
    ),
  );
  const { count: scalpCount, error: scErr } = await d
    .from("mt5_commands")
    .select("id", { count: "exact", head: true })
    .in("action", ["BUY", "SELL"])
    .eq("status", "executed")
    .like("comment", "brain scalp%")
    .gte("created_at", start);
  if (scErr) throw new Error("تعذّر قراءة صفقات السكالب المؤكدة");
  const { count: momCount, error: moErr } = await d
    .from("mt5_commands")
    .select("id", { count: "exact", head: true })
    .in("action", ["BUY", "SELL"])
    .eq("status", "executed")
    .like("comment", "brain mom%")
    .gte("created_at", start);
  if (moErr) throw new Error("تعذّر قراءة صفقات الانفجار المؤكدة");
  if (counts.some((r) => r.error)) throw new Error("تعذّر قراءة صفقات اليوم المؤكدة");
  const goldCount = counts[0]?.count ?? 0,
    silverCount = counts[1]?.count ?? 0;
  const pos = metalPositions(p);
  const mode = c.emergency_stop
    ? "⏸ متوقف"
    : c.brain_mode === "live"
      ? "🟢 تداول حي"
      : c.brain_mode === "off"
        ? "⏸ مطفي"
        : "👁 مراقبة";
  const age = session.st?.updated_at ? Date.now() - Date.parse(session.st.updated_at) : Infinity;
  const online = age < 60_000 && p.connected !== false;
  const bal = p.balance == null ? "—" : `${Number(p.balance).toFixed(2)}$`;
  const floating = pos.reduce((n: number, x: any) => n + Number(x.profit ?? 0), 0);
  const scalpMax = SCALP.maxPerDay * 2,
    momMax = MOMENTUM.maxPerDay * 2;
  const pnlDot = (v: number) => (v > 0 ? "🟢" : v < 0 ? "🔴" : "⚪️");
  const startBal = Number(c.starting_balance ?? 0);
  const pct = (v: number) =>
    startBal > 0 ? ` (${v >= 0 ? "+" : ""}${((v / startBal) * 100).toFixed(1)}%)` : "";
  const mz = missedPnl(Date.now());
  const today = +(session.bot.all.todayPnl + mz.today).toFixed(2),
    week = session.bot.all.weekPnl;
  const weekly = telegramWeekly(week, Date.now());
  weekly.total = +(weekly.total + mz.week).toFixed(2);
  const monthT = +(session.bot.all.monthPnl + mz.month).toFixed(2),
    totalT = +(session.bot.all.totalPnl + mz.total).toFixed(2);
  const onOff = (on: boolean) => (on ? "🟢" : "⏸");
  const text = [
    "✦ 🧠 <b>MT5 X DIAB</b> ✦",
    `<b>${mode}</b> ┃ ${online ? "🟢 متصل" : "🔴 غير متصل"}`,
    LINE,
    `💼 الرصيد  <b>${bal}</b>`,
    `${pnlDot(today)} ربح اليوم    <b>${sign(today)}</b>${pct(today)}`,
    `${pnlDot(weekly.total)} ربح الأسبوع  <b>${sign(weekly.total)}</b>${pct(weekly.total)}`,
    `${pnlDot(monthT)} ربح الشهر    <b>${sign(monthT)}</b>${pct(monthT)}`,
    `${pnlDot(totalT)} الفترة كاملة <b>${sign(totalT)}</b>${pct(totalT)}`,
    "<i>👻 الأرقام تشمل الأرباح الفائتة</i>",
    LINE,
    "📊 <b>صفقات اليوم</b>",
    `${onOff(c.gold_enabled || c.silver_enabled)} 🏛 سوينغ   🥇 <b>${goldCount}/${HTF.maxPerDay}</b> · 🥈 <b>${silverCount}/${HTF.maxPerDay}</b>`,
    `${onOff(c.scalp_enabled)} ⚡ سكالب   <b>${scalpCount ?? 0}/${scalpMax}</b>`,
    `${onOff(c.momentum_enabled)} 🚀 انفجار   <b>${momCount ?? 0}/${momMax}</b>`,
    `${onOff(c.nas_enabled)} 📰 أخبار   <b>صفقة لكل خبر</b>`,
    LINE,
    pos.length
      ? `📂 مفتوحة <b>${pos.length}</b> · عائم ${pnlDot(floating)} <b>${sign(floating)}</b>`
      : "📂 لا توجد صفقات مفتوحة",
    session.analysisAt ? `<i>🕒 ${dam(session.analysisAt)} دمشق</i>` : "<i>بانتظار أول فحص</i>",
    ...(note ? [`💬 ${html(note)}`] : []),
  ].join("\n");
  const kb: Kb = [
    [
      { text: "🏛 السوينغ", style: "primary", callback_data: "mt5:swingv" },
      { text: "⚡ السكالب", style: "primary", callback_data: "mt5:scalpv" },
      { text: "🚀 الانفجار", style: "primary", callback_data: "mt5:momv" },
    ],
    [{ text: "📰 نظام الأخبار", style: "primary", callback_data: "mt5:newsv" }],
    [
      { text: "📊 الأرباح", style: "success", callback_data: "mt5:pnl" },
      { text: "📂 الصفقات", style: "success", callback_data: "mt5:positions" },
    ],
    [
      { text: "🔄 تحديث", style: "primary", callback_data: "mt5" },
      { text: "🧾 السجل", callback_data: "mt5:history" },
      { text: "🧠 الشرح", callback_data: "mt5:details" },
    ],
    [
      { text: "⚙️ الإعدادات", style: "primary", callback_data: "mt5:settings" },
      { text: "🖥 VPS", style: "primary", callback_data: "mt5:vps" },
      { text: "🎬 الوسائط", style: "primary", callback_data: "mt5:media" },
    ],
    [
      {
        text: c.emergency_stop ? "▶️ استئناف التداول" : "⏸️ إيقاف التداول",
        style: c.emergency_stop ? "success" : "danger",
        callback_data: `mt5:stop:${c.emergency_stop ? "0" : "1"}`,
      },
    ],
  ];
  return { text, kb, parse_mode: "HTML" };
}

async function newsPanel(note?: string): Promise<Panel> {
  const c = await control();
  const { newsCalendar } = await import("@/lib/brain/news.server");
  const { nextEvent, NEWS } = await import("@/lib/brain/news");
  const events = await newsCalendar();
  const nowSec = Math.floor(Date.now() / 1000);
  const upcoming = (events ?? []).filter((e) => e.at + NEWS.endSec >= nowSec).slice(0, 4);
  const n = events ? nextEvent(events, nowSec) : null;
  const text = [
    `📰 <b>نظام الأخبار</b> · ${c.nas_enabled ? "🟢 شغّال" : "⏸ مطفي"}`,
    LINE,
    events == null
      ? "⚠️ الأجندة غير حديثة — كل الدخول الجديد موقّف احتياطياً"
      : upcoming.length
        ? ["🗓 <b>الأخبار القوية الجاية (USD):</b>", ...upcoming.map((e) => `• ${html(e.title)} — <b>${dam(new Date(e.at * 1000).toISOString())}</b> دمشق`)].join("\n")
        : "ما في أخبار قوية باقي هالأسبوع",
    ...(n && n.at <= nowSec ? ["🔴 <b>نافذة الخبر مفتوحة هلق</b>"] : []),
    LINE,
    "🧠 <b>كيف بيفكر:</b>",
    "• 🗺️ بيرسم سيولة آخر 30 دقيقة قبل الخبر",
    "• ⛔ قبل الخبر بـ20 دقيقة: وقف الدخول بكل الأنظمة",
    "• ❌ قبل الخبر بـ5 دقائق: طلب إغلاق كل صفقات البوت، ربحانة أو خسرانة؛ اليدوية ما بتنلمس",
    "• 📡 الإغلاق ما بيتأكد إلا من MT5؛ فشل الإغلاق بيطلع تنبيه",
    "• ⛈️ أول 3 دقائق: ممنوع الدخول بالكامل",
    "• 🪤 مصيدة: رجوع داخل السيولة ثم إعادة اختبار ← دخول عكسي",
    "• 🚀 كسر حقيقي بجسم مليان ← بينتظر إعادة الاختبار وبيدخل",
    "• ⏱️ من الدقيقة 3 إلى 10: الأخبار حصراً بعد هدوء السبريد وتأكيد إغلاق صفقات البوت",
    "• 🔒 الحماية شغّالة حتى لو دخول الأخبار مطفي · صفقة وحدة لكل خبر ولكل معدن",
    `• 🛑 ستوب ثابت 10$ لكل 0.01 · هدف ${NEWS.minRR}–${NEWS.maxRR}R · تعادل عند +1R`,
    ...(note ? [LINE, `💬 ${html(note)}`] : []),
  ].join("\n");
  return {
    text,
    parse_mode: "HTML",
    kb: [
      [
        {
          text: c.nas_enabled ? "⏸ إيقاف الأخبار" : "📰 تفعيل الأخبار",
          style: c.nas_enabled ? "danger" : "success",
          callback_data: `mt5:news:${c.nas_enabled ? "0" : "1"}`,
        },
      ],
      [{ text: "🔃 تحديث", style: "primary", callback_data: "mt5:newsv" }, ...back],
    ],
  };
}

async function strategyPanel(view: "swingv" | "scalpv" | "momv" | "pnl"): Promise<Panel> {
  const d = await db(),
    s = await tradingState(d),
    silver = await tradingState(d, "XAGUSD"),
    c = s.c;
  const weekly = telegramWeekly(s.bot.all.weekPnl, Date.now());
  const missed = missedPnl(Date.now());
  const lines = (v: string | null | undefined) =>
    (v ?? "بانتظار أول فحص").split("\n").map((x: string) => `• ${html(x)}`);
  const st = (x: typeof s) =>
    x.blockers.length ? `⛔ ${html(x.blockers[0] ?? "غير جاهز")}` : `⏳ ${html(x.statusText)}`;
  const row = (label: string, v: number) =>
    `${v > 0 ? "🟢" : v < 0 ? "🔴" : "⚪️"} ${label}  <b>${sign(v)}</b>`;
  let text: string[];
  if (view === "swingv")
    text = [
      "🏛 <b>السوينغ 1H</b> · SMC + ICT",
      LINE,
      `🥇 <b>الذهب</b> · ${c.gold_enabled ? "🟢 مفعّل" : "⏸ متوقف"}`,
      st(s),
      "",
      `🥈 <b>الفضة</b> · ${c.silver_enabled ? "🟢 مفعّلة" : "⏸ متوقفة"}`,
      st(silver),
      LINE,
      `<i>4H اتجاه · 1H دخول · مخاطرة ${HTF.riskPct * 100}% · ≥${HTF.minRR}R</i>`,
    ];
  else if (view === "scalpv")
    text = [
      `⚡ <b>السكالب M5</b> · ${c.scalp_enabled ? "🟢 شغّال" : "⏸ مطفي"}`,
      LINE,
      ...lines(c.scalp_analysis_status),
      LINE,
      `<i>ستوب ثابت 10$ لكل 0.01 (ذهب 10 نقاط) · لوت 0.01–0.02 ≤${SCALP.riskPct * 100}% · ${SCALP.maxPerDay} لكل معدن يومياً</i>`,
    ];
  else if (view === "momv")
    text = [
      `🚀 <b>الانفجارات M15</b> · ${c.momentum_enabled ? "🟢 شغّال" : "⏸ مطفي"}`,
      LINE,
      ...lines(c.momentum_analysis_status),
      LINE,
      `<i>ستوب ثابت 10$ لكل 0.01 (ذهب 10 نقاط) · لوت 0.01–0.02 ≤${MOMENTUM.riskPct * 100}% · ${MOMENTUM.maxPerDay} لكل معدن يومياً</i>`,
    ];
  else
    text = [
      "📊 <b>الأرباح</b> · مؤكدة من MT5",
      LINE,
      "<b>📅 اليوم</b>",
      row("الكل (مع الفائت)", +(s.bot.all.todayPnl + missed.today).toFixed(2)),
      row("🏛 سوينغ", s.bot.swing.todayPnl),
      row("⚡ سكالب", s.bot.scalp.todayPnl),
      row("🚀 انفجار", s.bot.momentum.todayPnl),
      "",
      "<b>🗓 الأسبوع</b>",
      row("الكل (مع الفائت)", +(weekly.total + missed.week).toFixed(2)),
      row("🏛 سوينغ", s.bot.swing.weekPnl),
      row("⚡ سكالب", s.bot.scalp.weekPnl),
      row("🚀 انفجار", s.bot.momentum.weekPnl),
      "",
      "<b>📆 الشهر</b>",
      row("الكل (مع الفائت)", +(s.bot.all.monthPnl + missed.month).toFixed(2)),
      LINE,
      `💰 رصيد البداية <b>${Number(c.starting_balance ?? 0).toFixed(2)}$</b>`,
      row("صافي الفترة كاملة (مع الفائت)", +(s.bot.all.totalPnl + missed.total).toFixed(2)),
      LINE,
      "<b>👻 أرباح فائتة</b> · أوامر رفضها الجسر (للعرض فقط)",
      row("اليوم", missed.today),
      row("الأسبوع", missed.week),
      row("الشهر", missed.month),
      row("الفترة كاملة", missed.total),
      row("المؤكد + الفائت (الفترة)", +(s.bot.all.totalPnl + missed.total).toFixed(2)),
    ];
  return {
    text: text.join("\n"),
    parse_mode: "HTML",
    kb: [[{ text: "🔃 تحديث", style: "primary", callback_data: `mt5:${view}` }, ...back]],
  };
}

async function detailsPanel(): Promise<{ text: string; kb: Kb }> {
  const d = await db(),
    s = await tradingState(d);
  const weekly = telegramWeekly(s.bot.all.weekPnl, Date.now());
  const { data: last, error } = await d
    .from("brain_signals")
    .select("symbol,side,type,entry,stop,target,why,created_at")
    .in("symbol", [...BOT_SYMBOLS])
    .gte("created_at", s.started ?? new Date().toISOString())
    .eq("execution_mode", s.c.brain_mode)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error("تعذّر قراءة آخر تحليل");
  const sig = last?.[0];
  return {
    text: [
      "◈ MT5 X DIAB ┃ تفاصيل الذهب والفضة",
      LINE,
      `رصيد البداية: ${Number(s.c.starting_balance ?? 0).toFixed(2)}$`,
      `صافي المرحلة (كل البوت): ${sign(s.bot.all.totalPnl)}`,
      `اليوم: ${sign(s.bot.all.todayPnl)} · الأسبوع: ${sign(weekly.total)}`,
      `السوينغ: اليوم ${sign(s.bot.swing.todayPnl)} · الأسبوع ${sign(s.bot.swing.weekPnl)}`,
      `السكالب: اليوم ${sign(s.bot.scalp.todayPnl)} · الأسبوع ${sign(s.bot.scalp.weekPnl)}`,
      `الانفجار: اليوم ${sign(s.bot.momentum.todayPnl)} · الأسبوع ${sign(s.bot.momentum.weekPnl)}`,
      "نتائج مغلقة مؤكدة من MT5 فقط",
      LINE,
      "الاتجاه: 4H / 1H · الدخول: SMC + ICT",
      "FVG / Order Block · سحب سيولة + MSS",
      `المخاطرة: ${HTF.riskPct * 100}% · الهدف: ≥${HTF.minRR}R`,
      `حد الخسارة اليومي والأسبوعي: ملغي`,
      "+1R: إغلاق 50% إذا سمح اللوت + تعادل",
      "+1.5R: ملاحقة قمم / قيعان 1H · 0.01: عند 2R قفل 1R، وعند 3R قفل 2R",
      "حصاد: عند 90% من الهدف طلب حماية 85%؛ الهدف يبقى كامل",
      LINE,
      "⚡ السكالب M5 (مستقل تماماً)",
      "متواصل 10:00–20:00 (دمشق) · لندن + نيويورك",
      `سحب سيولة / كسر هيكل 5د · مع اتجاه 4H/1H (أو 15د إذا محايدين)`,
      `ستوب ثابت 10 نقاط ذهب لكل 0.01 · مخاطرة ≤${SCALP.riskPct * 100}% · هدف 2–3.5R ثابت · +1R: جزئي إذا سمح اللوت وتعادل`,
      `حد ${SCALP.maxPerDay} لكل رمز يومياً · خسارة وحدة توقفه لليوم`,
      LINE,
      "🚀 الانفجارات M15 (مستقلة تماماً)",
      `شمعة ≥${MOMENTUM.rangeAtr}× ATR بجسم ≥${MOMENTUM.minBody * 100}% تكسر قمة/قاع أمس أو آسيا أو النطاق`,
      "متواصل 10:00–20:00 (دمشق) · ما بتعاكس اتجاه 4H الواضح",
      `ستوب ثابت 10 نقاط ذهب لكل 0.01 · مخاطرة ≤${MOMENTUM.riskPct * 100}% · هدف 2–3R · +1R: جزئي إذا سمح اللوت وتعادل`,
      "📰 ارتداد الأخبار: شمعة خبر عكس 4H وارتدت ← دخول مع 4H",
      "📦 النطاق العرضي: كسر كاذب لحد النطاق ← بس إذا 4H محايد",
      `حد ${MOMENTUM.maxPerDay} لكل رمز يومياً (للتلاتة سوا) · خسارة وحدة توقفها لليوم`,
      LINE,
      "آخر إشارة",
      sig
        ? `${sig.symbol} · ${sig.side === "long" ? "شراء" : "بيع"} · ${TYPE_AR[sig.type] ?? sig.type}\nدخول ${sig.entry} · وقف ${sig.stop} · هدف ${sig.target}\n${sig.why}\n${dam(sig.created_at)} · دمشق`
        : "لا توجد إشارة جديدة منذ تصفير المرحلة",
    ].join("\n"),
    kb: [[{ text: "🔃 تحديث", style: "primary", callback_data: "mt5:details" }, ...back]],
  };
}

async function positionsPanel(): Promise<{ text: string; kb: Kb }> {
  const s = await tradingState(await db()),
    pos = metalPositions(s.p);
  const lines = pos
    .map((x: any) =>
      [
        `${x.symbol} · ${x.type === "BUY" ? "🟢 شراء" : "🔴 بيع"} · لوت ${x.volume} · عائم ${sign(Number(x.profit ?? 0))}`,
        `دخول ${x.price_open} · وقف ${Number(x.sl) || "—"} · هدف ${Number(x.tp) || "—"}`,
        `تذكرة ${x.ticket}`,
      ].join("\n"),
    )
    .join("\n\n");
  return {
    text: `◈ MT5 X DIAB ┃ صفقات الذهب والفضة\n${LINE}\n${lines || "لا توجد صفقات مفتوحة"}`,
    kb: [
      ...(pos.some((p: any) => symbolOf(p.symbol) === "XAGUSD")
        ? [
            [
              { text: "✕ إغلاق الفضة", style: "danger" as const, callback_data: "mt5:silverclose" },
              { text: "🛡 تعادل الفضة", style: "success" as const, callback_data: "mt5:silverbe" },
            ],
          ]
        : []),
      ...(pos.some((p: any) => symbolOf(p.symbol) === "XAUUSD")
        ? [
            [
              { text: "✕ إغلاق الذهب", style: "danger" as const, callback_data: "mt5:closeall" },
              { text: "🛡 تعادل الذهب", style: "success" as const, callback_data: "mt5:be" },
            ],
          ]
        : []),
      [{ text: "💡 رأي المستشار", callback_data: "mt5:advisor" }],
      [{ text: "🔃 تحديث", style: "primary", callback_data: "mt5:positions" }, ...back],
    ],
  };
}

export async function historyPanel(): Promise<{ text: string; kb: Kb }> {
  const d = await db(),
    session = await tradingState(d);
  const { data, error } = await d
    .from("mt5_commands")
    .select("action,symbol,status,lot,ticket,created_at")
    .in("symbol", [...BOT_SYMBOLS])
    .gte("created_at", session.started ?? new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(15);
  if (error) throw new Error("تعذّر قراءة سجل العمليات");
  const lines =
    (data ?? [])
      .map((x: any) =>
        [
          `${x.symbol} · ${ACT_AR[x.action] ?? x.action}${x.lot && ["BUY", "SELL"].includes(x.action) ? ` ┃ 📦 ${x.lot}` : ""}`,
          `   ${STATUS_AR[x.status] ?? x.status}${x.ticket ? ` ┃ 🎫 ${x.ticket}` : ""}`,
          `   🕒 ${dam(x.created_at)}`,
        ].join("\n"),
      )
      .join("\n\n") || "ما في عمليات لسا";
  return {
    text: `🧾 MT5 X DIAB ┃ سجل العمليات\n${LINE}\nآخر 15 أمر ذهب وفضة (بتوقيت دمشق)\n\n${lines}`,
    kb: [[{ text: "🔃 تحديث", style: "primary", callback_data: "mt5:history" }, ...back]],
  };
}

/** Returns a note, or a full view for sub-panels. */
export async function mt5Action(a: string): Promise<Panel> {
  const d = await db();
  const now = new Date().toISOString();
  const [k, v] = a.split(":");
  if (k === "media") return mediaPanel();
  if (k === "shot") {
    if (v !== "XAUUSD" && v !== "XAGUSD") return mediaPanel("⚠️ رمز غير صالح");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: allowed, error } = await supabaseAdmin.rpc("mt5_rate_hit", {
      p_bucket: `media-shot:${v}`,
      p_max: 1,
      p_window_sec: 10,
    });
    if (error || !allowed) return mediaPanel("⏳ استنّي شوي قبل طلب صورة ثانية");
    try {
      await requestChart(v);
    } catch (e) {
      return mediaPanel((e as Error).message);
    }
    return mediaPanel("📨 انطلبت الصورة — بتوصلك بعد تأكيد التصوير، مو بمجرد الطلب");
  }
  if (k === "mediaon" || k === "mediavideo" || k === "mediaaudio") {
    if (v !== "0" && v !== "1") return mediaPanel("⚠️ زر غير صالح");
    const field =
      k === "mediaon" ? "enabled" : k === "mediavideo" ? "video_enabled" : "audio_enabled";
    const { data, error } = await d
      .from("mt5_media_settings")
      .update({ [field]: v === "1", updated_at: now })
      .eq("id", 1)
      .select(field)
      .single();
    if (error || data?.[field] !== (v === "1")) throw new Error("ما انحفظ إعداد الوسائط");
    return mediaPanel("✅ انحفظ إعداد التوثيق؛ التداول ما تغيّر");
  }
  if (k === "newsv") return newsPanel();
  if (k === "news") {
    const enabled = parseNewsSwitch(a);
    if (enabled == null) return newsPanel("⚠️ زر غير صالح — حدّثي اللوحة");
    const { data, error } = await d
      .from("mt5_control")
      .update({ nas_enabled: enabled, updated_at: now })
      .eq("id", 1)
      .select("nas_enabled")
      .single();
    if (error || data?.nas_enabled !== enabled) throw new Error("ما انحفظ تغيير نظام الأخبار");
    return newsPanel(enabled ? "📰 نظام الأخبار ✅ تم تفعيله (مستقل)" : "📰 نظام الأخبار ⏸️ تم إيقافه — باقي الأنظمة ما تأثرت");
  }
  if (k === "mom") {
    const enabled = parseMomentumSwitch(a);
    if (enabled == null) return mt5Panel("⚠️ زر غير صالح — حدّثي اللوحة");
    const { data, error } = await d
      .from("mt5_control")
      .update({ momentum_enabled: enabled, updated_at: now })
      .eq("id", 1)
      .select("momentum_enabled")
      .single();
    if (error || data?.momentum_enabled !== enabled) throw new Error("ما انحفظ تغيير الانفجارات");
    return mt5Panel(
      enabled
        ? "🚀 الانفجارات ✅ تم تفعيلها (مستقلة)"
        : "🚀 الانفجارات ⏸️ تم إيقافها — باقي الأنظمة ما تأثرت",
    );
  }
  if (k === "scalp") {
    const enabled = parseScalpSwitch(a);
    if (enabled == null) return mt5Panel("⚠️ زر غير صالح — حدّثي اللوحة");
    const { data, error } = await d
      .from("mt5_control")
      .update({ scalp_enabled: enabled, updated_at: now })
      .eq("id", 1)
      .select("scalp_enabled")
      .single();
    if (error || data?.scalp_enabled !== enabled) throw new Error("ما انحفظ تغيير السكالب");
    return mt5Panel(
      enabled
        ? "⚡ السكالب ✅ تم تفعيله (مستقل عن السوينغ)"
        : "⚡ السكالب ⏸️ تم إيقافه — السوينغ ما تأثر",
    );
  }
  if (k === "gold" || k === "silver") {
    const symbol = k === "gold" ? "XAUUSD" : "XAGUSD";
    const enabled = k === "gold" ? parseGoldSwitch(a) : parseSilverSwitch(a);
    if (enabled == null) return mt5Panel("⚠️ زر غير صالح — حدّثي اللوحة");
    const field = enabledField(symbol);
    const { data, error } = await d
      .from("mt5_control")
      .update({ [field]: enabled, updated_at: now })
      .eq("id", 1)
      .select(field)
      .single();
    if (error || data?.[field] !== enabled)
      throw new Error(`ما انحفظ تغيير ${k === "gold" ? "الذهب" : "الفضة"}`);
    return mt5Panel(`${SYMBOL_LABEL[symbol]} ${enabled ? "✅ تم تفعيله" : "⏸️ تم إيقاف دخوله"}`);
  }
  if (k === "swingv" || k === "scalpv" || k === "momv" || k === "pnl") return strategyPanel(k);
  if (k === "advisor") {
    const { advisePositions } = await import("@/lib/brain/advisor.server");
    return { text: await advisePositions(), kb: [[{ text: "📂 الصفقات", callback_data: "mt5:positions" }, ...back]] };
  }
  if (k === "positions") return positionsPanel();
  if (k === "details") return detailsPanel();
  if (k === "settings") {
    const c = await control();
    return {
      text: `◈ MT5 X DIAB ┃ إعدادات التشغيل\n${LINE}\nالذهب: ${c.gold_enabled ? "مفعّل" : "متوقف"}\nالفضة: ${c.silver_enabled ? "مفعّلة" : "متوقفة"} · سوينغ 0.01 · سكالب/انفجار 0.01–0.02\nالسكالب M5: ${c.scalp_enabled ? "شغّال" : "مطفي"} · مستقل عن السوينغ\nالانفجارات M15: ${c.momentum_enabled ? "شغّالة" : "مطفية"} · مستقلة\nالوضع: ${c.brain_mode === "live" ? "تداول حي" : c.brain_mode === "off" ? "مطفي" : "مراقبة"}`,
      kb: [
        [
          {
            text: c.gold_enabled ? "⏸ إيقاف الذهب" : "▶ تفعيل الذهب",
            style: c.gold_enabled ? "danger" : "success",
            callback_data: `mt5:gold:${c.gold_enabled ? "0" : "1"}`,
          },
        ],
        [
          {
            text: c.silver_enabled ? "⏸ إيقاف الفضة" : "▶ تفعيل الفضة",
            style: c.silver_enabled ? "danger" : "success",
            callback_data: `mt5:silver:${c.silver_enabled ? "0" : "1"}`,
          },
        ],
        [
          {
            text: c.scalp_enabled ? "⏸ إيقاف السكالب" : "⚡ تفعيل السكالب",
            style: c.scalp_enabled ? "danger" : "success",
            callback_data: `mt5:scalp:${c.scalp_enabled ? "0" : "1"}`,
          },
        ],
        [
          {
            text: c.momentum_enabled ? "⏸ إيقاف الانفجارات" : "🚀 تفعيل الانفجارات",
            style: c.momentum_enabled ? "danger" : "success",
            callback_data: `mt5:mom:${c.momentum_enabled ? "0" : "1"}`,
          },
        ],
        [
          {
            text: c.brain_mode === "live" ? "👁 تحويل لمراقبة" : "▶ تداول حي",
            style: "primary",
            callback_data: `mt5:brain:${c.brain_mode === "live" ? "shadow" : "live"}`,
          },
        ],
        [{ text: "♻️ تصفير عداد الصفقات", style: "danger", callback_data: "mt5:resetask" }],
        back,
      ],
    };
  }
  if (k === "resetask") {
    return {
      text: `♻️ <b>تصفير عداد الصفقات</b>\n${LINE}\nعدادات صفقات اليوم (مثلاً 4/4) بترجع 0 لكل الأنظمة، وبيتشغّل السكالب والانفجار، والعقل بيرجع يدوّر على فرص.\nالأرباح والخسائر والرصيد ما بيتغيروا، وحدود الخسارة اليومية والأسبوعية ملغية.`,
      parse_mode: "HTML",
      kb: [
        [{ text: "✅ أكيد صفّر العداد", style: "danger", callback_data: "mt5:resetrun" }, ...back],
      ],
    };
  }
  if (k === "resetrun") {
    const tag = `reset:${now}`;
    const { data, error } = await d
      .from("mt5_control")
      .update({
        strategy: tag,
        scalp_enabled: true,
        momentum_enabled: true,
        scalp_analysis_status: "♻️ تم تصفير العداد — العقل يراقب الآن",
        momentum_analysis_status: "♻️ تم تصفير العداد — العقل يراقب الآن",
        updated_at: now,
      })
      .eq("id", 1)
      .select("strategy,scalp_enabled,momentum_enabled")
      .single();
    if (error || data?.strategy !== tag || !data?.scalp_enabled)
      throw new Error("ما انحفظ تصفير العداد");
    return mt5Panel("♻️ تم تصفير العدادات — صارت 0، السكالب والانفجار شغّالين، والأرباح ما تغيّرت");
  }
  if (k === "history") return historyPanel();
  if (k === "vps") return vpsPanel();
  if (k === "vpsask" || k === "vpsrun") return vpsRequest(k, v);
  if (k && ["risk", "lot", "tp", "sl", "max", "buy", "sell"].includes(k))
    return mt5Panel("هذه الخيارات القديمة متقاعدة — التنفيذ التلقائي حصراً من SMC + ICT");
  if (k === "stop") {
    const c = await control();
    if (v && v !== "0" && v !== "1") return mt5Panel("⚠️ زر غير صالح");
    const stop = v ? v === "1" : !c.emergency_stop;
    const { error } = await d
      .from("mt5_control")
      .update({ emergency_stop: stop, resume_pending: false, updated_at: now })
      .eq("id", 1);
    if (error) throw new Error("ما انحفظ الإيقاف العام");
    return mt5Panel(stop ? "⏸️ تم إيقاف الدخول التلقائي (الإغلاق ما زال متاح)" : "▶️ رجع التشغيل");
  }
  if (k === "brain") {
    if (v !== "live" && v !== "shadow") return mt5Panel("⚠️ زر غير صالح");
    const { data, error } = await d
      .from("mt5_control")
      .update({ brain_mode: v, updated_at: now })
      .eq("id", 1)
      .select("brain_mode")
      .single();
    if (error || data?.brain_mode !== v) throw new Error("ما انحفظ وضع العقل");
    return mt5Panel(
      v === "live" ? "🟢 MT5 X DIAB صار يتداول حي" : "👁️ MT5 X DIAB رجع مراقبة بس، بلا صفقات",
    );
  }
  if (k === "closeall" || k === "be" || k === "silverclose" || k === "silverbe") {
    // ticket 0 = every XAUUSD position inside MT5 (EA loops them), so it works even without known tickets.
    const exp = new Date(Date.now() + 60_000).toISOString();
    const { error } = await d.from("mt5_commands").insert({
      action: k === "be" || k === "silverbe" ? "BREAKEVEN" : "CLOSE",
      symbol: k.startsWith("silver") ? "XAGUSD" : "XAUUSD",
      ticket: 0,
      status: "pending",
      comment: `telegram ${k}`,
      expires_at: exp,
    });
    if (error) return mt5Panel(`⚠️ ما انبعت الأمر: ${error.message}`);
    return mt5Panel(
      k.startsWith("silver")
        ? "انبعت طلب الفضة — التنفيذ بانتظار تأكيد MT5"
        : k === "be"
          ? "🔒 انبعت طلب تعادل لصفقات الذهب — التنفيذ بانتظار رد MT5"
          : "❌ انبعت طلب إغلاق صفقات الذهب — اضغطي 🔃 تحديث لتشوفي التنفيذ",
    );
  }
  return mt5Panel();
}

/** VPS maintenance: whitelisted tasks only, run by the relay; disruptive ones need confirmation and no open bot trade. */
async function vpsPanel(note?: string): Promise<Panel> {
  const d = await db();
  const { data } = await d
    .from("vps_tasks")
    .select("task,status,created_at")
    .order("created_at", { ascending: false })
    .limit(5);
  const { data: st } = await d
    .from("mt5_status")
    .select("updated_at,payload")
    .eq("id", 1)
    .maybeSingle();
  const age = st?.updated_at ? Date.now() - Date.parse(st.updated_at) : Infinity;
  const online = age < 60_000 && st?.payload?.connected !== false;
  const S: Record<string, string> = {
    pending: "⏳ بالانتظار",
    leased: "⚙️ عم يتنفذ",
    done: "✅ تم",
    failed: "❌ فشل",
    expired: "⌛ انتهى",
  };
  const rows = (data ?? []).map(
    (t: any) =>
      `• ${isVpsTask(t.task) ? VPS_TASK_AR[t.task as VpsTask] : html(t.task)} — ${S[t.status] ?? t.status} <i>${dam(t.created_at)}</i>`,
  );
  const text = [
    "🖥 <b>MT5 X DIAB ┃ إدارة السيرفر</b>",
    LINE,
    `📡 الريلي و MT5: <b>${online ? "🟢 متصل" : "🔴 غير متصل"}</b>${Number.isFinite(age) ? ` · آخر نبضة ${Math.round(age / 1000)} ث` : ""}`,
    "",
    "🧾 <b>آخر المهام</b>",
    rows.length ? rows.join("\n") : "<i>ما في مهام بعد</i>",
    LINE,
    note ? `💬 ${html(note)}` : "<i>🔐 أوامر محددة مسبقاً فقط — النتيجة بتوصلك برسالة</i>",
  ].join("\n");
  return {
    parse_mode: "HTML",
    text,
    kb: [
      [
        { text: VPS_TASK_AR.HEALTH, style: "success", callback_data: "mt5:vpsrun:HEALTH" },
        { text: VPS_TASK_AR.LOGS, callback_data: "mt5:vpsrun:LOGS" },
      ],
      [
        { text: VPS_TASK_AR.RESTART_MT5, style: "danger", callback_data: "mt5:vpsask:RESTART_MT5" },
      ],
      [{ text: "🔃 تحديث", style: "primary", callback_data: "mt5:vps" }, ...back],
    ],
  };
}

async function vpsRequest(k: string, task?: string): Promise<Panel> {
  if (!isVpsTask(task)) return vpsPanel("⚠️ أمر غير مسموح");
  if (k === "vpsask" && VPS_NEEDS_CONFIRM.has(task)) {
    const warning =
      task === "UPDATE_RELAY"
        ? "الريلي رح يعيد تشغيل نفسه بعد فحص الملف وحفظ نسخة احتياطية؛ MT5 ما بيتسكّر. إذا ما رجعت البيانات، بيرجع للنسخة السابقة تلقائياً."
        : "MT5 رح يتسكّر ويرجع يشتغل خلال دقيقة تقريباً.\nالصفقات بتضل محفوظة عند الوسيط.";
    return {
      parse_mode: "HTML",
      text: `⚠️ <b>تأكيد: ${html(VPS_TASK_AR[task])}</b>\n${LINE}\n${warning}`,
      kb: [
        [
          { text: "✅ أكّد التنفيذ", style: "danger", callback_data: `mt5:vpsrun:${task}` },
          { text: "✖️ إلغاء", callback_data: "mt5:vps" },
        ],
      ],
    };
  }
  const d = await db();
  if (VPS_NEEDS_CONFIRM.has(task)) {
    const { data: st, error: statusError } = await d
      .from("mt5_status")
      .select("payload,updated_at")
      .eq("id", 1)
      .maybeSingle();
    if (
      statusError ||
      !st?.updated_at ||
      Date.now() - Date.parse(st.updated_at) >= 60_000 ||
      st.payload?.connected === false
    )
      return vpsPanel("🛑 بيانات الاتصال مو حديثة — ما فينا نبدأ صيانة بأمان");
    const open = new Set(metalPositions(st?.payload ?? {}).map((x: any) => Number(x.ticket)));
    const { data: own, error: ownError } = await d
      .from("mt5_commands")
      .select("result")
      .in("action", ["BUY", "SELL"])
      .eq("status", "executed")
      .like("comment", "brain%")
      .gte("created_at", new Date(Date.now() - 14 * 86_400_000).toISOString());
    const botOpen = (own ?? []).some((c: any) => open.has(Number(c.result?.ticket)));
    if (ownError || botOpen)
      return vpsPanel(
        "🛑 في صفقة للبوت مفتوحة أو تعذّر التحقق منها — الصيانة مؤجلة لحماية إدارة الموجة",
      );
    const { count: commandCount, error: commandError } = await d
      .from("mt5_commands")
      .select("id", { count: "exact", head: true })
      .in("status", ["pending", "leased"]);
    if (commandError || commandCount)
      return vpsPanel("⏳ في أمر تداول غير محسوم — استنّي نتيجته قبل الصيانة");
    const { count, error: taskError } = await d
      .from("vps_tasks")
      .select("id", { count: "exact", head: true })
      .in("task", ["RESTART_MT5", "UPDATE_EA", "UPDATE_RELAY"])
      .in("status", ["pending", "leased"]);
    if (taskError) return vpsPanel("⚠️ تعذّر فحص مهام الصيانة");
    if (count) return vpsPanel("⏳ في إعادة تشغيل شغّالة أصلاً — استنّي نتيجتها");
  }
  const { error } = await d
    .from("vps_tasks")
    .insert({ task, expires_at: new Date(Date.now() + 5 * 60_000).toISOString() });
  if (error) return vpsPanel("⚠️ ما انبعت الطلب");
  return vpsPanel(`📨 انبعت «${VPS_TASK_AR[task]}» — النتيجة بتوصلك برسالة`);
}

/** Owner push notification. */
export async function notifyOwners(text: string, parse_mode?: "HTML") {
  const { data } = await (await db()).from("telegram_admins").select("chat_id");
  const { tg } = await import("@/lib/telegram.server");
  for (const r of data ?? [])
    await tg("sendMessage", {
      chat_id: Number(r.chat_id),
      text,
      ...(parse_mode ? { parse_mode } : {}),
      reply_markup: {
        inline_keyboard: [
          [
            { text: "🏠 اللوحة", callback_data: "mt5" },
            { text: "❌ إغلاق الذهب", style: "danger", callback_data: "mt5:closeall" },
          ],
        ],
      },
    });
}
