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
