// Shadow mode for the new brain: log "would enter here" signals, resolve them from broker candles, never trade.
import { brainDecide, riskLot, shadowOutcome, type BrainSym } from "@/lib/brain/brain";

const SYMS: BrainSym[] = ["XAUUSD", "US100", "GER30"];
const AR: Record<string, string> = { XAUUSD: "🥇 ذهب", US100: "📈 ناسداك", GER30: "🇩🇪 داكس" };

export async function brainShadowTick(db: any) {
  const { data: ctl } = await db.from("mt5_control").select("brain_mode").eq("id", 1).maybeSingle();
  if ((ctl?.brain_mode ?? "shadow") === "off") return;
  const { loadGoldKlines } = await import("@/functions/gold.functions");
  const { notifyOwners } = await import("@/lib/mt5-telegram.server");
  const { data: st } = await db.from("mt5_status").select("payload").eq("id", 1).maybeSingle();
  const p = st?.payload ?? {};
  const balance = typeof p.balance === "number" ? p.balance : 500;
  for (const sym of SYMS) {
    try {
      const L = (interval: string) => loadGoldKlines({ interval, symbol: sym }).then((r) => r.rows.slice(0, -1));
      const [m1, m5, m15, h1] = await Promise.all([L("1m"), L("5m"), L("15m"), L("1h")]);
      if (m1.length < 40) continue;
      // Resolve open shadow signals for this symbol.
      const { data: open } = await db.from("brain_signals").select("id,side,type,entry,stop,target,sl_pts,lot,created_at").eq("symbol", sym).is("outcome", null);
      for (const s of open ?? []) {
        const after = m1.filter((b) => b.time * 1000 > new Date(s.created_at).getTime());
        const o = shadowOutcome({ side: s.side, stop: Number(s.stop), target: Number(s.target) }, after);
        if (!o) continue;
        const { data: upd } = await db.from("brain_signals").update({ outcome: o, resolved_at: new Date().toISOString() }).eq("id", s.id).is("outcome", null).select("id");
        if (!upd?.length) continue; // already reported
        const mins = Math.round((Date.now() - new Date(s.created_at).getTime()) / 60000);
        const exit = o === "win" ? s.target : s.stop;
        const pts = Math.abs(Number(exit) - Number(s.entry)).toFixed(2);
        await notifyOwners(`🧠 نتيجة إشارة العقل الجديد (افتراضية)\n${AR[sym]} ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"} — ${s.type}\n${o === "win" ? `✅ ضربت الهدف +${pts} نقطة` : `❌ ضربت الستوب -${pts} نقطة`}\nدخول ${s.entry} ← خروج ${exit} | لوت ${s.lot}\nالمدة ${mins} دقيقة`);
      }
      if (open?.length) continue; // one virtual position per symbol
      const spreadRaw = sym === "XAUUSD" ? p.spread : sym === "US100" ? p.spread_nas : p.spread_dax;
      const spread = Number.isFinite(Number(spreadRaw)) ? Number(spreadRaw) : null;
      const d = brainDecide({ sym, m1, m5, m15, h1, spread, nowSec: Math.floor(Date.now() / 1000) });
      if (!d.signal) continue;
      const s = d.signal, lot = riskLot(balance, s.slPts, sym);
      await db.from("brain_signals").insert({ symbol: sym, side: s.side, type: s.type, regime: s.regime, entry: s.entry, stop: s.stop, target: s.target, sl_pts: s.slPts, score: s.score, lot, why: s.why.join(" | ") });
      await notifyOwners(`🧠 العقل الجديد (مراقبة بس، بلا صفقة)\n${AR[sym]} ${s.side === "long" ? "🟢 شراء" : "🔴 بيع"} — ${s.type} | وضع: ${s.regime}\nدخول ${s.entry} ستوب ${s.stop} هدف ${s.target} | لوت ${lot}\nعلامة ${s.score}/5\n${s.why.join("\n")}`);
    } catch (e) { console.error("brain shadow", sym, e); }
  }
}
