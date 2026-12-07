import { createStart, createCsrfMiddleware, createMiddleware } from "@tanstack/react-start";
import { renderErrorPage } from "./lib/error-page";
import { attachSupabaseAuth } from "@/integrations/supabase/auth-attacher";

// Cloudflare Workers: تمرير كافة الأسرار تلقائياً لكل المسارات والطلبات
const envMiddleware = createMiddleware().server(async ({ next }) => {
  const g = (globalThis as unknown as { __env__?: Record<string, unknown> }).__env__;
  if (g && typeof g === "object" && typeof process !== "undefined") {
    for (const [k, v] of Object.entries(g)) {
      if (typeof v === "string" && process.env[k] === undefined) {
        process.env[k] = v;
      }
    }
  }
  return await next();
});

const errorMiddleware = createMiddleware().server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

export const startInstance = createStart(() => ({
  functionMiddleware: [attachSupabaseAuth],
  requestMiddleware: [envMiddleware, errorMiddleware, csrfMiddleware],
}));
