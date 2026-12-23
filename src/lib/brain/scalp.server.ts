import { recordRejection, observeCandidate } from "@/lib/p8-monitor.server";
import { quotaStart } from "@/lib/trading-session";
import { outcomeOfPnl } from "./htf";
// MT5 X DIAB Scalp runner (metals, M5). Isolated from the swing runner: own signals (strategy "scalp"), own
// switch (scalp_enabled), own limits and P&L; it never reads or blocks swing positions, and swing never blocks it.
import { decideScalp, SCALP, fitLot, valuePerLot } from "@/lib/brain/scalp";
import { crossMetalStillFresh, freshMetalCandles } from "./cross-metal";
import { shadowOutcome } from "@/lib/brain/htf";
import { chandelierBars, chandelierParams, chandelierStop } from "./profit-policy";
import { sendManagedStop } from "./stop-manager.server";
import { parseBrokerCandles } from "@/lib/broker-candles";
import { entryDataBlock } from "@/lib/mt5-entry-safety";
import { ptsTag } from "@/lib/mt5-points";
import { BOT_SYMBOLS, enabledField, symbolOf, type BotSymbol } from "@/lib/symbol-config";
import { recordSessionDeals } from "@/lib/trading-session.server";
import { smartEntryBlock, withCoordinatedEntry } from "./entry-policy.server";
import { newsEntryBlock, newsSafetyTickets } from "./news-protocol.server";
import { newsSafetyQuota } from "./news-protocol";
import { classifyRegime, regimeLine, regimeVerdict } from "./regime";

const AR: Record<string, string> = { XAUUSD: "🥇 ذهب", XAGUSD: "🥈 فضة" };
const FRESH = 60_000;

function frames(payload: unknown, sym: BotSymbol, now: number) {
  const f = (i: string) => parseBrokerCandles(payload, i, now, FRESH, sym);
  const m5 = f("5m"),
    m15 = f("15m"),
    h1 = f("1h"),
    h4 = f("4h"),
    m1 = f("1m");
  if (!m5 || !m15 || !h1 || !h4) return null;
  return { m1: m1 ?? [], m5: m5.slice(0, -1), m15: m15.slice(0, -1), h1: h1.slice(0, -1), h4: h4.slice(0, -1), px: m1?.at(-1)?.close };
}

export async function scalpTick(db: any) {
  const { data: c, error: ce } = await db.from("mt5_control").select("*").eq("id", 1).single();
  if (ce || !c) throw new Error("تعذّر قراءة حالة السكالب");
  const notes: string[] = [];
  const status = async (text: string) => {
    const { error } = await db
      .from("mt5_control")
      .update({ scalp_analysis_status: text, scalp_analysis_at: new Date().toISOString() })
      .eq("id", 1);
    if (error) throw error;
  };
  const mode = c.brain_mode ?? "shadow",
    started = c.trading_started_at as string | null;
  if (!c.scalp_enabled) return status("⚡ السكالب مطفي");
  if (mode === "off") return status("التداول مطفي");
  if (!started) return status("بداية التداول غير مثبتة");
  const live = mode === "live";
  const { data: st } = await db
    .from("mt5_status")
    .select("payload,updated_at")
    .eq("id", 1)
    .maybeSingle();
  const p = st?.payload ?? {},
    now = Date.now(),
    nowSec = Math.floor(now / 1000);
  const positions: any[] = Array.isArray(p.positions) ? p.positions : [];
  const balance = Number(p.balance);
  if (!Number.isFinite(balance) || balance <= 0) return status("رصيد MT5 غير صالح");
  if (entryDataBlock(st, now)) return status("بيانات MT5 غير جاهزة أو قديمة");
  if (live) await recordSessionDeals(db, p);
  const { notifyOwners } = await import("@/lib/mt5-telegram.server");
  const d0 = new Date(now),
    dayStart = quotaStart(
      c,
      Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate()),
      started,
    );
  const scalps = () =>
    db
      .from("brain_signals")
      .select(
        "id,symbol,side,entry,stop,target,sl_pts,lot,created_at,command_id,outcome,resolved_at,broker_ticket,realized_pnl",
      )
      .eq("strategy", "scalp")
      .eq("execution_mode", mode)
      .gte("created_at", started);

  for (const sym of BOT_SYMBOLS) {
    const tag = AR[sym];
    const fr = frames(p, sym, now);
    // Shadow regime: labelled and logged only; never blocks or sizes orders.
    const rg = fr ? classifyRegime(fr.h4, fr.h1) : null;
    // 1) Resolve this symbol's open scalps from ticket-confirmed broker P&L (live) or candles (shadow).
    const { data: open, error: oe } = await scalps().eq("symbol", sym).is("outcome", null);
    if (oe) throw oe;
    for (const s of open ?? []) {
      let o: string | null = null,
        pnl: number | null = null,
        ticket = 0;
      if (live) {
        const { data: cmd } = await db
          .from("mt5_commands")
          .select("status,result,ticket")
          .eq("id", s.command_id)
          .maybeSingle();
        if (!cmd) {
          if (now - Date.parse(s.created_at) > 180_000) o = "rejected";
        } else if (["pending", "leased", "unknown"].includes(cmd.status)) continue;
        else if (cmd.status !== "executed") o = "rejected";
        else {
          ticket = Number(cmd.result?.ticket ?? cmd.ticket);
          if (!ticket || positions.some((x) => Number(x.ticket) === ticket)) continue;
          const { data: rows } = await db
            .from("mt5_trade_pnl")
            .select("profit")
            .eq("session_started_at", started)
            .eq("ticket", ticket);
          if (!rows?.length) continue;
          pnl = +rows.reduce((n: number, x: any) => n + Number(x.profit), 0).toFixed(2);
          o = outcomeOfPnl(pnl);
        }
      } else if (fr) {
        o = shadowOutcome(
          { side: s.side, stop: Number(s.stop), target: Number(s.target) },
          fr.m5.filter((b) => b.time * 1000 > Date.parse(s.created_at)),
        );
      }
      if (!o) continue;
      await db
        .from("brain_signals")
        .update({
          outcome: o,
          resolved_at: new Date().toISOString(),
          ...(ticket ? { broker_ticket: ticket } : {}),
          ...(pnl != null ? { realized_pnl: pnl } : {}),
        })
        .eq("id", s.id)
        .is("outcome", null);
    }
    // 2) Manage only the scalp's own ticket: stop to entry at +1R (TP sits on the broker order).
    const { data: still } = await scalps().eq("symbol", sym).is("outcome", null);
    const sig = still?.[0];
    if (sig && live && fr) {
      const { data: cmd } = await db
        .from("mt5_commands")
        .select("status,result,ticket")
        .eq("id", sig.command_id)
        .maybeSingle();
      const own = cmd?.status === "executed" ? Number(cmd.result?.ticket ?? cmd.ticket) : 0;
      const pos = positions.find(
        (x) => own && Number(x.ticket) === own && symbolOf(x.symbol) === sym,
      );
      const px = Number(pos?.price_current) || fr.px;
      if (pos && px) {
        // P8 Mode E: no partial close; nothing moves before +1R, then lock entry and trail 1.5 ATR. Tighten only.
        const t0 = Math.floor(Date.parse(sig.created_at) / 1000);
        const nsl = chandelierStop({
          side: sig.side,
          entry: Number(pos.price_open) || Number(sig.entry),
          price: px,
          slPts: Number(sig.sl_pts),
          curSl: Number(pos.sl) || 0,
          atrBars: fr.m15,
          barsSinceEntry: chandelierBars(fr.m1, fr.m15, t0, Date.now() / 1000),
          digits: sym === "XAGUSD" ? Number(p.instruments?.XAGUSD?.digits ?? 3) : 2,
          ...chandelierParams(sym),
        });
        await sendManagedStop(db, { ticket: Number(pos.ticket), symbol: sym, sl: nsl, comment: `brain scalp protect ${pos.ticket}` });
      }
    }
    if (sig) {
      notes.push(`${tag}: صفقة سكالب مفتوحة — إدارة فقط`);
      continue;
    }
    // P8: silver scalp takes no new entries (gold only); an already open silver scalp stays managed above.
    if ((sym as string) === "XAGUSD") {
      notes.push(`${tag}: سكالب الفضة متوقف (نظام P8 — ذهب فقط)`);
      continue;
    }
    // 3) New scalp entry: once per closed M5 bar, inside the first 2 minutes.
    if (c.emergency_stop) {
      notes.push(`${tag}: إيقاف الطوارئ مفعّل`);
      continue;
    }
    if (!c[enabledField(sym)]) {
      notes.push(`${tag}: الرمز مطفي`);
      continue;
    }
    if (!fr) {
      notes.push(`${tag}: شموع 5د/15د/1H/4H غير حديثة — حدّث الإكسبرت`);
      continue;
    }
    const lastBar = fr.m5.at(-1)!,
      closeAt = lastBar.time + 300;
    if (nowSec < closeAt || nowSec - closeAt > SCALP.entryWindowSec) {
      notes.push(`${tag}: انتظار إغلاق شمعة 5د`);
      continue;
    }
    const { data: today, error: te } = await scalps().gte("created_at", dayStart);
    if (te) throw te;
    // A small pre-news safety close is not a strategy loss and returns one slot at most.
    const { tradesToday, lossesToday } = newsSafetyQuota(today ?? [], sym, await newsSafetyTickets(db, dayStart));
    const d = decideScalp({
      ...fr,
      peer: freshMetalCandles(p, sym === "XAUUSD" ? "XAGUSD" : "XAUUSD", "5m", now),
      nowSec,
      balance,
      tradesToday,
      lossesToday,
      symbol: sym,
      ...(p.instruments?.[sym] ? { instrument: p.instruments[sym] } : {}),
    });
    if (!d.signal) {
      notes.push(`${tag}: ${d.reason}`);
      continue;
    }
    const s = d.signal,
      commandId = live ? crypto.randomUUID() : null;
    const observed = { symbol: sym, strategy: "scalp", side: s.side, entry: s.entry, slPts: s.slPts, barTime: s.barTime };
    let smartReason = "smart_entry_block";
    const smart = await smartEntryBlock(db, sym, s.side, fr.m5, s.slPts, nowSec, false, (reason) => { smartReason = reason; });
    if (smart) {
      if (live) await observeCandidate(db, observed, smart, smartReason);
      notes.push(`${tag}: ${smart}`);
      continue;
    }
    const needsPeer = !decideScalp({
      ...fr,
      nowSec,
      balance,
      tradesToday,
      lossesToday,
      symbol: sym,
      ...(p.instruments?.[sym] ? { instrument: p.instruments[sym] } : {}),
    }).signal;
    if (live) {
      const [{ data: ctl }, { data: latest }] = await Promise.all([
        db.from("mt5_control").select("*").eq("id", 1).single(),
        db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle(),
      ]);
      if (
        !ctl ||
        ctl.trading_started_at !== started ||
        ctl.emergency_stop ||
        !ctl.scalp_enabled ||
        !ctl[enabledField(sym)] ||
        ctl.brain_mode !== "live" ||
        entryDataBlock(latest, Date.now()) ||
        !frames(latest?.payload, sym, Date.now()) ||
        (needsPeer &&
          !crossMetalStillFresh(latest?.payload, sym, s.side, 300, s.barTime, Date.now()))
      ) {
        notes.push(`${tag}: توقّف الإرسال — تغيّرت الحالة أو البيانات`);
        continue;
      }
    }
    const publish = async () => {
      const news = await newsEntryBlock();
      if (news) {
        if (live) await recordRejection(db, observed, "news_freeze", { source: "cloud", message: news });
        throw new Error(news);
      }
      if (live) {
        const { data: latest, error: riskError } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
        const spec = latest?.payload?.instruments?.[sym];
        const v = valuePerLot(sym, spec);
        if (riskError || entryDataBlock(latest, Date.now()) || !v || fitLot(s.slPts, v, Number(latest?.payload?.balance) * 0.04, s.lot, spec) !== s.lot) throw new Error("تغيّرت ميزانية المخاطرة — لم يُرسل الدخول");
      }
      const signalId = crypto.randomUUID();
      const { error: se } = await db.from("brain_signals").insert({
        id: signalId,
        command_id: commandId,
        execution_mode: mode,
        strategy: "scalp",
        bar_time: s.barTime,
        symbol: sym,
        side: s.side,
        type: "fvg",
        regime: s.side === "long" ? "trend_up" : "trend_down",
        entry: s.entry,
        stop: s.stop,
        target: s.target,
        sl_pts: s.slPts,
        planned_risk_usd: s.riskUsd,
        score: s.score,
        lot: s.lot,
        why: [
          ...s.why,
          ...(rg ? [regimeLine(rg), `مراقبة: ${regimeVerdict(rg, s.side) ?? "مسموح"}`] : []),
        ].join(" | "),
      });
      if (se?.code === "23505") return; // another tick already took this M5 bar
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
          comment: `brain scalp ${ptsTag(s.entry, s, digits)}`,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        });
        if (error) {
          await db
            .from("brain_signals")
            .update({ outcome: "rejected", resolved_at: new Date().toISOString() })
            .eq("id", signalId);
          throw error;
        }
      }
    };
    if (live) {
      let blocked = "";
      if (!await withCoordinatedEntry(db, sym, s.side, started, publish, false, "scalp", (reason) => { blocked = reason; }, (reason) => recordRejection(db, observed, reason, { source: "cloud" }))) {
        notes.push(blocked ? `${tag}: ${blocked} — انتظار تأمين السوينغ المعاكس` : `${tag}: انتظار تأمين الصفقة بنفس الاتجاه أو تأكيد الأمر السابق`);
        continue;
      }
    } else await publish();
    notes.push(`${tag}: ${live ? "إشارة سكالب — بانتظار تأكيد MT5" : "إشارة سكالب مراقبة"}`);
    if (!live)
      await notifyOwners(
        `◆ MT5 X DIAB ┃ ⚡ صفقة سكالب جديدة${live ? "" : " (مراقبة)"}\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n${tag}  ·  ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"}  ·  📦 ${s.lot} لوت\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n🎯 الدخول: ${s.entry}\n🛑 الستوب: ${s.stop}\n🏁 الهدف: ${s.target}  (${(Math.abs(s.target - s.entry) / s.slPts).toFixed(1)}R)\n💵 المخاطرة: ${s.riskUsd}$\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n📋 سبب الدخول:\n${s.why.map((w) => "• " + w).join("\n")}${live ? "\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n⏳ بانتظار تأكيد MT5" : ""}`,
      ).catch(() => {});
  }
  await status(notes.join("\n") || "⚡ السكالب جاهز");
}
