// Pure market clock: each symbol's phase from its own exchange's local time (DST handled by Intl).
import type { BrainSym } from "./brain";

export type Phase = "open" | "overlap" | "session" | "asia" | "closed";
export type MarketPhase = { phase: Phase; label: string; minutesSinceOpen: number | null; openSec: number | null };

const fmts = new Map<string, Intl.DateTimeFormat>();
/** Local wall-clock minutes of the day + weekday (0=Sun) in a timezone. */
export function localClock(nowSec: number, tz: string) {
  let f = fmts.get(tz);
  if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: false, weekday: "short", hour: "2-digit", minute: "2-digit" }); fmts.set(tz, f); }
  const p = Object.fromEntries(f.formatToParts(new Date(nowSec * 1000)).map((x) => [x.type, x.value]));
  const h = Number(p['hour']) % 24, m = Number(p['minute']);
  return { min: h * 60 + m, dow: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(String(p['weekday'])) };
}

const OPEN_WIN = 45;
const LDN = 8 * 60, LDN_END = 16 * 60 + 30, NY = 9 * 60 + 30, NY_END = 16 * 60, FRA = 9 * 60, FRA_END = 17 * 60 + 30;

export function marketPhase(sym: BrainSym, nowSec: number): MarketPhase {
  const ny = localClock(nowSec, "America/New_York");
  const at = (minNow: number, openMin: number) => ({ minutesSinceOpen: minNow - openMin, openSec: nowSec - (minNow - openMin) * 60 - (nowSec % 60) });
  const weekend = (d: number) => d === 0 || d === 6;
  if (sym === "XAUUSD") {
    // Daily break 17:00-18:00 NY; weekend closed.
    if (weekend(ny.dow) && !(ny.dow === 0 && ny.min >= 18 * 60)) return { phase: "closed", label: "السوق مسكّر (ويكند)", minutesSinceOpen: null, openSec: null };
    if (ny.dow === 5 && ny.min >= 17 * 60) return { phase: "closed", label: "السوق مسكّر (ويكند)", minutesSinceOpen: null, openSec: null };
    if (ny.min >= 16 * 60 + 45 && ny.min < 18 * 60) return { phase: "closed", label: "استراحة الذهب اليومية", minutesSinceOpen: null, openSec: null };
    const ld = localClock(nowSec, "Europe/London");
    if (ny.min >= NY && ny.min < NY + OPEN_WIN) return { phase: "open", label: `افتتاح نيويورك (دقيقة ${ny.min - NY})`, ...at(ny.min, NY) };
    if (ld.min >= LDN && ld.min < LDN + OPEN_WIN) return { phase: "open", label: `افتتاح لندن (دقيقة ${ld.min - LDN})`, ...at(ld.min, LDN) };
    const ldnOn = ld.min >= LDN && ld.min < LDN_END, nyOn = ny.min >= 8 * 60 && ny.min < 17 * 60;
    if (ldnOn && nyOn) return { phase: "overlap", label: "تداخل لندن ونيويورك", minutesSinceOpen: null, openSec: null };
    if (ldnOn || nyOn) return { phase: "session", label: ldnOn ? "جلسة لندن" : "جلسة نيويورك", minutesSinceOpen: null, openSec: null };
    return { phase: "asia", label: "جلسة آسيا (هادية)", minutesSinceOpen: null, openSec: null };
  }
  const c = sym === "GER30" ? localClock(nowSec, "Europe/Berlin") : ny;
  const [o, e, name] = sym === "GER30" ? [FRA, FRA_END, "فرانكفورت"] : [NY, NY_END, "نيويورك"];
  if (weekend(c.dow) || c.min < o || c.min >= e) return { phase: "closed", label: `بورصة ${name} مسكّرة`, minutesSinceOpen: null, openSec: null };
  if (c.min < o + OPEN_WIN) return { phase: "open", label: `افتتاح ${name} (دقيقة ${c.min - o})`, ...at(c.min, o) };
  return { phase: "session", label: `جلسة ${name}`, minutesSinceOpen: null, openSec: null };
}
