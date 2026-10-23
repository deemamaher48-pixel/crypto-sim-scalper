import { decodeRoadmap, encodeRoadmap, type Roadmap } from "@/lib/ai-roadmap";
import { AI_MODEL } from "@/lib/ai-analyst.server";

const REFRESH_MIN = 25;

export async function readRoadmap(db: any): Promise<Roadmap | null> {
  const { data } = await db.from("mt5_rate_limits").select("bucket,window_start").like("bucket", "roadmap:%").limit(1);
  return data?.[0] ? decodeRoadmap(String(data[0].bucket), String(data[0].window_start)) : null;
}

const fmt = (b: any[]) => b.slice(-40).map((k) => [new Date(k.time * 1000).toISOString().slice(5, 16), k.open, k.high, k.low, k.close].join(",")).join("\n");

/** Background AI battle plan for turbo. Runs at most every 25 min; any failure keeps the old plan (turbo never waits on it). */
export async function refreshRoadmap(db: any): Promise<void> {
  const old = await readRoadmap(db);
  if (old && Date.now() - old.at < REFRESH_MIN * 60_000) return;
  const key = process.env["LOVABLE_API_KEY"];
  if (!key) return;
  const { loadGoldKlines } = await import("@/functions/gold.functions");
  const [m15, h1] = await Promise.all([loadGoldKlines({ interval: "15m" }), loadGoldKlines({ interval: "1h" })]);
  const system = 'You are a professional gold (XAUUSD) intraday trader. Read the chart like a human: dominant institutional direction, liquidity sweeps, fakeouts, trapped traders. Decide which side 1-minute scalps should favour for the next 30 minutes. Reply ONLY JSON: {"bias":"long"|"short"|"neutral","confidence":0-100}. Use neutral when unclear.';
  const user = `15m candles (time,o,h,l,c):\n${fmt(m15.rows)}\n1H candles:\n${fmt(h1.rows)}`;
  try {
    const res = await fetch("https://ai.gateway.lovable.dev/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "X-Lovable-AIG-SDK": "fetch" },
      body: JSON.stringify({ model: AI_MODEL, max_tokens: 2000, stream: true, system, messages: [{ role: "user", content: user }] }),
    });
    if (!res.ok || !res.body) { console.error("roadmap", res.status); return; }
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = "", text = "";
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true }); const lines = buf.split("\n"); buf = lines.pop() ?? "";
      for (const l of lines) { if (!l.startsWith("data:")) continue; try { const e = JSON.parse(l.slice(5)); if (e.type === "content_block_delta" && e.delta?.type === "text_delta") text += e.delta.text; } catch { /* partial */ } }
    }
    const j = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    const bias = ["long", "short", "neutral"].includes(j.bias) ? j.bias : "neutral";
    const confidence = Math.max(0, Math.min(100, Number(j.confidence) || 0));
    await db.from("mt5_rate_limits").delete().like("bucket", "roadmap:%");
    await db.from("mt5_rate_limits").insert({ bucket: encodeRoadmap({ bias, confidence }), hits: 0, window_start: new Date().toISOString() });
  } catch (e) { console.error("roadmap", e); }
}
