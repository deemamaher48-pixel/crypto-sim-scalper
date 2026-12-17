const GW = "https://connector-gateway.lovable.dev/telegram";

/** Direct BotFather token survives workspace moves; the connector is only a fallback. */
function target(method: string): { url: string; headers: Record<string, string> } {
  const B = process.env["TELEGRAM_BOT_TOKEN"];
  if (B) return { url: `https://api.telegram.org/bot${B}/${method}`, headers: {} };
  const L = process.env["LOVABLE_API_KEY"],
    T = process.env["TELEGRAM_API_KEY"];
  if (!L || !T) throw new Error("Telegram not configured");
  return { url: `${GW}/${method}`, headers: { Authorization: `Bearer ${L}`, "X-Connection-Api-Key": T } };
}

export async function tg(method: string, body: Record<string, unknown>) {
  const t = target(method);
  const res = await fetch(t.url, {
    method: "POST",
    headers: { ...t.headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) console.error(`telegram ${method} [${res.status}]`, JSON.stringify(j));
  return j;
}

/** Multipart media stays server-side; the gateway supplies the bot credentials. */
export async function tgMultipart(method: string, body: FormData) {
  const t = target(method);
  const res = await fetch(t.url, {
    method: "POST",
    headers: t.headers,
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok)
    throw new Error(
      `Telegram [${res.status}]: ${String(j.description ?? "media delivery failed").slice(0, 300)}`,
    );
  return j;
}
