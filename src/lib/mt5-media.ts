import { z } from "zod";

export const MediaEvent = z
  .object({
    op: z.literal("event"),
    event: z.enum(["entry", "partial", "tp", "close"]),
    deal: z.number().int().positive().safe(),
    ticket: z.number().int().positive().safe(),
    symbol: z.enum(["XAUUSD", "XAGUSD"]),
    price: z.number().finite().positive(),
    volume: z.number().finite().positive().max(1.5),
    profit: z.number().finite(),
    time: z.number().int().positive(),
  })
  .strict();

export const MEDIA_LIMIT = 15 * 1024 * 1024;
export const PHOTO_LIMIT = 2 * 1024 * 1024;
export function mediaEventKey(commandId: string, event: string) {
  // Partial fills share one entry/TP1 notification; terminal close shares one key.
  return `trade:${commandId}:${event === "tp" || event === "close" ? "closed" : event}`;
}
export const MEDIA_EVENTS: Record<string, string> = {
  entry: "تم فتح صفقة",
  partial: "تم الإغلاق الجزئي",
  tp: "تم الإغلاق على الهدف",
  close: "تم إغلاق الصفقة",
  snapshot: "لقطة الشارت عند الطلب",
};

// A broker touch is never an executed target; only an OUT deal with TP reason qualifies.
export function brokerMediaEvent(entry: number, reason: number, stillOpen: boolean) {
  if (entry === 0) return "entry";
  if (entry !== 1 && entry !== 3) return null;
  if (stillOpen) return "partial";
  return reason === 5 ? "tp" : "close";
}

export function ownsMediaTicket(
  command: {
    status: string;
    action: string;
    comment: string | null;
    symbol: string;
    result: unknown;
  },
  ticket: number,
  symbol: string,
) {
  const result = command.result as { ticket?: unknown; success?: unknown } | null;
  return (
    command.status === "executed" &&
    ["BUY", "SELL"].includes(command.action) &&
    command.comment?.startsWith("brain") === true &&
    command.symbol === symbol &&
    Number(result?.ticket) === ticket &&
    result?.success === true
  );
}

export function validMediaBytes(bytes: Uint8Array, kind: "chart" | "video" | "audio") {
  if (bytes.length < 12 || bytes.length > MEDIA_LIMIT) return false;
  const magic = String.fromCharCode(...bytes.slice(0, 12));
  if (kind === "chart") return bytes[0] === 137 && magic.slice(1, 4) === "PNG";
  if (kind === "video") return magic.slice(4, 8) === "ftyp";
  return magic.startsWith("RIFF") && magic.slice(8, 12) === "WAVE";
}

const esc = (v: unknown) =>
  String(v ?? "—")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
export function mediaCaption(job: {
  event: string;
  symbol: string;
  ticket?: number | null;
  context: Record<string, unknown>;
}) {
  const c = job.context;
  return [
    `📸 <b>MT5 X DIAB ┃ ${MEDIA_EVENTS[job.event] ?? "توثيق الصفقة"}</b>`,
    `${job.symbol === "XAUUSD" ? "🥇 الذهب" : "🥈 الفضة"}${job.ticket ? ` ┃ 🎫 ${job.ticket}` : ""}`,
    ...(job.event !== "snapshot"
      ? [
          `${c["side"] === "BUY" ? "🟢 شراء" : "🔴 بيع"} ┃ ${esc(c["strategy"])} ┃ ${esc(c["lot"])} لوت`,
          `دخول ${esc(c["entry"])} · وقف ${esc(c["sl"])} · هدف ${esc(c["tp"])}`,
          ...(job.event !== "entry"
            ? [`تنفيذ الإغلاق ${esc(c["price"])} · صافي هذه الدفعة ${esc(c["profit"])}$`]
            : []),
        ]
      : []),
    `🕒 ${esc(c["captured_at"])} UTC`,
    ...(c["why"] ? [`📋 ${esc(String(c["why"]).slice(0, 300))}`] : []),
    "<i>شموع الوسيط · مستويات الفيبو المرئية إرشادية وليست أوامر تداول</i>",
  ].join("\n");
}
