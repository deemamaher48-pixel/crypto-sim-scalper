// Advisory-only AI client (OpenAI-compatible). Never places, closes or modifies trades.
// Fail-safe: every failure returns null and is logged without secrets.
export type AiMessage = { role: "system" | "user" | "assistant"; content: string };
export type AiOptions = { model?: string; temperature?: number; maxTokens?: number; timeoutMs?: number; retries?: number; json?: boolean };

function cfg() {
  return {
    baseUrl: process.env["AI_BASE_URL"]?.replace(/\/+$/, ""),
    apiKey: process.env["AI_API_KEY"],
    model: process.env["AI_MODEL"],
  };
}

export function aiEnabled(): boolean {
  const { baseUrl, apiKey, model } = cfg();
  return Boolean(baseUrl && apiKey && model);
}

export function aiModel(): string | null {
  return cfg().model ?? null;
}

export let aiLastError = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function aiChat(messages: AiMessage[], opts: AiOptions = {}): Promise<string | null> {
  const { baseUrl, apiKey, model } = cfg();
  if (!baseUrl || !apiKey || !model) { aiLastError = "config_missing"; return null; }
  const body = {
    model: opts.model ?? model,
    messages,
    temperature: opts.temperature ?? 0.2,
    max_tokens: opts.maxTokens ?? 800,
    ...(opts.json ? { response_format: { type: "json_object" } } : {}),
  };
  const retries = opts.retries ?? 2;
  let lastErr = "";
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}`, "User-Agent": "Mozilla/5.0 (compatible; MT5-X-DIAB-Advisor/1.0)" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = `http ${res.status}`;
        if (i < retries) await sleep(400 * 2 ** i);
        continue;
      }
      if (!res.ok) { lastErr = `http ${res.status} ${(await res.text().catch(() => "")).slice(0, 120)}`; break; }
      const data: any = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text === "string" && text.trim()) return text.trim();
      lastErr = `empty ${data?.choices?.[0]?.finish_reason ?? ""}`; break;
    } catch (e) {
      lastErr = e instanceof Error ? e.name : "error";
      if (i < retries) await sleep(400 * 2 ** i);
    }
  }
  aiLastError = lastErr;
  console.warn("[ai] failed:", lastErr);
  return null;
}

export async function aiJson<T>(messages: AiMessage[], opts: AiOptions = {}): Promise<T | null> {
  const raw = await aiChat(messages, { ...opts, json: true, temperature: opts.temperature ?? 0.1 });
  if (!raw) return null;
  try {
    return JSON.parse(raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim()) as T;
  } catch {
    console.warn("[ai] bad json");
    return null;
  }
}
