// Telegram owner panel (gold only, SMC): queues commands into mt5_commands; the brain manages its own lot and stops.
import { GOLD_LABEL } from "@/lib/symbol-config";
import { parseGoldSwitch } from "@/lib/mt5-telegram-controls";
import { HTF } from "@/lib/brain/htf";
import { tradingState } from "@/lib/trading-session.server";

type Kb = { text: string; callback_data: string; style?: "success" | "danger" | "primary" }[][];
async function db() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as unknown as { from: (t: string) => any };
}

const STATUS_AR: Record<string, string> = { pending: "⏳ بالانتظار", leased: "📡 عم يتنفذ", executed: "✅ تنفّذ", failed: "❌ فشل", unknown: "❔ بدون رد", cancelled: "🚫 ملغي" };
const ACT_AR: Record<string, string> = { BUY: "🟢 شراء", SELL: "🔴 بيع", CLOSE: "❌ إغلاق", CLOSE_PARTIAL: "✂️ إغلاق جزئي", BREAKEVEN: "🔒 تأمين" };
const back = [{ text: "🏠 رجوع للوحة", callback_data: "mt5" }];
const LINE = "━━━━━━━━━━━━━━";

async function control() {
  const { data, error } = await (await db()).from("mt5_control").select("*").eq("id", 1).single();
  if (error || !data) throw new Error("تعذّر قراءة إعدادات الحساب");
  return data as { emergency_stop: boolean; brain_mode: string; lot: number; tp_points: number; sl_points: number; max_per_day: number; gold_enabled: boolean };
}

const TYPE_AR: Record<string, string> = { fvg: "🕳️ FVG", ob: "🧱 Order Block" };
const dam = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Damascus", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export async function mt5Panel(note?: string): Promise<{ text: string; kb: Kb }> {
  const d = await db();
  const session = await tradingState(d);
  const day0 = new Date(); day0.setUTCHours(0, 0, 0, 0);
  const start = session.started ?? new Date().toISOString();
  const [c, { data: st }, { data: today }, { data: last }] = await Promise.all([
    control(),
    d.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle(),
    d.from("brain_signals").select("id").eq("symbol", "XAUUSD").gte("created_at", new Date(Math.max(day0.getTime(), Date.parse(start))).toISOString()).eq("execution_mode", session.c.brain_mode),
    d.from("brain_signals").select("side,type,entry,stop,target,outcome,created_at").eq("symbol", "XAUUSD").in("type", ["fvg", "ob"]).gte("created_at", start).eq("execution_mode", session.c.brain_mode).order("created_at", { ascending: false }).limit(1),
  ]);
  const p = st?.payload ?? {};
  const pos: any[] = (Array.isArray(p.positions) ? p.positions : []).filter((x: any) => String(x.symbol ?? "").toUpperCase().startsWith("XAU"));
  const posLines = pos.slice(0, 6).map((x) => `${x.type === "BUY" ? "🟢 شراء" : "🔴 بيع"} ┃ 📦 ${x.volume} ┃ ${Number(x.profit) >= 0 ? "💚 +" : "🔻 "}${Number(x.profit).toFixed(2)}$\n   🎯 ${x.price_open}${Number(x.sl) > 0 ? ` ┃ 🛑 ${x.sl}` : ""}${Number(x.tp) > 0 ? ` ┃ 🏁 ${x.tp}` : ""}\n   🎫 ${x.ticket}`).join("\n\n") || "   لا توجد صفقات مفتوحة";
  const dayPl = session.risk.todayPnl;
  const age = st?.updated_at ? Math.round((Date.now() - Date.parse(st.updated_at)) / 1000) : null;
  const online = age != null && age < 60 && p.connected !== false;
  const candles = !!p.candles_at && Date.now() - Number(p.candles_at) < 180_000;
  const bal = Number(p.balance) || 0, bm = c.brain_mode, on = c.gold_enabled !== false && !c.emergency_stop;
  const sign = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}$`;
  const sig = last?.[0];
  const sigLine = sig ? `${sig.side === "long" ? "🟢 شراء" : "🔴 بيع"} ┃ ${TYPE_AR[sig.type] ?? sig.type} ┃ ${sig.entry}\n   🛑 ${sig.stop} ┃ 🏁 ${sig.target} ┃ ${sig.outcome === "win" ? "✅ هدف" : sig.outcome === "loss" ? "❌ ستوب" : sig.outcome ? "انسكرت" : "⏳ مفتوحة"}\n   🕒 ${dam(sig.created_at)}` : "   لسا ما في إشارات";
  const text = [
    "◈ MT5 X DIAB ┃ مركز قيادة الذهب",
    "SMC + ICT · CONFLUENCE ENGINE",
    `${c.emergency_stop ? "⏸️ متوقف" : bm === "live" ? "🟢 تداول حي" : bm === "off" ? "⏸️ مطفي" : "👁️ مراقبة بس"} ┃ ${online ? "📡 متصل" : "🟠 غير متصل"} ┃ ${candles ? "🕯️ شموع ✅" : "🕯️ شموع ⚠️"}`,
    LINE,
    "📡 حالة التنفيذ",
    session.blockers.length ? `⛔ ${session.blockers.join("\n⛔ ")}` : `🟢 ${session.statusText}`,
    session.analysisAt ? `🕒 آخر تحليل: ${dam(session.analysisAt)}` : "🕒 بانتظار أول فحص",
    LINE,
    `🏦 الرصيد: ${p.balance != null ? bal.toFixed(2) + "$" : "—"}`,
    `📈 الإيكويتي: ${p.equity != null ? Number(p.equity).toFixed(2) + "$" : "—"}`,
    `🏁 رصيد البداية: ${Number(session.c.starting_balance ?? 0).toFixed(2)}$`,
    `📊 صافي المرحلة: ${sign(session.risk.totalPnl)} ┃ MT5 مؤكد`,
    `📆 الأسبوع: ${sign(session.risk.weekPnl)} ┃ حماية 6%`,
    `📅 اليوم: ${dayPl > 0 ? "🟢" : dayPl < 0 ? "🔴" : "⚪"} ${sign(dayPl)} ┃ حد الخسارة −${(bal * HTF.dailyLossPct).toFixed(0)}$`,
    LINE,
    `${on ? "🟢" : "🔴"} ${GOLD_LABEL} ┃ سبريد ${typeof p.spread === "number" ? p.spread.toFixed(2) : "—"}`,
    `   📐 اتجاه 4H / 1H ┃ SMC: FVG / OB`,
    `   🪤 ICT: سحب سيولة آسيا / أمس + MSS`,
    `   📦 مخاطرة ${HTF.riskPct * 100}% ┃ 🎯 ≥${HTF.minRR}R`,
    `   🏄 +1R: سكّر 50% + تعادل ┃ +1.5R: ملاحقة قمم/قيعان 1H`,
    `   📅 صفقة اليوم: ${Math.min(today?.length ?? 0, HTF.maxPerDay)}/${HTF.maxPerDay}`,
    LINE,
    "⚡ آخر إشارة",
    sigLine,
    LINE,
    "📂 الصفقات المفتوحة",
    posLines,
    note ? `${LINE}\n💬 ${note}` : "",
  ].filter(Boolean).join("\n");
  const kb: Kb = [
    [{ text: `${on ? "🟢" : "🔴"} ${GOLD_LABEL}`, style: on ? "success" : "danger", callback_data: `mt5:gold:${c.gold_enabled !== false ? "0" : "1"}` }],
    [{ text: bm === "live" ? "👁️ تحويل لمراقبة" : "🚀 تشغيل التداول الحي", style: bm === "live" ? "primary" : "success", callback_data: `mt5:brain:${bm === "live" ? "shadow" : "live"}` }],
    [{ text: "📂 إدارة الصفقات", callback_data: "mt5:positions" }],
    [{ text: "🧾 السجل", callback_data: "mt5:history" }, { text: "📡 الفحص", callback_data: "mt5:health" }],
    [{ text: c.emergency_stop ? "▶️ تشغيل عام" : "⛔ إيقاف طوارئ", style: c.emergency_stop ? "success" : "danger", callback_data: `mt5:stop:${c.emergency_stop ? "0" : "1"}` }, { text: "🔃 تحديث", callback_data: "mt5" }],
  ];
  return { text, kb };
}

export async function historyPanel(): Promise<{ text: string; kb: Kb }> {
  const d = await db(), session = await tradingState(d);
  const { data, error } = await d.from("mt5_commands")
    .select("action,symbol,status,lot,ticket,created_at").eq("symbol", "XAUUSD").gte("created_at", session.started ?? new Date().toISOString())
    .order("created_at", { ascending: false }).limit(15);
  if (error) throw new Error("تعذّر قراءة سجل العمليات");
  const lines = (data ?? []).map((x: any) => [
    `${ACT_AR[x.action] ?? x.action}${x.lot && ["BUY", "SELL"].includes(x.action) ? ` ┃ 📦 ${x.lot}` : ""}`,
    `   ${STATUS_AR[x.status] ?? x.status}${x.ticket ? ` ┃ 🎫 ${x.ticket}` : ""}`,
    `   🕒 ${dam(x.created_at)}`,
  ].join("\n")).join("\n\n") || "ما في عمليات لسا";
  return {
    text: `🧾 MT5 X DIAB ┃ سجل العمليات\n${LINE}\nآخر 15 أمر ذهب (بتوقيت دمشق)\n\n${lines}`,
    kb: [[{ text: "🔃 تحديث", callback_data: "mt5:history" }, ...back]],
  };
}

/** Returns a note, or a full view for sub-panels. */
export async function mt5Action(a: string): Promise<{ text: string; kb: Kb }> {
  const d = await db();
  const now = new Date().toISOString();
  const [k, v] = a.split(":");
  if (k === "gold") {
    const enabled = parseGoldSwitch(a);
    if (enabled == null) return mt5Panel("⚠️ زر غير صالح — حدّثي اللوحة");
    const { data, error } = await d.from("mt5_control").update({ gold_enabled: enabled, updated_at: now }).eq("id", 1).select("gold_enabled").single();
    if (error || data?.gold_enabled !== enabled) throw new Error("ما انحفظ تغيير الذهب");
    return mt5Panel(`${GOLD_LABEL} ${enabled ? "✅ تم تفعيله" : "⏸️ تم إيقاف دخوله"}`);
  }
  if (k === "positions") return { text: (await mt5Panel()).text, kb: [[{ text: "✕ إغلاق الذهب", style: "danger", callback_data: "mt5:closeall" }, { text: "🛡 تعادل الذهب", callback_data: "mt5:be" }], back] };
  if (k === "history") return historyPanel();
  if (k && ["risk", "lot", "tp", "sl", "max", "buy", "sell"].includes(k)) return mt5Panel("هذه الخيارات القديمة متقاعدة — التنفيذ التلقائي حصراً من SMC + ICT");
  if (k === "stop") {
    const c = await control();
    if (v && v !== "0" && v !== "1") return mt5Panel("⚠️ زر غير صالح");
    const stop = v ? v === "1" : !c.emergency_stop;
    const { error } = await d.from("mt5_control").update({ emergency_stop: stop, resume_pending: false, updated_at: now }).eq("id", 1);
    if (error) throw new Error("ما انحفظ الإيقاف العام");
    return mt5Panel(stop ? "⏸️ تم إيقاف الدخول التلقائي (الإغلاق ما زال متاح)" : "▶️ رجع التشغيل");
  }
  if (k === "brain") {
    if (v !== "live" && v !== "shadow") return mt5Panel("⚠️ زر غير صالح");
    const { data, error } = await d.from("mt5_control").update({ brain_mode: v, updated_at: now }).eq("id", 1).select("brain_mode").single();
    if (error || data?.brain_mode !== v) throw new Error("ما انحفظ وضع العقل");
    return mt5Panel(v === "live" ? "🟢 MT5 X DIAB صار يتداول حي" : "👁️ MT5 X DIAB رجع مراقبة بس، بلا صفقات");
  }
  if (k === "closeall" || k === "be") {
    // ticket 0 = every XAUUSD position inside MT5 (EA loops them), so it works even without known tickets.
    const exp = new Date(Date.now() + 60_000).toISOString();
    const { error } = await d.from("mt5_commands").insert({ action: k === "be" ? "BREAKEVEN" : "CLOSE", symbol: "XAUUSD", ticket: 0, status: "pending", comment: `telegram ${k}`, expires_at: exp });
    if (error) return mt5Panel(`⚠️ ما انبعت الأمر: ${error.message}`);
    return mt5Panel(k === "be" ? "🔒 انبعت طلب تعادل لصفقات الذهب — التنفيذ بانتظار رد MT5" : "❌ انبعت طلب إغلاق صفقات الذهب — اضغطي 🔃 تحديث لتشوفي التنفيذ");
  }
  return mt5Panel();
}

/** Owner push notification. */
export async function notifyOwners(text: string) {
  const { data } = await (await db()).from("telegram_admins").select("chat_id");
  const { tg } = await import("@/lib/telegram.server");
  for (const r of data ?? []) await tg("sendMessage", { chat_id: Number(r.chat_id), text, reply_markup: { inline_keyboard: [[{ text: "🏠 اللوحة", callback_data: "mt5" }, { text: "❌ سكّر الكل", callback_data: "mt5:closeall" }]] } });
}

/** Followers are disabled (user rule): messages go to the bot owner only. Kept as a no-op so callers stay simple. */
export async function notifyFollowers(_text: string) {
  return;
}
