import { HTF } from "./htf";
import { quotaStart } from "@/lib/trading-session";
import { outcomeOfPnl } from "./htf";
// MT5 X DIAB Momentum runner (metals, M15 breakouts). Own silo like scalp: strategy "momentum", "brain mom" comments,
// own switch (momentum_enabled), limits and P&L; it never reads or blocks swing/scalp positions.
import { decideMomentum, MOMENTUM } from "@/lib/brain/momentum";
import { crossMetalStillFresh, freshMetalCandles } from "./cross-metal";
import { htfBreakEven, htfPartialLot, shadowOutcome } from "@/lib/brain/htf";
import { fibManage } from "@/lib/brain/fib-live.server";
import { parseBrokerCandles } from "@/lib/broker-candles";
import { entryDataBlock } from "@/lib/mt5-entry-safety";
import { ptsTag } from "@/lib/mt5-points";
import { BOT_SYMBOLS, enabledField, symbolOf, type BotSymbol } from "@/lib/symbol-config";
import { recordSessionDeals } from "@/lib/trading-session.server";
import { smartEntryBlock, withCoordinatedEntry } from "./entry-policy.server";
import { classifyRegime, regimeLine, regimeVerdict } from "./regime";

const AR: Record<string, string> = { XAUUSD: "🥇 ذهب", XAGUSD: "🥈 فضة" };
const FRESH = 60_000;

function frames(payload: unknown, sym: BotSymbol, now: number) {
  const f = (i: string) => parseBrokerCandles(payload, i, now, FRESH, sym);
  const m15 = f("15m"),
    h1 = f("1h"),
    h4 = f("4h"),
    m1 = f("1m");
  if (!m15 || !h1 || !h4) return null;
  return { m15: m15.slice(0, -1), h1: h1.slice(0, -1), h4: h4.slice(0, -1), px: m1?.at(-1)?.close ?? m15.at(-1)?.close };
}

export async function momentumTick(db: any) {
  const { data: c, error: ce } = await db.from("mt5_control").select("*").eq("id", 1).single();
  if (ce || !c) throw new Error("تعذّر قراءة حالة الانفجارات");
  const notes: string[] = [];
  const status = async (text: string) => {
    const { error } = await db
      .from("mt5_control")
      .update({ momentum_analysis_status: text, momentum_analysis_at: new Date().toISOString() })
      .eq("id", 1);
    if (error) throw error;
  };
  const mode = c.brain_mode ?? "shadow",
    started = c.trading_started_at as string | null;
  if (!c.momentum_enabled) return status("🚀 الانفجارات مطفية");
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
  const moms = () =>
    db
      .from("brain_signals")
      .select(
        "id,symbol,side,entry,stop,target,sl_pts,lot,created_at,command_id,outcome,resolved_at",
      )
      .eq("strategy", "momentum")
      .eq("execution_mode", mode)
      .gte("created_at", started);

  for (const sym of BOT_SYMBOLS) {
    const tag = AR[sym];
    const fr = frames(p, sym, now);
    // Shadow regime: labelled and logged only; never blocks or sizes orders.
    const rg = fr ? classifyRegime(fr.h4, fr.h1) : null;
    if (rg) notes.push(`${tag}: ${regimeLine(rg)}`);
    // 1) Resolve this symbol's open momentum trades from ticket-confirmed broker P&L (live) or candles (shadow).
    const { data: open, error: oe } = await moms().eq("symbol", sym).is("outcome", null);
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
          fr.m15.filter((b) => b.time * 1000 > Date.parse(s.created_at)),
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
    // 2) Manage only the momentum trade's own ticket: stop to entry at +1R (TP sits on the broker order).
    const { data: still } = await moms().eq("symbol", sym).is("outcome", null);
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
      const px = fr.px;
      if (pos && px) {
        const be = htfBreakEven({
          side: sig.side,
          entry: Number(pos.price_open) || Number(sig.entry),
          slPts: Number(sig.sl_pts),
          price: px,
          curSl: Number(pos.sl) || 0,
          digits: sym === "XAGUSD" ? Number(p.instruments?.XAGUSD?.digits ?? 3) : 2,
        });
        // TP1: close half (0.01 of 0.02) once at +1R; the rest runs to the broker TP.
        const partial = htfPartialLot({
          side: sig.side,
          entry: Number(pos.price_open) || Number(sig.entry),
          slPts: Number(sig.sl_pts),
          price: px,
          volume: Number(pos.volume) || 0,
        });
        if (partial != null) {
          const pc = `brain mom partial ${sig.id}`;
          const { data: done } = await db
            .from("mt5_commands")
            .select("id")
            .eq("ticket", pos.ticket)
            .eq("action", "CLOSE_PARTIAL") // one partial per ticket
            .limit(1);
          if (!done?.length) {
            const { error } = await db.from("mt5_commands").insert({
              action: "CLOSE_PARTIAL",
              symbol: sym,
              ticket: pos.ticket,
              lot: partial,
              status: "pending",
              comment: pc,
              expires_at: new Date(now + 30_000).toISOString(),
            });
            if (error) throw error;
            await notifyOwners(
              `🎯 MT5 X DIAB ┃ انفجار\n━━━━━━━━━━━━━━\n${tag} ┃ 🎫 ${pos.ticket}\n✂️ الهدف الأول (+1R): طلب سكّر ${partial} لوت\n⏳ بانتظار تأكيد MT5`,
            ).catch(() => {});
          }
        }
        await fibManage(db, {
          tag: "mom",
          sym,
          pos,
          side: sig.side,
          entry: Number(pos.price_open) || Number(sig.entry),
          slPts: Number(sig.sl_pts),
          price: px,
          bars: fr.m15,
          digits: sym === "XAGUSD" ? Number(p.instruments?.XAGUSD?.digits ?? 3) : 2,
        });
        if (be != null) {
          const { data: recent } = await db
            .from("mt5_commands")
            .select("id")
            .eq("ticket", pos.ticket)
            .eq("action", "BREAKEVEN")
            .gte("created_at", new Date(now - 300_000).toISOString())
            .limit(1);
          if (!recent?.length) {
            const { error } = await db.from("mt5_commands").insert({
              action: "BREAKEVEN",
              symbol: sym,
              ticket: pos.ticket,
              sl: be,
              status: "pending",
              comment: `brain mom be ${pos.ticket}`,
              expires_at: new Date(now + 30_000).toISOString(),
            });
            if (error) throw error;
            // BE is silent (owner rule): only failures alert.
          }
        }
      }
    }
    if (sig) {
      notes.push(`${tag}: صفقة انفجار مفتوحة — إدارة فقط`);
      continue;
    }
    // 3) New momentum entry: once per closed M15 bar, inside the first 3 minutes.
    if (c.emergency_stop) {
      notes.push(`${tag}: إيقاف الطوارئ مفعّل`);
      continue;
    }
    if (!c[enabledField(sym)]) {
      notes.push(`${tag}: الرمز مطفي`);
      continue;
    }
    if (!fr) {
      notes.push(`${tag}: شموع 15د/1H/4H غير حديثة — حدّثي الإكسبرت`);
      continue;
    }
    const lastBar = fr.m15.at(-1)!,
      closeAt = lastBar.time + 900;
    if (nowSec < closeAt || nowSec - closeAt > MOMENTUM.entryWindowSec) {
      notes.push(`${tag}: انتظار إغلاق شمعة 15د`);
      continue;
    }
    const { data: today, error: te } = await moms().gte("created_at", dayStart);
    if (te) throw te;
    const tradesToday = (today ?? []).filter(
      (x: any) => x.symbol === sym && x.outcome !== "rejected" && x.outcome !== "closed",
    ).length;
    const lossesToday = (today ?? []).filter(
      (x: any) => x.symbol === sym && x.outcome === "loss",
    ).length;
    const d = decideMomentum({
      m15: fr.m15,
      h1: fr.h1,
      h4: fr.h4,
      peer: freshMetalCandles(p, sym === "XAUUSD" ? "XAGUSD" : "XAUUSD", "15m", now),
      nowSec,
      balance: Math.max(balance, HTF.riskBaseBalance),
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
    const smart = await smartEntryBlock(db, sym, s.side, fr.m15, s.slPts, nowSec);
    if (smart) {
      notes.push(`${tag}: ${smart}`);
      continue;
    }
    const needsPeer = !decideMomentum({
      m15: fr.m15,
      h1: fr.h1,
      h4: fr.h4,
      nowSec,
      balance: Math.max(balance, HTF.riskBaseBalance),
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
        !ctl.momentum_enabled ||
        !ctl[enabledField(sym)] ||
        ctl.brain_mode !== "live" ||
        entryDataBlock(latest, Date.now()) ||
        !frames(latest?.payload, sym, Date.now()) ||
        (needsPeer &&
          !crossMetalStillFresh(latest?.payload, sym, s.side, 900, s.barTime, Date.now(), true))
      ) {
        notes.push(`${tag}: توقّف الإرسال — تغيّرت الحالة أو البيانات`);
        continue;
      }
    }
    const publish = async () => {
      const signalId = crypto.randomUUID();
      const { error: se } = await db.from("brain_signals").insert({
        id: signalId,
        command_id: commandId,
        execution_mode: mode,
        strategy: "momentum",
        bar_time: s.barTime,
        symbol: sym,
        side: s.side,
        type: "breakout",
        regime: s.side === "long" ? "trend_up" : "trend_down",
        entry: s.entry,
        stop: s.stop,
        target: s.target,
        sl_pts: s.slPts,
        score: s.score,
        lot: s.lot,
        why: [
          ...s.why,
          ...(rg ? [regimeLine(rg), `مراقبة: ${regimeVerdict(rg, s.side) ?? "مسموح"}`] : []),
        ].join(" | "),
      });
      if (se?.code === "23505") return; // another tick already took this M15 bar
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
          comment: `brain mom ${ptsTag(s.entry, s, digits)}`,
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
      if (!await withCoordinatedEntry(db, sym, s.side, started, publish)) {
        notes.push(`${tag}: انتظار تأمين الصفقة بنفس الاتجاه أو تأكيد الأمر السابق`);
        continue;
      }
    } else await publish();
    notes.push(`${tag}: ${live ? "إشارة انفجار — بانتظار تأكيد MT5" : "إشارة انفجار مراقبة"}`);
    if (!live)
      await notifyOwners(
        `🚀 MT5 X DIAB ┃ انفجار ${live ? "" : "(مراقبة)"}\n━━━━━━━━━━━━━━\n${tag} ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"} ┃ لوت ${s.lot}\n🎯 دخول ${s.entry}\n🛑 ستوب ${s.stop} ┃ ✅ هدف ${s.target}\n💵 مخاطرة ${s.riskUsd}$ ┃ 1:${MOMENTUM.minRR}\n━━━━━━━━━━━━━━\n${s.why.join("\n")}${live ? "\n⏳ بانتظار تأكيد MT5" : ""}`,
      ).catch(() => {});
  }
  await status(notes.join("\n") || "🚀 الانفجارات جاهزة");
}
