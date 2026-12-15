// Distances (in price points) travel with each entry so the EA re-anchors SL/TP on the broker's own fill price.
// Tag lives in the command comment ("pts:SL/TP") to avoid a schema change; /pending strips and parses it.

export function ptsTag(price: number, b: { stop: number; target: number }, digits = 2) {
  return `pts:${Math.abs(price - b.stop).toFixed(digits)}/${Math.abs(b.target - price).toFixed(digits)} entry:${price.toFixed(digits)}`;
}

export function parsePts(comment: string | null | undefined): {
  comment: string;
  sl_pts: number;
  tp_pts: number;
  planned_entry: number;
} {
  const c = comment ?? "";
  const e = c.match(/entry:([\d.]+)/);
  const planned_entry = Number(e?.[1]) || 0;
  const clean = e ? c.replace(e[0], "").trim() : c;
  const m = c.match(/pts:([\d.]+)\/([\d.]+)/);
  if (!m) return { comment: clean, sl_pts: 0, tp_pts: 0, planned_entry };
  return {
    comment: clean.replace(m[0], "").trim(),
    planned_entry,
    sl_pts: Number(m[1]) || 0,
    tp_pts: Number(m[2]) || 0,
  };
}
