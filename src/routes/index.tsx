import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "MT5 X DIAB — بوت الذهب SMC" },
      { name: "description", content: "بوت تداول الذهب التلقائي على MT5 مع لوحة متابعة وتيليغرام." },
      { property: "og:title", content: "MT5 X DIAB — بوت الذهب SMC" },
      { property: "og:description", content: "بوت تداول الذهب التلقائي على MT5." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  beforeLoad: () => { throw redirect({ to: "/dashboard" }); },
});
