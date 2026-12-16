import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "MT5 X DIAB ┃ P8 — محرك الذهب والفضة" },
      { name: "description", content: "MT5 X DIAB ┃ P8: تداول تلقائي للذهب والفضة على MT5 مع لوحة متابعة وتلغرام." },
      { property: "og:title", content: "MT5 X DIAB ┃ P8 — محرك الذهب والفضة" },
      { property: "og:description", content: "تداول تلقائي للذهب والفضة على MT5 بنسخة P8." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  beforeLoad: () => { throw redirect({ to: "/dashboard" }); },
});
