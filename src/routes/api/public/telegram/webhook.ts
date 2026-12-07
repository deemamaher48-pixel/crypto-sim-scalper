import { createFileRoute } from "@tanstack/react-router";
import { createHash, timingSafeEqual } from "crypto";
import { parseBrokerCandles } from "@/lib/broker-candles";
import { HTF } from "@/lib/brain/htf";

function syncEnv() {
  const g = (globalThis as unknown as { __env__?: Record<string, unknown> }).__env__;
  if (g && typeof g === "object" && typeof process !== "undefined") {
    for (const [k, v] of Object.entries(g)) {
      if (typeof v === "string" && process.env[k] === undefined) {
        process.env[k] = v;
      }
    }
  }
}

function eq(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const Route = createFileRoute("/api/public/telegram/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        syncEnv();
        const key = process.env["TELEGRAM_BOT_TOKEN"] ?? process.env["TELEGRAM_API_KEY"];
        if (!key) return new Response("not configured", { status: 500 });
        const expected = createHash("sha256").update(`telegram-webhook:${key}`).digest("base64url");
        if (!eq(request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "", expected))
          return new Response("Unauthorized", { status: 401 });
        const u = await request.json();
        try {
          await handle(u);
        } catch (e) {
          console.error("tg webhook", e);
        }
        return Response.json({ ok: true });
      },
    },
  },
});

async function handle(u: any) {
  const T = await import("@/lib/telegram.server");
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const msg = u.message,
    cb = u.callback_query;
  const chatId: number | undefined = msg?.chat?.id ?? cb?.message?.chat?.id;
  const fromId: number | undefined = msg?.from?.id ?? cb?.from?.id;
  if (!chatId || !fromId) return;

  const { data: admin } = await db
    .from("telegram_admins")
    .select("role")
    .eq("chat_id", fromId)
    .maybeSingle();

  if (!admin) {
    if (msg)
      await T.tg("sendMessage", {
        chat_id: chatId,
        text: "⛔ ليس لديك صلاحية للتحكم بهذا البوت.",
      });
    return;
  }

  if (cb) {
    const { handleCallback } = await import("@/lib/mt5-telegram.server");
    await handleCallback(db, cb);
    return;
  }

  if (msg?.text) {
    const { handleCommand } = await import("@/lib/mt5-telegram.server");
    await handleCommand(db, msg);
  }
}
