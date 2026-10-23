// Pure AI roadmap gate: a background AI "battle plan" (refreshed ~every 25 min) steers turbo with zero latency.
export type Roadmap = { bias: "long" | "short" | "neutral"; confidence: number; at: number };

export const ROADMAP_MAX_AGE_MIN = 45;
export const ROADMAP_MIN_CONF = 70;

export function encodeRoadmap(r: Omit<Roadmap, "at">): string {
  return `roadmap:${r.bias}|${Math.round(r.confidence)}`;
}

export function decodeRoadmap(bucket: string, windowStart: string): Roadmap | null {
  const m = /^roadmap:(long|short|neutral)\|(\d+)$/.exec(bucket);
  if (!m) return null;
  return { bias: m[1] as Roadmap["bias"], confidence: Number(m[2]), at: Date.parse(windowStart) };
}

/** Returns a block reason only when a fresh, confident roadmap points the other way; otherwise turbo runs as before (fail-open). */
export function roadmapGate(r: Roadmap | null, side: "long" | "short", now: number): string | null {
  if (!r || r.bias === "neutral") return null;
  if (now - r.at > ROADMAP_MAX_AGE_MIN * 60_000) return null;
  if (r.confidence < ROADMAP_MIN_CONF) return null;
  return r.bias !== side ? `🧭 خريطة الذكاء ${r.bias === "long" ? "شراء" : "بيع"} ${r.confidence}% — تجنّب عكسها` : null;
}
