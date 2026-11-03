// New brain runner (the only entry system). brain_mode: "live" sends real MT5 orders, "shadow" only logs, "off" stops.
import { brainDecide, brainRunnerSl, riskLot, shadowOutcome, type BrainSym } from "@/lib/brain/brain";
import { entryDataBlock } from "@/lib/mt5-entry-safety";
import { ptsTag } from "@/lib/mt5-points";
import { symbolOf } from "@/lib/symbol-config";

const SYMS: BrainSym[] = ["XAUUSD", "US100", "GER30"];
const AR: Record<string, string> = { XAUUSD: "🥇 ذهب", US100: "📈 ناسداك", GER30: "🇩🇪 داكس" };
const ON: Record<string, string> = { XAUUSD: "gold_enabled", US100: "nas_enabled", GER30: "dax_enabled" };
const TYPE_AR: Record<string, string> = { sweep: "🪤 كسر كاذب (سحب سيولة)", trend: "📐 ارتداد مع الترند", breakout: "🚀 كسر نطاق", range: "↔️ ارتداد من حافة النطاق", opening: "🔔 كسر نطاق الافتتاح" };
const REG_AR: Record<string, string> = { trend_up: "ترند صاعد", trend_down: "ترند هابط", range: "نطاق", explosion: "انفجار", dead: "سوق ميت" };
const t = (x: string) => TYPE_AR[x] ?? x;

export async function brainShadowTick(db: any) {
  const { data: ctl } = await db.from("mt5_control").select("brain_mode,emergency_stop,gold_enabled,nas_enabled,dax_enabled").eq("id", 1).maybeSingle();
  const mode = ctl?.brain_mode ?? "shadow";
  if (mode === "off") return;
  const live = mode === "live";
  const { loadGoldKlines } = await import("@/functions/gold.functions");
  const { notifyOwners, notifyFollowers } = await import("@/lib/mt5-telegram.server");
  const { data: st } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
  const p = st?.payload ?? {};
  const positions: any[] = Array.isArray(p.positions) ? p.positions : [];
  const balance = typeof p.balance === "number" ? p.balance : 500;
  for (const sym of SYMS) {
    try {
      const L = (interval: string) => loadGoldKlines({ interval, symbol: sym }).then((r) => r.rows.slice(0, -1));
      const [m1, m5, m15, h1] = await Promise.all([L("1m"), L("5m"), L("15m"), L("1h")]);
      if (m1.length < 40) continue;
      const brokerOpen = positions.filter((x) => symbolOf(x.symbol) === sym).length > 0;
      // Resolve open signals: target/stop from broker candles; live ones only once the broker position is gone.
      const { data: open } = await db.from("brain_signals").select("id,side,type,entry,stop,target,sl_pts,lot,created_at").eq("symbol", sym).is("outcome", null);
      for (const s of open ?? []) {
        const after = m1.filter((b) => b.time * 1000 > new Date(s.created_at).getTime());
        let o: string | null = shadowOutcome({ side: s.side, stop: Number(s.stop), target: Number(s.target) }, after);
        if (live) {
          if (brokerOpen) continue;
          if (!o && Date.now() - new Date(s.created_at).getTime() > 3 * 60_000) o = "closed"; // closed on MT5 (manual/other)
        }
        if (!o) continue;
        const { data: upd } = await db.from("brain_signals").update({ outcome: o, resolved_at: new Date().toISOString() }).eq("id", s.id).is("outcome", null).select("id");
        if (!upd?.length) continue;
        const mins = Math.round((Date.now() - new Date(s.created_at).getTime()) / 60000);
        const exit = o === "win" ? s.target : s.stop;
        const pts = Math.abs(Number(exit) - Number(s.entry)).toFixed(2);
        // Live closes are announced once by the broker-snapshot message (real $ result); shadow keeps its own summary.
        if (!live) {
          const res = o === "win" ? `✅ ضربت الهدف +${pts} نقطة` : `❌ ضربت الستوب -${pts} نقطة`;
          await notifyOwners(`👁️ MT5 X DIAB ┃ نتيجة مراقبة\n━━━━━━━━━━━━━━\n${AR[sym]} ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"} ┃ ${t(s.type)}\n${res}\n🎯 ${s.entry} ← ${exit}\n⏱️ ${mins} دقيقة`);
        }
        if (live) await notifyFollowers(`🏁 ${AR[sym]} ${o === "win" ? "🟢 ربح — الهدف" : o === "loss" ? "🔴 ستوب" : "انسكرت"}`).catch(() => {});
      }
      // Wave riding on live brain positions: no break-even, trail from +1.5×SL; one command per ticket per minute.
      if (live && brokerOpen && open?.length) {
        const sig = open[0], px = m1.at(-1)!.close;
        for (const pos of positions.filter((x) => symbolOf(x.symbol) === sym)) {
          const entry = Number(pos.price_open) || Number(sig.entry), slPts = Number(sig.sl_pts);
          const nsl = brainRunnerSl({ side: sig.side, entry, slPts, price: px, curSl: Number(pos.sl) || 0 });
          if (nsl == null) continue;
          const since = new Date(Date.now() - 60_000).toISOString();
          const { data: recent } = await db.from("mt5_commands").select("id").eq("ticket", pos.ticket).eq("action", "BREAKEVEN").gte("created_at", since).limit(1);
          if (recent?.length) continue;
          const first = !(Number(pos.sl) > 0 && (Number(pos.sl) - entry) * (sig.side === "long" ? 1 : -1) >= 0); // SL was still behind entry
          const { error: mErr } = await db.from("mt5_commands").insert({ action: "BREAKEVEN", symbol: sym, ticket: pos.ticket, sl: nsl, status: "pending", comment: `brain runner ${pos.ticket}`, expires_at: new Date(Date.now() + 30_000).toISOString() });
          if (mErr) throw mErr;
          if (first) await notifyOwners(`🏄 MT5 X DIAB ┃ ركوب الموجة\n━━━━━━━━━━━━━━\n${AR[sym]} ┃ 🎫 ${pos.ticket}\n🔐 الستوب الجديد: ${nsl}\n💚 ربح محجوز والستوب عم يلحق السعر`).catch(() => {});
        }
      }
      const { data: still } = await db.from("brain_signals").select("id").eq("symbol", sym).is("outcome", null).limit(1);
      if (still?.length || brokerOpen) continue; // one position per symbol
      if (live && (ctl?.emergency_stop || ctl?.[ON[sym] as string] === false)) continue;
      const spreadRaw = sym === "XAUUSD" ? p.spread : sym === "US100" ? p.spread_nas : p.spread_dax;
      const spread = Number.isFinite(Number(spreadRaw)) ? Number(spreadRaw) : null;
      // v2 cooldown: a stop blocks only the same side on this symbol for 15 minutes.
      const { data: lost } = await db.from("brain_signals").select("side").eq("symbol", sym).eq("outcome", "loss").gte("resolved_at", new Date(Date.now() - 15 * 60_000).toISOString());
      const blockedSides = [...new Set((lost ?? []).map((r: any) => r.side))] as any;
      const d = brainDecide({ sym, m1, m5, m15, h1, spread, nowSec: Math.floor(Date.now() / 1000), blockedSides });
      if (!d.signal) continue;
      const s = d.signal, lot = riskLot(balance, s.slPts, sym);
      if (live) {
        // Fail closed: fresh account + candles right before queuing.
        const { data: latest, error: lErr } = await db.from("mt5_status").select("payload,updated_at").eq("id", 1).maybeSingle();
        const block = lErr ? "mt5_snapshot_stale" : entryDataBlock(latest, Date.now());
        if (block) { console.log("brain blocked", sym, block); continue; }
        const { error } = await db.from("mt5_commands").insert({
          action: s.side === "long" ? "BUY" : "SELL", symbol: sym, lot, sl: s.stop, tp: s.target, status: "pending",
          comment: `brain ${s.type} ${ptsTag(s.entry, { stop: s.stop, target: s.target })} bal:${balance}`, expires_at: new Date(Date.now() + 30_000).toISOString(),
        });
        if (error) throw error;
      }
      await db.from("brain_signals").insert({ symbol: sym, side: s.side, type: s.type, regime: s.regime, entry: s.entry, stop: s.stop, target: s.target, sl_pts: s.slPts, score: s.score, lot, why: [...s.why, ...(s.confirm ? [`🔎 تأكيد ${s.confirm.level} ${s.confirm.count}/3`] : [])].join(" | ") });
      const usd = Math.round(s.slPts * lot * (sym === "XAUUSD" ? 100 : 1) * 100) / 100;
      await notifyOwners(`${live ? "⚡ MT5 X DIAB ┃ إشارة دخول" : "👁️ MT5 X DIAB ┃ إشارة مراقبة (بلا صفقة)"}\n━━━━━━━━━━━━━━\n${AR[sym]} ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"} ┃ ${t(s.type)}\n📊 السوق: ${REG_AR[s.regime] ?? s.regime}\n\n🎯 دخول: ${s.entry}\n🛑 ستوب: ${s.stop}\n🏁 هدف: ${s.target}\n📦 لوت ${lot} ┃ مخاطرة ≈ ${usd}$\n\n⭐ التقييم ${"★".repeat(s.score)}${"☆".repeat(Math.max(0, 5 - s.score))} (${s.score}/5)\n${s.why.join("\n")}${s.confirm ? `\n\n🔎 تأكيد القوة: ${s.confirm.level} (${s.confirm.count}/3)\n${s.confirm.notes.join("\n")}` : ""}${live ? "\n━━━━━━━━━━━━━━\n⏳ الأمر بالطريق لـ MT5…" : ""}`);
      if (live) await notifyFollowers(`📢 ${AR[sym]} ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"} @ ${s.entry}\n🛑 ${s.stop} | 🎯 ${s.target}`).catch(() => {});
    } catch (e) {
      console.error("brain", sym, e);
      if (live) { const { notifyOwners } = await import("@/lib/mt5-telegram.server"); await notifyOwners(`🚨 MT5 X DIAB ┃ خطأ\n━━━━━━━━━━━━━━\n${AR[sym]} — ما انفتحت صفقة`).catch(() => {}); }
    }
  }
}
