// Whitelisted VPS maintenance tasks run by relay_simple.py — never arbitrary shell.
export const VPS_TASKS = [
  "HEALTH",
  "LOGS",
  "RESTART_MT5",
  "UPDATE_EA",
  "UPDATE_RELAY",
  "MEDIA_SETUP",
] as const;
export type VpsTask = (typeof VPS_TASKS)[number];
export const VPS_TASK_AR: Record<VpsTask, string> = {
  HEALTH: "📊 فحص موارد السيرفر",
  LOGS: "📜 سجل أخطاء MT5",
  RESTART_MT5: "⚡ إعادة تشغيل MT5",
  UPDATE_EA: "🔄 تحديث الإكسبرت",
  UPDATE_RELAY: "🚀 تحديث الريلي",
  MEDIA_SETUP: "🧰 تجهيز الصور والفيديو",
};
/** Tasks that interrupt MT5 need a second confirmation tap. */
export const VPS_NEEDS_CONFIRM: ReadonlySet<VpsTask> = new Set([
  "RESTART_MT5",
  "UPDATE_EA",
  "UPDATE_RELAY",
]);
export const isVpsTask = (v: unknown): v is VpsTask =>
  typeof v === "string" && (VPS_TASKS as readonly string[]).includes(v);

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function vpsResultMessage(task: string, ok: boolean, output: string) {
  const name = isVpsTask(task) ? VPS_TASK_AR[task] : task;
  const body = output.trim() ? `\n<pre>${esc(output.trim().slice(0, 3000))}</pre>` : "";
  return `◆ <b>MT5 X DIAB</b> ┃ 🖥 السيرفر\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n${ok ? "✅" : "❌"} ${esc(name)} — ${ok ? "تم" : "فشل"}${body}`;
}
