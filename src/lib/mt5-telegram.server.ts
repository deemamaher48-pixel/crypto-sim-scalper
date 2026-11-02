// Telegram owner panel for the MT5 bridge: queues commands into mt5_commands (same path as the auto-bot).
// Risk settings (lot, TP/SL points, daily cap) live in mt5_control and are shared with the auto-bot.
import { getSymbolConfig, symbolOf } from "@/lib/symbol-config";
import { parseBrokerCandles } from "@/lib/broker-candles";
import { TELEGRAM_SYMBOLS, SYMBOL_LABELS, SYMBOL_COLUMNS, parseSymbolSwitch, symbolEnabled } from "@/lib/mt5-telegram-controls";

type Kb = { text: string; callback_data: string; style?: "success" | "danger" | "primary" }[][];
async function db() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as unknown as { from: (t: string) => any };
}

const STATUS_AR: Record<string, string> = { pending: "⏳ بالانتظار", leased: "📡 عم يتنفذ", executed: "✅ تنفّذ", failed: "❌ فشل", unknown: "❔ بدون رد", cancelled: "🚫 ملغي" };
const ACT_AR: Record<string, string> = { BUY: "🟢 شراء", SELL: "🔴 بيع", CLOSE: "❌ إغلاق", CLOSE_PARTIAL: "✂️ إغلاق جزئي", BREAKEVEN: "🔒 تأمين" };
export const LOTS = [0.01, 0.02, 0.05, 0.1];
export const TPS = [1.5, 2.5, 4, 6];
export const SLS = [2, 2.75, 4, 6];
const back = [{ text: "🏠 رجوع للوحة", callback_data: "mt5" }];
const LINE = "━━━━━━━━━━━━━━";
const mark = (on: boolean, t: string) => `${on ? "✅ " : ""}${t}`;

async function control() {
  const { data, error } = await (await db()).from("mt5_control").select("*").eq("id", 1).single();
  if (error || !data) throw new Error("تعذّر قراءة إعدادات الحساب");
  return data as { emergency_stop: boolean; strategy: string; lot: number; tp_points: number; sl_points: number; max_per_day: number; max_lot: number; gold_enabled: boolean; nas_enabled: boolean; dax_enabled: boolean; nas_lot: number; dax_lot: number };
}

export async function mt5Panel(note?: string): Promise<{ text: string; kb: Kb }> {
  const d = await db();
  const day0 = new Date(); day0.setUTCHours(0, 0, 0, 0);
  // Manual reset (user choice): panel counts from the stored reset time when it is today.
  const { data: rst } = await d.from("mt5_rate_limits").select("window_start").eq("bucket", "breaker_reset").maybeSingle();
  const day = rst?.window_start && new Date(rst.window_start) > day0 ? new Date(rst.window_start) : day0;
  const [c, { data: st }, { count }, { data: first }] = await Promise.all([
    control(),
    d.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle(),
    d.from("mt5_commands").select("id", { count: "exact", head: true }).in("action", ["BUY", "SELL"]).eq("status", "executed").gte("created_at", day.toISOString()),
    d.from("mt5_commands").select("comment").like("comment", "%bal:%").gte("created_at", day.toISOString()).order("created_at", { ascending: true }).limit(1),
  ]);
  const startFromReset = day > day0;
  const p = st?.payload ?? {};
  const pos: any[] = Array.isArray(p.positions) ? p.positions : [];
  const posLines = pos.slice(0, 12).map((x) => `${SYMBOL_LABELS[symbolOf(x.symbol)]} ${x.type === "BUY" ? "🟢 شراء" : "🔴 بيع"} ┃ 📦 ${x.volume}\n   ${Number(x.profit) >= 0 ? "💚 +" : "🔻 "}${Number(x.profit).toFixed(2)}$ ┃ 🎯 ${x.price_open}${Number(x.sl) > 0 ? ` ┃ 🛑 ${x.sl}` : ""}\n   🎫 ${x.ticket}`).join("\n\n") || "   ولا صفقة — ناطر فرصة 🎯";
  const startBal = first?.[0] ? Number(/bal:(-?[\d.]+)/.exec(first[0].comment ?? "")?.[1]) : startFromReset ? Number(p.balance) : NaN;
  // Real profit only (user rule): sum of today's closed broker deals from the EA; no balance-diff guesses.
  const deals: any[] = Array.isArray(p.deals) ? p.deals : [];
  const dayPl = +deals.reduce((a, x) => a + (Number(x.profit) || 0), 0).toFixed(2);
  void startBal;
  const age = st?.updated_at ? Math.round((Date.now() - Date.parse(st.updated_at)) / 1000) : null;
  const { marketPhase } = await import("@/lib/brain/market-clock");
  const { sessionScenario } = await import("@/lib/brain/brain");
  const SCEN: Record<string, string> = { sweep: "🪤 كسر كاذب", trend: "📐 ارتداد ترند", breakout: "🚀 كسر", range: "↔️ ارتداد نطاق", opening: "🔔 كسر الافتتاح" };
  const nowSec = Math.floor(Date.now() / 1000);
  const symbols = TELEGRAM_SYMBOLS.map((s) => {
    const sp = p[s === "US100" ? "spread_nas" : s === "GER30" ? "spread_dax" : "spread"];
    const bars = parseBrokerCandles(p, "1m", Date.now(), 60_000, s);
    const on = symbolEnabled(c, s) && !c.emergency_stop;
    const mp = marketPhase(s as any, nowSec);
    const n = pos.filter((x) => symbolOf(x.symbol) === s).length;
    return [
      `${on ? "🟢" : "🔴"} ${SYMBOL_LABELS[s]}${n ? ` ┃ 📂 ${n} مفتوحة` : ""}`,
      `   🕒 ${mp.label}`,
      `   🎬 ${mp.phase === "closed" ? "😴 ناطر الافتتاح" : sessionScenario(s as any, mp.phase, mp.label).slice(0, 2).map((x) => SCEN[x] ?? x).join(" • ")}`,
      `   📦 ${s === "XAUUSD" ? "مخاطرة 1%" : "لوت 1 ثابت"} ┃ 📏 ${typeof sp === "number" ? sp.toFixed(2) : "—"}${bars ? "" : " ┃ ⚠️ شموع ناقصة"}`,
    ].join("\n");
  });
  const floating = pos.reduce((sum, x) => sum + Number(x.profit ?? 0), 0);
  const online = age != null && age < 60 && p.connected !== false;
  const bm = (c as any).brain_mode;
  const sign = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}$`;
  const line = LINE;
  const text = [
    "👑 MT5 X DIAB ┃ لوحة التحكم",
    `${c.emergency_stop ? "⏸️ متوقف" : bm === "live" ? "🟢 تداول حي" : bm === "off" ? "⏸️ متوقف" : "👁️ مراقبة بس"} ┃ ${online ? "📡 متصل" : "🟠 غير متصل"}`,
    line,
    p.balance != null ? `🏦 الرصيد: ${Number(p.balance).toFixed(2)}$` : "🏦 الرصيد: —",
    `📈 الإيكويتي: ${p.equity != null ? Number(p.equity).toFixed(2) + "$" : "—"}`,
    `🌊 العائم: ${sign(floating)}`,
    `📅 اليوم: ${dayPl > 0 ? "🟢" : dayPl < 0 ? "🔴" : "⚪"} ${sign(dayPl)} ┃ ${deals.length} مسكّرة`,
    line,
    symbols.join("\n\n"),
    line,
    "📂 الصفقات المفتوحة",
    "",
    posLines,
    note ? `${line}\n💬 ${note}` : "",
  ].filter(Boolean).join("\n");
  const kb: Kb = [
    TELEGRAM_SYMBOLS.map((s) => ({ text: `${symbolEnabled(c, s) && !c.emergency_stop ? "🟢" : "🔴"} ${SYMBOL_LABELS[s]}`, style: symbolEnabled(c, s) && !c.emergency_stop ? "success" : "danger", callback_data: `mt5:symbol:${s}:${symbolEnabled(c, s) ? "0" : "1"}` })),
    [{ text: bm === "live" ? "👁️ تحويل لمراقبة" : "🚀 تشغيل التداول الحي", style: bm === "live" ? "primary" : "success", callback_data: `mt5:brain:${bm === "live" ? "shadow" : "live"}` }],
    [{ text: `🟢 شراء يدوي ${c.lot}`, style: "success", callback_data: "mt5:buy" }, { text: `🔴 بيع يدوي ${c.lot}`, style: "danger", callback_data: "mt5:sell" }],
    [{ text: "❌ سكّر الكل", style: "danger", callback_data: "mt5:closeall" }, { text: "🔒 أمّن الكل", callback_data: "mt5:be" }],
    [{ text: "🧾 السجل", callback_data: "mt5:history" }, { text: "📡 الفحص", callback_data: "mt5:health" }, { text: "⚙️ اليدوي", callback_data: "mt5:risk" }],
    [{ text: c.emergency_stop ? "▶️ تشغيل عام" : "⛔ إيقاف طوارئ", style: c.emergency_stop ? "success" : "danger", callback_data: `mt5:stop:${c.emergency_stop ? "0" : "1"}` }, { text: "🔃 تحديث", callback_data: "mt5" }],
  ];
  return { text, kb };
}

export async function historyPanel(): Promise<{ text: string; kb: Kb }> {
  const { data, error } = await (await db()).from("mt5_commands")
    .select("action,symbol,status,lot,ticket,created_at")
    .order("created_at", { ascending: false }).limit(15);
  if (error) throw new Error("تعذّر قراءة سجل العمليات");
  const lines = (data ?? []).map((x: any) => [
    `${SYMBOL_LABELS[symbolOf(x.symbol)]} ${ACT_AR[x.action] ?? x.action}${x.lot && ["BUY", "SELL"].includes(x.action) ? ` ┃ 📦 ${x.lot}` : ""}`,
    `   ${STATUS_AR[x.status] ?? x.status}${x.ticket ? ` ┃ 🎫 ${x.ticket}` : ""}`,
    `   🕒 ${new Date(x.created_at).toLocaleString("en-GB", { timeZone: "Asia/Damascus", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`,
  ].join("\n")).join("\n\n") || "ما في عمليات لسا";
  return {
    text: `🧾 MT5 X DIAB ┃ سجل العمليات\n${LINE}\nآخر 15 أمر (بتوقيت دمشق)\n\n${lines}`,
    kb: [[{ text: "🔃 تحديث", callback_data: "mt5:history" }, ...back]],
  };
}

export async function riskPanel(note?: string): Promise<{ text: string; kb: Kb }> {
  const c = await control();
  return {
    text: `⚙️ MT5 X DIAB ┃ الصفقات اليدوية\n${LINE}\n🧠 العقل بيحسب لوته وستوبه لحاله\n\n📦 اللوت: ${c.lot}\n🏁 الهدف: ${c.tp_points} نقطة ┃ ≈ ${(c.tp_points * c.lot * 100).toFixed(2)}$\n🛑 الستوب: ${c.sl_points} نقطة ┃ ≈ ${(c.sl_points * c.lot * 100).toFixed(2)}$\n📅 الحد اليومي: ${c.max_per_day} صفقة\n${LINE}\nاختاري من الأزرار 👇${note ? `\n\n💬 ${note}` : ""}`,
    kb: [
      LOTS.map((v) => ({ text: mark(+c.lot === v, `لوت ${v}`), callback_data: `mt5:lot:${v}` })),
      TPS.map((v) => ({ text: mark(+c.tp_points === v, `🎯 ${v}`), callback_data: `mt5:tp:${v}` })),
      SLS.map((v) => ({ text: mark(+c.sl_points === v, `🛑 ${v}`), callback_data: `mt5:sl:${v}` })),
      [10, 50, 200].map((v) => ({ text: mark(c.max_per_day === v, `📅 ${v}/يوم`), callback_data: `mt5:max:${v}` })),
      back,
    ],
  };
}

function openTickets(p: any): number[] {
  return (Array.isArray(p?.positions) ? p.positions : []).map((x: any) => Number(x.ticket)).filter((t: number) => t > 0);
}

/** Returns a note, or a full view for sub-panels. */
export async function mt5Action(a: string): Promise<{ text: string; kb: Kb }> {
  const d = await db();
  const now = new Date().toISOString();
  const [k, v] = a.split(":");
  if (k === "symbol") {
    const change = parseSymbolSwitch(a);
    if (!change) return mt5Panel("⚠️ زر غير صالح — حدّثي اللوحة");
    const col = SYMBOL_COLUMNS[change.symbol];
    const { data, error } = await d.from("mt5_control").update({ [col]: change.enabled, updated_at: now }).eq("id", 1).select(col).single();
    if (error || data?.[col] !== change.enabled) throw new Error("ما انحفظ تغيير الرمز");
    return mt5Panel(`${SYMBOL_LABELS[change.symbol]} ${change.enabled ? "✅ تم تفعيله" : "⏸️ تم إيقاف دخوله"}`);
  }
  if (k === "risk") return riskPanel();
  if (k === "history") return historyPanel();
  if (k && ["lot", "tp", "sl", "max"].includes(k) && v) {
    const n = Number(v);
    const ok = { lot: LOTS, tp: TPS, sl: SLS, max: [10, 50, 200] }[k as "lot"].includes(n);
    if (!ok) return riskPanel("⚠️ قيمة غير مسموحة");
    const col = { lot: "lot", tp: "tp_points", sl: "sl_points", max: "max_per_day" }[k as "lot"];
    const { error } = await d.from("mt5_control").update({ [col]: n, updated_at: now }).eq("id", 1);
    if (error) throw new Error("ما انحفظت الإعدادات");
    return riskPanel("✅ تم الحفظ");
  }
  if (k === "stop") {
    const c = await control();
    if (v && v !== "0" && v !== "1") return mt5Panel("⚠️ زر غير صالح");
    const stop = v ? v === "1" : !c.emergency_stop;
    const { error } = await d.from("mt5_control").update({ emergency_stop: stop, updated_at: now }).eq("id", 1);
    if (error) throw new Error("ما انحفظ الإيقاف العام");
    return mt5Panel(stop ? "⏸️ تم إيقاف الدخول التلقائي للرموز الثلاثة (الإغلاق ما زال متاح)" : "▶️ رجع التشغيل حسب مفاتيح الرموز وأوقاتها");
  }
  if (k === "brain") {
    if (v !== "live" && v !== "shadow") return mt5Panel("⚠️ زر غير صالح");
    const { data, error } = await d.from("mt5_control").update({ brain_mode: v, updated_at: now }).eq("id", 1).select("brain_mode").single();
    if (error || data?.brain_mode !== v) throw new Error("ما انحفظ وضع العقل");
    return mt5Panel(v === "live" ? "🟢 MT5 X DIAB صار يتداول حي" : "👁️ MT5 X DIAB رجع مراقبة بس، بلا صفقات");
  }
  if (k === "buy" || k === "sell") {
    const c = await control();
    // Refuse instantly when MT5 isn't live (stale relay heartbeat or EA reported disconnected).
    const { data: st } = await d.from("mt5_status").select("updated_at,payload").eq("id", 1).maybeSingle();
    const live = st && Date.now() - Date.parse(st.updated_at) < 60_000 && (st.payload as { connected?: boolean } | null)?.connected !== false;
    if (!live) return mt5Panel("🚨 ماني شايف الميتاتريدر هلق — الأمر ما انبعت.\nتأكدي إن MT5 مفتوح وزر Algo Trading أخضر والإكسبيرت شغال.");
    const { loadGoldKlines } = await import("@/functions/gold.functions");
    const kl = await loadGoldKlines({ interval: "1m" }).catch(() => null);
    if (!kl) return mt5Panel("⚠️ شموع إنزو ما عم توصل هلق — الأمر ما انبعت. تأكدي إن SimpleBridge الجديد شغال.");
    const last = kl.rows.at(-1);
    if (!last) return mt5Panel("⚠️ لا يوجد سعر — الأمر ما انبعت");
    const price = last.close;
    const dir = k === "buy" ? 1 : -1;
    const sl = +(price - dir * c.sl_points).toFixed(2), tp = +(price + dir * c.tp_points).toFixed(2);
    const { data, error } = await d.from("mt5_commands").insert({
      action: k === "buy" ? "BUY" : "SELL", symbol: "XAUUSD", lot: c.lot, sl, tp,
      status: "pending", comment: `tg manual pts:${c.sl_points}/${c.tp_points}`, expires_at: new Date(Date.now() + 30_000).toISOString(),
    }).select("id").single();
    if (error) return mt5Panel(`⚠️ ما انبعت الأمر: ${error.message}`);
    return mt5Panel(`${k === "buy" ? "🟢 أمر شراء" : "🔴 أمر بيع"} ${c.lot} انبعت لـ MT5\n💵 السعر ≈ ${price.toFixed(2)}\n🎯 الهدف +${c.tp_points} | 🛑 الوقف -${c.sl_points} نقطة من سعر Inzo الفعلي\n🆔 ${String(data.id).slice(0, 8)} — اضغطي 🔃 تحديث بعد ثواني`);
  }
  if (k === "closeall" || k === "be") {
    // ticket 0 = every XAUUSD position inside MT5 (EA loops them), so it works even without known tickets.
    const exp = new Date(Date.now() + 60_000).toISOString();
    const { error } = await d.from("mt5_commands").insert(TELEGRAM_SYMBOLS.map((symbol) => ({ action: k === "be" ? "BREAKEVEN" : "CLOSE", symbol, ticket: 0, status: "pending", comment: `telegram ${k}`, expires_at: exp })));
    if (error) return mt5Panel(`⚠️ ما انبعت الأمر: ${error.message}`);
    return mt5Panel(k === "be" ? "🔒 انبعت طلب تأمين للرموز الثلاثة — التنفيذ بانتظار رد MT5" : "❌ انبعت طلب إغلاق للرموز الثلاثة — اضغطي 🔃 تحديث لتشوفي التنفيذ");
  }
  return mt5Panel();
}

/** Owner push notification when the auto-bot queues an entry. */
export async function notifyOwners(text: string) {
  const { data } = await (await db()).from("telegram_admins").select("chat_id");
  const { tg } = await import("@/lib/telegram.server");
  for (const r of data ?? []) await tg("sendMessage", { chat_id: Number(r.chat_id), text, reply_markup: { inline_keyboard: [[{ text: "🏠 اللوحة", callback_data: "mt5" }, { text: "❌ سكّر الكل", callback_data: "mt5:closeall" }]] } });
}

/** Followers are disabled (user rule): messages go to the bot owner only. Kept as a no-op so callers stay simple. */
export async function notifyFollowers(_text: string) {
  return;
}
