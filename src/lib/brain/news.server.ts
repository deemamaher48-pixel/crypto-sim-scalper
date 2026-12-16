// MT5 X DIAB News runner (metals, M1 around high-impact USD releases). Own switch (retired nas_enabled
// column, no schema change), own quota (one trade per event per metal), own rules in news.ts.
// Rows share strategy "momentum" with type "news" because the database only allows three strategies;
// the momentum runner ignores type "news", so quotas and management never mix.
import { decideNews, nextEvent, NEWS, newsSpreadAllowed } from "./news";
import { newsCalendar } from "./news-calendar.server";
import { currentNewsState, newsEntryBlock, botPositions } from "./news-protocol.server";
export { newsCalendar } from "./news-calendar.server";
import { fitLot, valuePerLot } from "./scalp";
import { outcomeOfPnl } from "./htf";
import { fibManage } from "./fib-live.server";
import { parseBrokerCandles } from "@/lib/broker-candles";
import { entryDataBlock } from "@/lib/mt5-entry-safety";
import { ptsTag } from "@/lib/mt5-points";
import { BOT_SYMBOLS, enabledField, symbolOf } from "@/lib/symbol-config";
import { recordSessionDeals } from "@/lib/trading-session.server";
import { withCoordinatedEntry } from "./entry-policy.server";

const AR: Record<string, string> = { XAUUSD: "🥇 ذهب", XAGUSD: "🥈 فضة" };
export async function newsTick(db: any): Promise<string> {
  const { data: c, error: ce } = await db.from("mt5_control").select("*").eq("id", 1).single();
  if (ce || !c) throw new Error("تعذّر قراءة حالة نظام الأخبار");
  if (!c.nas_enabled) return "📰 نظام الأخبار مطفي";
  const mode = c.brain_mode ?? "shadow",
    started = c.trading_started_at as string | null;
  if (mode === "off") return "التداول مطفي";
  if (!started) return "بداية التداول غير مثبتة";
  const live = mode === "live";
  const now = Date.now(),
    nowSec = Math.floor(now / 1000);
  const events = await newsCalendar(now);
  if (!events) return "تعذّر جلب أجندة الأخبار — لا دخول";
  const { data: st } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
  const p = st?.payload ?? {};
  const positions: any[] = Array.isArray(p.positions) ? p.positions : [];
  const news = () =>
    db
      .from("brain_signals")
      .select("id,symbol,side,entry,stop,target,sl_pts,lot,created_at,command_id,outcome,bar_time")
      .eq("strategy", "momentum")
      .eq("type", "news")
      .eq("execution_mode", mode)
      .gte("created_at", started);
  const { data: open } = await news().is("outcome", null);
  const protocol = await currentNewsState(now);
  const ev = protocol.newsAllowed ? protocol.event : null;
  if (!open?.length && !ev) {
    const n = nextEvent(events, nowSec);
    return n ? `📰 الخبر الجاي: ${n.title} — ${new Date(n.at * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC` : "📰 ما في أخبار قوية باقي هالأسبوع";
  }
  const balance = Number(p.balance);
  if (!Number.isFinite(balance) || balance <= 0) return "رصيد MT5 غير صالح";
  if (entryDataBlock(st, now)) return "بيانات MT5 غير جاهزة أو قديمة";
  if (live) await recordSessionDeals(db, p);
  const { notifyOwners } = await import("@/lib/mt5-telegram.server");
  const notes: string[] = [];
  for (const sym of BOT_SYMBOLS) {
    const tag = AR[sym];
    const m1 = parseBrokerCandles(p, "1m", now, 60_000, sym)?.slice(0, -1) ?? null;
    // 1) Resolve and protect this metal's open news trade (broker-confirmed P&L only).
    for (const s of (open ?? []).filter((x: any) => x.symbol === sym)) {
      const { data: cmd } = await db.from("mt5_commands").select("status,result,ticket").eq("id", s.command_id).maybeSingle();
      let o: string | null = null,
        pnl: number | null = null,
        ticket = 0;
      if (!live) o = nowSec > Number(s.bar_time) + 3600 ? "closed" : null;
      else if (!cmd) o = now - Date.parse(s.created_at) > 180_000 ? "rejected" : null;
      else if (["pending", "leased", "unknown"].includes(cmd.status)) continue;
      else if (cmd.status !== "executed") o = "rejected";
      else {
        ticket = Number(cmd.result?.ticket ?? cmd.ticket);
        const pos = positions.find((x) => Number(x.ticket) === ticket && symbolOf(x.symbol) === sym);
        if (pos) {
          const px = Number(pos.price_current) || m1?.at(-1)?.close;
          if (px && m1)
            await fibManage(db, {
              tag: "mom",
              trailStartR: 1,
              sym,
              pos,
              side: s.side,
              entry: Number(pos.price_open) || Number(s.entry),
              slPts: Number(s.sl_pts),
              price: px,
              bars: m1,
              digits: sym === "XAGUSD" ? Number(p.instruments?.XAGUSD?.digits ?? 3) : 2,
            });
          notes.push(`${tag}: صفقة أخبار مفتوحة — حماية فقط`);
          continue;
        }
        const { data: rows } = await db.from("mt5_trade_pnl").select("profit").eq("session_started_at", started).eq("ticket", ticket);
        if (!rows?.length) continue;
        pnl = +rows.reduce((n: number, x: any) => n + Number(x.profit), 0).toFixed(2);
        o = outcomeOfPnl(pnl);
      }
      if (!o) continue;
      await db
        .from("brain_signals")
        .update({ outcome: o, resolved_at: new Date().toISOString(), ...(ticket ? { broker_ticket: ticket } : {}), ...(pnl != null ? { realized_pnl: pnl } : {}) })
        .eq("id", s.id)
        .is("outcome", null);
    }
    // 2) New entry only inside the event window.
    if (!ev) continue;
    if (live && (await botPositions(db, positions, ev.at)).length) { notes.push(`${tag}: انتظار تأكيد إغلاق صفقات البوت السابقة للخبر`); continue; }
    if (c.emergency_stop) { notes.push(`${tag}: إيقاف الطوارئ مفعّل`); continue; }
    if (!c[enabledField(sym)]) { notes.push(`${tag}: الرمز مطفي`); continue; }
    if (!m1) { notes.push(`${tag}: شموع 1د غير حديثة`); continue; }
    const { data: done } = await news().eq("symbol", sym).eq("bar_time", ev.at + 1).limit(1);
    const d = decideNews({
      m1,
      event: ev,
      nowSec,
      balance,
      traded: !!done?.length,
      symbol: sym,
      spread: Number(p.instruments?.[sym]?.spread ?? (sym === "XAUUSD" ? p.spread : NaN)),
      ...(p.instruments?.[sym] ? { instrument: p.instruments[sym] } : {}),
    });
    if (!d.signal) { notes.push(`${tag}: ${d.reason}`); continue; }
    const s = d.signal,
      commandId = live ? crypto.randomUUID() : null;
    const publish = async () => {
      const newsBlock = await newsEntryBlock(true);
      if (newsBlock) throw new Error(newsBlock);
      if (live) {
        const [{ data: ctl }, { data: latest }] = await Promise.all([
          db.from("mt5_control").select("*").eq("id", 1).single(),
          db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle(),
        ]);
        const spec = latest?.payload?.instruments?.[sym];
        const spread = Number(spec?.spread ?? (sym === "XAUUSD" ? latest?.payload?.spread : NaN));
        const v = valuePerLot(sym, spec);
        if (Array.isArray(latest?.payload?.positions) && (await botPositions(db, latest.payload.positions, ev.at)).length)
          throw new Error("صفقة بوت ما زالت مفتوحة — لا دخول أخبار قبل تأكيد الإغلاق");
        if (!ctl || ctl.trading_started_at !== started || ctl.emergency_stop || !ctl.nas_enabled || !ctl[enabledField(sym)] ||
          ctl.brain_mode !== "live" || entryDataBlock(latest, Date.now()) || !v ||
          !newsSpreadAllowed(sym, spread) ||
          fitLot(s.slPts, v, Number(latest?.payload?.balance) * NEWS.riskPct, s.lot, spec) !== s.lot)
          throw new Error("تغيّرت الحالة أو الميزانية — لم يُرسل دخول الخبر");
      }
      const signalId = crypto.randomUUID();
      const { error: se } = await db.from("brain_signals").insert({
        id: signalId,
        command_id: commandId,
        execution_mode: mode,
        strategy: "momentum",
        type: "news",
        bar_time: s.barTime,
        symbol: sym,
        side: s.side,
        regime: s.kind,
        entry: s.entry,
        stop: s.stop,
        target: s.target,
        sl_pts: s.slPts,
        score: s.score,
        lot: s.lot,
        why: s.why.join(" | "),
      });
      if (se?.code === "23505") return; // this event already produced this metal's trade
      if (se) throw se;
      if (live) {
        const digits = sym === "XAGUSD" ? Number(p.instruments?.XAGUSD?.digits ?? 3) : 2;
        const { error } = await db.from("mt5_commands").insert({
          id: commandId,
          action: s.side === "long" ? "BUY" : "SELL",
          symbol: sym,
          lot: s.lot,
          sl: s.stop,
          tp: s.target,
          status: "pending",
          comment: `brain mom news ${ptsTag(s.entry, s, digits)}`,
          expires_at: new Date(Date.now() + 45_000).toISOString(),
        });
        if (error) {
          await db.from("brain_signals").update({ outcome: "rejected", resolved_at: new Date().toISOString() }).eq("id", signalId);
          throw error;
        }
      }
    };
    try {
      if (live) {
        if (!(await withCoordinatedEntry(db, sym, s.side, started, publish, true))) {
          notes.push(`${tag}: انتظار تأمين صفقة بنفس الاتجاه`);
          continue;
        }
      } else await publish();
    } catch (e) {
      notes.push(`${tag}: ${e instanceof Error ? e.message : "تعذّر الإرسال"}`);
      continue;
    }
    notes.push(`${tag}: ${live ? "دخول خبر — بانتظار تأكيد MT5" : "إشارة خبر مراقبة"}`);
    if (!live)
      await notifyOwners(
        `◆ MT5 X DIAB ┃ 📰 صفقة أخبار (مراقبة)\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n${tag}  ·  ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"}  ·  📦 ${s.lot} لوت\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n🎯 الدخول: ${s.entry}\n🛑 الستوب: ${s.stop}\n🏁 الهدف: ${s.target}\n💵 المخاطرة: ${s.riskUsd}$\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n📋 سبب الدخول:\n${s.why.map((w) => "• " + w).join("\n")}`,
      ).catch(() => {});
  }
  return notes.join("\n") || (ev ? `📰 ${ev.title}: نافذة الخبر مفتوحة` : "📰 جاهز");
}
