import { z } from "zod";

/** Gold on/off: explicit desired state makes repeated/stale Telegram button deliveries safe. */
export function parseGoldSwitch(action: string): boolean | null {
  const r = z.tuple([z.literal("gold"), z.enum(["0", "1"])]).safeParse(action.split(":"));
  return r.success ? r.data[1] === "1" : null;
}
export function parseSilverSwitch(action: string): boolean | null {
  const r = z.tuple([z.literal("silver"), z.enum(["0", "1"])]).safeParse(action.split(":"));
  return r.success ? r.data[1] === "1" : null;
}
/** Momentum on/off: explicit desired state, isolated like scalp. */
export function parseMomentumSwitch(action: string): boolean | null {
  const r = z.tuple([z.literal("mom"), z.enum(["0", "1"])]).safeParse(action.split(":"));
  return r.success ? r.data[1] === "1" : null;
}
/** Bot strategy of an MT5 command comment: "brain scalp…" scalp, "brain mom…" momentum, other "brain…" swing. */
export function strategyOfComment(c: string): "swing" | "scalp" | "momentum" {
  return c.startsWith("brain scalp") ? "scalp" : c.startsWith("brain mom") ? "momentum" : "swing";
}
/** Scalp on/off (isolated from swing): explicit desired state, same safety as the symbol switches. */
export function parseScalpSwitch(action: string): boolean | null {
  const r = z.tuple([z.literal("scalp"), z.enum(["0", "1"])]).safeParse(action.split(":"));
  return r.success ? r.data[1] === "1" : null;
}
