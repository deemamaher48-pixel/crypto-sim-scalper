// MT5 X DIAB SMC runner (gold only): 4H trend + 1H BOS/retest. brain_mode "live" sends MT5 orders, "shadow" only logs, "off" stops.
import { decideConfluence } from "@/lib/brain/confluence";
import { htfBreakEven, htfPartialLot, htfTrail, riskBrake, shadowOutcome, HTF } from "@/lib/brain/htf";
import { entryDataBlock } from "@/lib/mt5-entry-safety";
import { ptsTag } from "@/lib/mt5-points";
import { symbolOf } from "@/lib/symbol-config";

const SYMS = ["XAUUSD"] as const;
const AR: Record<string, string> = { XAUUSD: "🥇 ذهب" };
const TYPE_AR: Record<string, string> = { fvg: "🧠 SMC+ICT (FVG)", ob: "🧠 SMC+ICT (Order Block)" };
const BRAKE_AR: Record<string, string> = { daily_loss: "وصلنا حد الخسارة اليومي 3%", weekly_loss: "وصلنا حد الخسارة الأسبوعي 6%", two_losses_wait_4h: "خسارتين ورا بعض — منستنى شمعة 4H جديدة" };
const t = (x: string) => TYPE_AR[x] ?? x;

/** Realised USD of a resolved signal (win = target distance, loss = stop distance). */
function pnlOf(s: any) {
  const v = HTF.valuePerLotPt, lot = Number(s.lot) || 0;
  if (s.outcome === "win") return Math.abs(Number(s.target) - Number(s.entry)) * lot * v;
  if (s.outcome === "loss") return -Math.abs(Number(s.entry) - Number(s.stop)) * lot * v;
  return 0;
}

export async function brainShadowTick(db: any) {
  const { data: ctl } = await db.from("mt5_control").select("brain_mode,emergency_stop,gold_enabled").eq("id", 1).maybeSingle();
  const mode = ctl?.brain_mode ?? "shadow";
  if (mode === "off") return;
  const live = mode === "live";
  const { loadGoldKlines } = await import("@/functions/gold.functions");
  const { notifyOwners } = await import("@/lib/mt5-telegram.server");
  const { data: st } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
  const p = st?.payload ?? {};
  const positions: any[] = Array.isArray(p.positions) ? p.positions : [];
  const balance = typeof p.balance === "number" ? p.balance : 500;
  const nowSec = Math.floor(Date.now() / 1000);
  const now = new Date();
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const weekStart = dayStart - ((now.getUTCDay() + 6) % 7) * 86400_000;
  for (const sym of SYMS) {
    let dataOk = false; // candle outages are reported once by the candles watchdog, not per tick
    try {
      const L = (interval: string) => loadGoldKlines({ interval }).then((r) => r.rows);
      const [m15, h1raw, h4raw] = await Promise.all([L("15m"), L("1h"), L("4h")]);
      dataOk = true;
      const h1 = h1raw.slice(0, -1), h4 = h4raw.slice(0, -1); // closed bars only
      const symPos = positions.filter((x) => symbolOf(x.symbol) === sym), brokerOpen = symPos.length > 0;
      // Resolve open signals from broker candles; live ones only once the broker position is gone.
      const { data: open } = await db.from("brain_signals").select("id,symbol,side,type,entry,stop,target,sl_pts,lot,created_at").eq("symbol", sym).is("outcome", null);
      for (const s of open ?? []) {
        const after = m15.filter((b) => b.time * 1000 > new Date(s.created_at).getTime());
        let o: string | null = shadowOutcome({ side: s.side, stop: Number(s.stop), target: Number(s.target) }, after);
        if (live) {
          if (brokerOpen) continue;
          if (!o && Date.now() - new Date(s.created_at).getTime() > 3 * 60_000) o = "closed";
        }
        if (!o) continue;
        const { data: upd } = await db.from("brain_signals").update({ outcome: o, resolved_at: new Date().toISOString() }).eq("id", s.id).is("outcome", null).select("id");
        if (!upd?.length || live) continue; // live closes are announced by the broker snapshot message
        const exit = o === "win" ? s.target : s.stop, usd = pnlOf({ ...s, outcome: o });
        await notifyOwners(`👁️ MT5 X DIAB ┃ نتيجة مراقبة\n━━━━━━━━━━━━━━\n${AR[sym]} ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"} ┃ ${t(s.type)}\n${o === "win" ? "✅ ضربت الهدف" : "❌ ضربت الستوب"} ┃ ${usd >= 0 ? "+" : ""}${usd.toFixed(2)}$ (افتراضي)\n🎯 ${s.entry} ← ${exit}`);
      }
      // Ride the Wave: at +1R close 50% (lot steps permitting) and secure entry; from +1.5R trail 1H structure, tighten only.
      if (live && brokerOpen && open?.length) {
        const sig = open[0], px = m15.at(-1)!.close;
        for (const pos of symPos) {
          const base = { side: sig.side, entry: Number(pos.price_open) || Number(sig.entry), slPts: Number(sig.sl_pts), price: px, curSl: Number(pos.sl) || 0 };
          const be = htfBreakEven(base), nsl = htfTrail({ ...base, h1 }) ?? be;
          const partial = htfPartialLot({ ...base, volume: Number(pos.volume) || 0 });
          const jobs: string[] = [];
          if (partial != null) {
            const comment = `brain partial ${sig.id}`;
            // One automatic partial per signal/ticket, including failed requests (failures already alert the owner).
            const { data: existing } = await db.from("mt5_commands").select("id").eq("ticket", pos.ticket).eq("action", "CLOSE_PARTIAL").eq("comment", comment).limit(1);
            if (!existing?.length) {
              const { error: pErr } = await db.from("mt5_commands").insert({ action: "CLOSE_PARTIAL", symbol: sym, ticket: pos.ticket, lot: partial, status: "pending", comment, expires_at: new Date(Date.now() + 30_000).toISOString() });
              if (pErr) throw pErr;
              jobs.push(`✂️ طلب سكّر ${partial} لوت (50% تقريباً)`);
            }
          }
          if (nsl != null) {
            const { data: recent } = await db.from("mt5_commands").select("id").eq("ticket", pos.ticket).eq("action", "BREAKEVEN").gte("created_at", new Date(Date.now() - 300_000).toISOString()).limit(1);
            if (!recent?.length) {
              const { error: mErr } = await db.from("mt5_commands").insert({ action: "BREAKEVEN", symbol: sym, ticket: pos.ticket, sl: nsl, status: "pending", comment: `brain trail ${pos.ticket}`, expires_at: new Date(Date.now() + 30_000).toISOString() });
              if (mErr) throw mErr;
              jobs.push(`${be != null && nsl === be ? "🛡️ طلب نقل الوقف للتعادل" : "🔐 طلب ملاحقة الستوب خلف هيكل 1H"}: ${nsl}`);
            }
          }
          if (jobs.length) await notifyOwners(`🏄 MT5 X DIAB ┃ ركوب الموجة\n━━━━━━━━━━━━━━\n${AR[sym]} ┃ 🎫 ${pos.ticket}\n${jobs.join("\n")}\n━━━━━━━━━━━━━━\n⏳ التنفيذ بانتظار تأكيد MT5`).catch(() => {});
        }
      }
      // New entries: one per symbol, at most 2 open overall, only right after an hourly close.
      const { data: still } = await db.from("brain_signals").select("id,symbol").is("outcome", null);
      if (brokerOpen || (still ?? []).some((x: any) => x.symbol === sym)) continue;
      if ((still?.length ?? 0) >= HTF.maxOpen || positions.length >= HTF.maxOpen) continue;
      const lastClose = (h1.at(-1)?.time ?? 0) + 3600;
      if (nowSec - lastClose > HTF.entryWindowSec || nowSec < lastClose) continue;
      const { data: dup } = await db.from("brain_signals").select("id").eq("symbol", sym).gte("created_at", new Date(lastClose * 1000).toISOString()).limit(1);
      if (dup?.length) continue;
      if (live && (ctl?.emergency_stop || ctl?.gold_enabled === false)) continue;
      // Strict brakes from realised results.
      const { data: done } = await db.from("brain_signals").select("symbol,outcome,entry,stop,target,lot,resolved_at").not("outcome", "is", null).gte("resolved_at", new Date(weekStart).toISOString()).order("resolved_at", { ascending: true });
      const res = (done ?? []).filter((s: any) => s.outcome === "win" || s.outcome === "loss");
      const todayPnl = res.filter((s: any) => Date.parse(s.resolved_at) >= dayStart).reduce((a: number, s: any) => a + pnlOf(s), 0);
      const weekPnl = res.reduce((a: number, s: any) => a + pnlOf(s), 0);
      const mine = res.filter((s: any) => s.symbol === sym).slice(-2);
      const lastTwoLossAt = mine.length === 2 && mine.every((s: any) => s.outcome === "loss") ? Math.floor(Date.parse(mine[1].resolved_at) / 1000) : null;
      const brake = riskBrake({ balance, todayPnl, weekPnl, lastTwoLossAt, nowSec });
      if (brake) {
        const { data: ok } = await db.rpc("mt5_rate_hit", { p_bucket: `alert:brake:${sym}:${brake}`, p_max: 1, p_window_sec: 4 * 3600 });
        if (ok === true) await notifyOwners(`⏸️ MT5 X DIAB ┃ وقف حماية\n━━━━━━━━━━━━━━\n${AR[sym]} — ${BRAKE_AR[brake]}`).catch(() => {});
        continue;
      }
      const { count: tradesToday } = await db.from("brain_signals").select("id", { count: "exact", head: true }).eq("symbol", sym).gte("created_at", new Date(dayStart).toISOString());
      const stopped = (done ?? []).filter((x: any) => x.outcome === "loss" && Date.parse(x.resolved_at) >= dayStart).map((x: any) => ({ side: (Number(x.target) > Number(x.entry) ? "long" : "short") as "long" | "short", entry: Number(x.entry), stop: Number(x.stop) }));
      const d = decideConfluence({ h4, h1, m15: m15.slice(0, -1), nowSec, balance, tradesToday: tradesToday ?? 0, stopped });
      if (!d.signal) { console.log("htf", sym, d.reason); continue; }
      const s = d.signal;
      if (live) {
        const { data: latest, error: lErr } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
        const block = lErr ? "mt5_snapshot_stale" : entryDataBlock(latest, Date.now());
        if (block) { console.log("brain blocked", sym, block); continue; }
        const { error } = await db.from("mt5_commands").insert({
          action: s.side === "long" ? "BUY" : "SELL", symbol: sym, lot: s.lot, sl: s.stop, tp: s.target, status: "pending",
          comment: `brain ${s.type} ${ptsTag(s.entry, { stop: s.stop, target: s.target })}`, expires_at: new Date(Date.now() + 60_000).toISOString(),
        });
        if (error) throw error;
      }
      await db.from("brain_signals").insert({ symbol: sym, side: s.side, type: s.type, regime: s.side === "long" ? "trend_up" : "trend_down", entry: s.entry, stop: s.stop, target: s.target, sl_pts: s.slPts, score: (s as any).score ?? 0, lot: s.lot, why: s.why.join(" | ") });
      const rr = (Math.abs(s.target - s.entry) / s.slPts).toFixed(1);
      await notifyOwners(`${live ? "⚡ MT5 X DIAB ┃ إشارة دخول" : "👁️ MT5 X DIAB ┃ إشارة مراقبة (بلا صفقة)"}\n━━━━━━━━━━━━━━\n${AR[sym]} ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"} ┃ ${t(s.type)}\n\n🎯 دخول: ${s.entry}\n🛑 ستوب: ${s.stop}\n🏁 هدف: ${s.target} (${rr}R)\n📦 لوت ${s.lot} ┃ مخاطرة ${s.riskUsd}$\n\n${s.why.join("\n")}\n📅 صفقة اليوم ${(tradesToday ?? 0) + 1}/${HTF.maxPerDay}\n📉 اليوم: ${todayPnl.toFixed(2)}$ ┃ الحد −${(balance * HTF.dailyLossPct).toFixed(0)}$${live ? "\n━━━━━━━━━━━━━━\n⏳ الأمر بالطريق لـ MT5…" : ""}`);
    } catch (e) {
      console.error("brain", sym, e);
      if (live && dataOk && (await db.rpc("mt5_rate_hit", { p_bucket: `alert:brain_err:${sym}`, p_max: 1, p_window_sec: 1800 }).then((r: any) => r.data === true, () => false))) {
        await notifyOwners(`🚨 MT5 X DIAB ┃ خطأ\n━━━━━━━━━━━━━━\n${AR[sym]} — ما انفتحت صفقة`).catch(() => {});
      }
    }
  }
}
