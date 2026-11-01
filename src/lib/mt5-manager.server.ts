import { manageDecision, movePts, type MgrPos } from "@/lib/mt5-manager";
import { smartCut } from "@/lib/scalp-guard";
import { loadGoldKlines } from "@/functions/gold.functions";
import { swingManage, type SwingDecision } from "@/lib/swing";
import { parsePts } from "@/lib/mt5-points";
import { getSymbolConfig, symbolOf, type BotSymbol } from "@/lib/symbol-config";

const AR: Record<string, string> = { BREAKEVEN: "🔒 تأمين الصفقة بربح +0.5", CLOSE_PARTIAL: "✂️ جني نصف الربح", CLOSE: "❌ خروج ذكي" };
const WHY: Record<string, string> = {
  smart_cut: "الفكرة انكسرت: شمعة قوية عكسنا كسرت قمة/قاع 5 شموع والموفينج 9 والـ VWAP — طلعنا بخسارة صغيرة بدل الستوب الكامل",
  runner_first_tp: "وصلنا هدف السكالب الأول +2 نقطة (4$ للوت 0.02) — حجزنا جزء من الربح والباقي بيركب الموجة",
  runner_secure: "العقد المتسابق صار محمي: الستوب انتقل لسعر الدخول، يعني صفر خطر",
  runner_exhausted: "الانفجار خلص: شمعة قوية عكسنا كسرت الموفينج 9 وقاع/قمة الشمعة السابقة — قفلنا المتسابق بأعلى ربح",
  secure_entry: "السعر مشي لصالحنا 2.5 نقطة — طلبنا نقل الستوب للدخول لحماية الصفقة",
  take_half: "الصفقة وصلت ربح كافي — قفلنا نص اللوت ليتحجز الربح، والنص التاني مكمّل للهدف",
  reversal_lock_profit: "ظهرت شمعة دقيقة قوية عكس الصفقة مع تشبع RSI أو تقاطع EMA9/21 ضدنا — قفلنا لنحمي الربح قبل ما يرجع",
  profit_turn: "شمعة قوية عكسنا كسرت قاع/قمة الشمعة السابقة وEMA9 — حجزنا الربح قبل ما يرجع للدخول",
  trend_flipped_cut_loss: "متوسط EMA9 قطع EMA21 عكس اتجاه الصفقة — الترند انقلب فخرجنا بخسارة أصغر من الستوب",
  momentum_flip_cut: "شمعة قوية (جسم 60% أو أكتر) عكس الصفقة والمتوسطات انقلبت ضدنا — خرجنا بخسارة صغيرة بدل ما ننتظر ضرب الستوب",
  ema21_break_grace: "بأول دقيقة من الدخول أغلقت شمعة الدقيقة عكس متوسط EMA21 والصفقة بخسارة — الدخول طلع غلط فخرجنا فورًا بأقل خسارة",
  swing_first_tp: "السوينغ وصل ربح يساوي الستوب (6.5 نقاط عالأقل) — قفلنا نص العقود وحجزنا الكاش",
  swing_secure: "بعد حجز النص: نقلنا ستوب الباقي لسعر الدخول +0.5 — صفر خطر",
  swing_trail: "السوينغ وصل 1.8 ضعف الستوب — الستوب عم يلحق قاع/قمة آخر 3 شمعات 15 دقيقة",
  swing_ema21_exit: "شمعة 15 دقيقة أغلقت عكس EMA21 — قفلنا الراكب بالربح",
  stall_exit: "السوق ركد 3 شمعات بدون حركة والصفقة قريبة من الدخول — خرجنا بدون خسارة بدل ما نعلق",
  tp_weak_take: "الصفقة قريبة من الهدف والزخم ضعف — أخذنا الربح قبل ما يتراجع السعر",
};
// What went wrong + what the bot takes from it (self-learning pauses a side after 2 straight losses).
const LESSON: Record<string, string> = {
  ema21_break_grace: "❌ الغلط: دخلنا بدري قبل ما تتأكد الشمعة مع الترند\n📚 اتعلّم: إذا تكررت خسارتين بنفس الاتجاه بيوقف هالاتجاه مؤقتًا وبيستنى تأكيد أقوى",
  momentum_flip_cut: "❌ الغلط: الزخم انقلب بعد الدخول — الإشارة ما صمدت\n📚 اتعلّم: بعد خسارتين بنفس الاتجاه بيوقفه، وإذا نسبة النجاح ضعفت بيطلب إشارات أقوى",
  trend_flipped_cut_loss: "❌ الغلط: الترند الصغير انقلب ضدنا\n📚 اتعلّم: بيشدّد فلتر ترند الساعة و5 دقائق بعد الخسارة",
  stall_exit: "ℹ️ ما في غلط كبير — السوق ركد\n📚 اتعلّم: خروج بدون خسارة ما بينحسب خسارة بالتعلّم",
  reversal_lock_profit: "✅ ما في غلط — حمينا الربح من انعكاس",
  tp_weak_take: "✅ ما في غلط — أخدنا الربح قبل ما يرجع السعر",
};
const whyOf = (comment?: string) => { const r = String(comment ?? "").split(" ")[3] ?? ""; return { why: WHY[r] ?? r, lesson: LESSON[r] ?? "" }; };

// Bars cached briefly per symbol so the fast tracking loop stays light.
const barCache = new Map<string, { at: number; rows: any[] }>();
async function cached(symbol: BotSymbol, interval: "1m" | "15m", ttl: number) {
  const key = `${symbol}:${interval}`, hit = barCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.rows;
  const k = await loadGoldKlines({ interval, symbol });
  const rows = k.rows.slice(0, -1);
  barCache.set(key, { at: Date.now(), rows });
  return rows;
}
const bars = (s: BotSymbol = "XAUUSD") => cached(s, "1m", 20_000);
const bars15 = (s: BotSymbol = "XAUUSD") => cached(s, "15m", 30_000);

/** Swing entries by ticket ("auto SW" comment) with their original stop distance — turbo stops can now reach 5.5 too. */
export async function swingTickets(db: any): Promise<Map<number, number>> {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data } = await db.from("mt5_commands").select("result,comment").in("action", ["BUY", "SELL"]).like("comment", "auto SW%").eq("status", "executed").gte("created_at", since).limit(500);
  const out = new Map<number, number>();
  for (const r of data ?? []) { const t = Number(r.result?.ticket); if (t) out.set(t, parsePts(r.comment).sl_pts); }
  return out;
}

// Only positions opened by the bot ("auto" entries); manual/Telegram/MT5-direct trades are never touched (user rule).
export async function botPositions<T extends { ticket: number }>(db: any, positions: T[]): Promise<T[]> {
  if (!positions.length) return [];
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data } = await db.from("mt5_commands").select("result").in("action", ["BUY", "SELL"]).like("comment", "auto%").eq("status", "executed").gte("created_at", since).limit(1000);
  const mine = new Set((data ?? []).map((r: any) => Number(r.result?.ticket)).filter(Boolean));
  return positions.filter((p) => mine.has(Number(p.ticket)));
}

// One managing command per ticket per 30 seconds.
export async function manageOpenPositions(db: any, allPositions: (MgrPos & { symbol?: string })[], balance?: number) {
  const { data: ctl, error: controlError } = await db.from("mt5_control").select("auto_manage").eq("id", 1).maybeSingle();
  if (controlError || typeof ctl?.auto_manage !== "boolean") {
    console.error("mgr control unavailable", controlError?.code ?? "missing_auto_manage");
    return [{ action: "hold", reason: "auto_manage_unavailable" }];
  }
  if (ctl.auto_manage === false) return [{ action: "hold", reason: "auto_manage_off" }];
  const positions = await botPositions(db, allPositions);
  if (!positions.length) return [];
  const swings = await swingTickets(db);
  const out = [];
  for (const p of positions) {
    // Each symbol is managed with its own broker bars and point scale (user rule: full isolation).
    const sym = symbolOf(p.symbol), cfg = getSymbolConfig(sym);
    let rows: any[];
    try { rows = await bars(sym); } catch (e) { console.error("mgr bars", sym, e); out.push({ ticket: p.ticket, action: "hold", reason: "no_bars" }); continue; }
    const px = rows[rows.length - 1]?.close ?? p.price_open;
    const tag = `mgr ${p.ticket}`;
    const since = new Date(Date.now() - 30_000).toISOString();
    const [{ data: recent }, { data: partial }] = await Promise.all([
      db.from("mt5_commands").select("id").like("comment", `${tag}%`).gte("created_at", since).limit(1),
      db.from("mt5_commands").select("id").like("comment", `${tag} CLOSE_PARTIAL%`).eq("status", "executed").limit(1),
    ]);
    if (recent?.length) { out.push({ ticket: p.ticket, action: "wait" }); continue; }
    const { data: entry } = await db.from("mt5_commands").select("created_at").in("action", ["BUY", "SELL"]).contains("result", { ticket: p.ticket }).order("created_at", { ascending: false }).limit(1);
    const ageSec = entry?.[0]?.created_at ? (Date.now() - Date.parse(entry[0].created_at)) / 1000 : Infinity;
    // Swing trades get their own slow management (break-even at +4); turbo rules would cut them early.
    const sw = swings.has(Number(p.ticket));
    const d: SwingDecision = sw
      ? swingManage(p, px, !!partial?.length, swings.get(Number(p.ticket)), await bars15(sym), cfg.isNasdaq ? { firstPts: cfg.swingBeTrigger, beLock: cfg.swingBeOffset } : undefined)
      : cfg.isNasdaq
        ? manageDecision(p, rows, !!partial?.length, ageSec, cfg.turboBeTrigger, { move: p.type === "BUY" ? px - p.price_open : p.price_open - px, cap: cfg.turboBeTrigger, beLock: cfg.turboBeOffset, exitMin: 15 })
        : manageDecision(p, rows, !!partial?.length, ageSec);
    // Smart early cut (user rule): turbo trade whose idea clearly broke exits at a partial loss, not the full stop.
    // smartCut disabled (user choice): losing trades breathe; the broker stop is the only loss exit.
    void smartCut;
    if (d.action === "hold") { out.push({ ticket: p.ticket, action: "hold" }); continue; }
    const { error } = await db.from("mt5_commands").insert({
      action: d.action, symbol: sym, ticket: p.ticket, lot: d.lot ?? p.volume, sl: d.sl ?? null, status: "pending",
      comment: `${tag} ${d.action} ${d.reason}${typeof balance === "number" ? ` bal:${balance}` : ""}`, expires_at: new Date(Date.now() + 90_000).toISOString(),
    });
    if (error) { console.error("mgr insert", error); continue; }
    out.push({ ticket: p.ticket, ...d });
    if (d.reason === "swing_trail") continue; // trail steps are silent
    try { const { notifyOwners } = await import("@/lib/mt5-telegram.server"); await notifyOwners(`🧠 إدارة ذكية — ⏳ أُرسل الأمر، بانتظار تأكيد MT5\n${AR[d.action]}\n🎫 ${p.ticket} | ${sym === "US100" ? "ناسداك" : "ذهب"} | ${p.type === "BUY" ? "شراء" : "بيع"} ${p.volume}\n📈 الحركة ${movePts(p).toFixed(2)} نقطة | ربح تقريبي ${p.profit}$ (الرقم النهائي بعد التأكيد)\n💡 ${WHY[d.reason] ?? d.reason}`); } catch (e) { console.error("notify", e); }
  }
  return out;
}

// Verify executed protective commands against the broker snapshot (truth), then announce once.
export async function verifyProtective(db: any, positions: MgrPos[], snapAt?: string, balance?: number) {
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { data: cmds } = await db.from("mt5_commands").select("id,action,ticket,result,reported_at,comment")
    .in("action", ["CLOSE", "BREAKEVEN", "CLOSE_PARTIAL"]).eq("status", "executed").gte("reported_at", since).limit(20);
  for (const c of cmds ?? []) {
    if (c.result?.verified !== undefined) continue;
    const age = Date.now() - Date.parse(c.reported_at);
    if (age < 12_000) continue; // let the snapshot catch up
    if (snapAt && Date.parse(snapAt) < Date.parse(c.reported_at) + 5_000) continue; // need a snapshot taken after the command
    // Stale or "all positions" commands can't be tied to a ticket: close them silently, never spam.
    if (!c.ticket || age > 3 * 60_000) {
      await db.from("mt5_commands").update({ result: { ...c.result, verified: "silent" } }).eq("id", c.id).eq("status", "executed");
      continue;
    }
    const mine = positions.filter(p => p.ticket === c.ticket);
    let ok: boolean;
    if (c.action === "CLOSE") ok = mine.length === 0;
    else if (c.action === "BREAKEVEN") ok = mine.length === 0 || mine.every(p => p.type === "BUY" ? p.sl > p.price_open : p.sl > 0 && p.sl < p.price_open);
    else ok = true;
    // Claim the row first so a second loop can't announce it twice.
    const { data: claimed } = await db.from("mt5_commands").update({ result: { ...c.result, verified: ok }, ...(ok ? {} : { status: "failed" }) })
      .eq("id", c.id).eq("status", "executed").select("id");
    if (!claimed?.length) continue;
    const name = c.action === "CLOSE" ? "الإغلاق" : c.action === "BREAKEVEN" ? "التأمين" : "الإغلاق الجزئي";
    const t = c.ticket || "كل الصفقات";
    // Realized P/L = broker balance change (includes spread, commission, swap) — never our estimate.
    const pre = Number(/bal:(-?[\d.]+)/.exec(c.comment ?? "")?.[1]);
    const real = ok && c.action !== "BREAKEVEN" && Number.isFinite(pre) && typeof balance === "number" ? Math.round((balance - pre) * 100) / 100 : null;
    const pl = real === null ? "" : `\n💰 الربح الفعلي من MT5: ${real >= 0 ? "+" : ""}${real.toFixed(2)}$\n🏦 الرصيد: ${balance!.toFixed(2)}$`;
    const { why, lesson } = whyOf(c.comment);
    const wave = ok && c.action === "CLOSE_PARTIAL" && /runner_first_tp|swing_first_tp/.test(c.comment ?? "") ? (c.comment ?? "").includes("swing_first_tp") ? "🌊🏄‍♀️ ركبنا الموجة بالسوينغ! 😆\nحجزنا جزء والباقي محمي ع الدخول ورايح للهدف\n" : "🌊🏄‍♀️ ركبنا الموجة! 😆\nحجزنا الهدف الأول والعقد الباقي محمي ع الدخول وعم يلحق السعر\n" : "";
    const msg = ok ? `${wave}✅ تأكد ${name} فعليًا على MT5\n🎫 ${t}${pl}${why ? `\n💡 السبب: ${why}` : ""}${lesson && c.action === "CLOSE" ? `\n${lesson}` : ""}` : `⚠️ MT5 ردّ بالنجاح بس ${name} ما صار فعليًا\n🎫 ${t}\nرح يعيد النظام المحاولة تلقائيًا`;
    try { const { notifyOwners } = await import("@/lib/mt5-telegram.server"); await notifyOwners(msg); } catch (e) { console.error("notify", e); }
    // Followers: read-only confirmed close / profit-lock notices (no buttons, no balance).
    if (ok) {
      const fmsg = c.action === "CLOSE" ? `🏁 تم إغلاق الصفقة${real !== null ? `\n${real >= 0 ? "🟢 ربح" : "🔴 خسارة"}` : ""}` : c.action === "CLOSE_PARTIAL" ? "💰 تم حجز جزء من الأرباح" : "🔒 تم تأمين الصفقة على سعر الدخول";
      try { const { notifyFollowers } = await import("@/lib/mt5-telegram.server"); await notifyFollowers(fmsg); } catch (e) { console.error("followers", e); }
    }
  }
}

// Fast tracking: re-check open positions every ~5s for most of the minute between cron ticks.
export async function trackLoop(db: any, budgetMs = 45_000) {
  const end = Date.now() + budgetMs;
  while (Date.now() < end) {
    await new Promise(r => setTimeout(r, 5_000));
    const { data: st } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
    const fresh = st?.updated_at && Date.now() - Date.parse(st.updated_at) < 30_000;
    if (!fresh) continue;
    const pos = Array.isArray(st.payload?.positions) ? st.payload.positions : [];
    try { await verifyProtective(db, pos, st.updated_at, typeof st.payload?.balance === "number" ? st.payload.balance : undefined); } catch (e) { console.error("verify", e); }
    if (pos.length) { try { await manageOpenPositions(db, pos, typeof st.payload?.balance === "number" ? st.payload.balance : undefined); } catch (e) { console.error("track", e); } }
  }
}
