/** Shared Telegram identity (presentation only): one logo, one light divider, one HTML escaper. */
export const BRAND = "◆ <b>MT5 X DIAB</b>";
export const BRAND_PLAIN = "◆ MT5 X DIAB";
export const LINE = "┈┈┈┈┈┈┈┈┈┈┈┈┈┈";
export const html = (v: unknown): string =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
export const code = (v: unknown): string => `<code>${html(v)}</code>`;
