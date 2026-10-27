import { createFileRoute } from "@tanstack/react-router";
import { queryOptions, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Power } from "lucide-react";
import { getMt5Overview, setEmergencyStop } from "@/functions/mt5-admin.functions";
import TradingViewChart from "@/components/TradingViewChart";
import { Button } from "@/components/ui/button";

const overview = (fn: () => ReturnType<typeof getMt5Overview>) =>
  queryOptions({ queryKey: ["mt5"], queryFn: () => fn(), refetchInterval: 5000 });

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: "لوحة الذهب MT5 — سكالبر" },
      { name: "description", content: "متابعة حساب MT5 للذهب: الرصيد، الصفقات المفتوحة، وحالة البوت." },
      { property: "og:title", content: "لوحة الذهب MT5 — سكالبر" },
      { property: "og:description", content: "متابعة حساب MT5 للذهب مباشرة." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(overview(() => getMt5Overview())),
  component: Dashboard,
});

const ACT: Record<string, string> = { BUY: "شراء", SELL: "بيع", CLOSE: "إغلاق" };
const STATUS: Record<string, string> = { executed: "تنفّذ", failed: "فشل", pending: "بالانتظار", leased: "عم يتنفذ", unknown: "بدون رد", cancelled: "ملغي" };
const money = (n: number | null) => (n == null ? "—" : `${n.toFixed(2)}$`);

function Dashboard() {
  const fetchFn = useServerFn(getMt5Overview);
  const stopFn = useServerFn(setEmergencyStop);
  const qc = useQueryClient();
  const { data } = useSuspenseQuery(overview(fetchFn));
  const floating = data.positions.reduce((a, p) => a + p.profit, 0);

  async function toggle() {
    if (!data.control) return;
    try {
      await stopFn({ data: { stop: !data.control.stop } });
      await qc.invalidateQueries({ queryKey: ["mt5"] });
      toast.success(data.control.stop ? "البوت رجع يشتغل" : "تم إيقاف البوت");
    } catch { toast.error("ما زبط التغيير"); }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card label="الاتصال" value={data.connected ? "متصل" : "غير متصل"} tone={data.connected ? "up" : "down"} />
        <Card label="الرصيد" value={money(data.balance)} />
        <Card label="الإيكويتي" value={money(data.equity)} />
        <Card label="ربح عائم" value={`${floating >= 0 ? "+" : ""}${floating.toFixed(2)}$`} tone={floating >= 0 ? "up" : "down"} />
      </div>

      {data.control && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3 text-sm">
          <span>{data.control.strategy === "TURBO_SCALP_1M" ? "⚡ تيربو" : "🎯 قناص"}</span>
          <span className="text-muted-foreground">لوت {data.control.lot} · هدف {data.control.tp} · وقف {data.control.sl}</span>
          <Button size="sm" variant={data.control.stop ? "default" : "destructive"} onClick={toggle} className="ms-auto">
            <Power className="h-4 w-4" /> {data.control.stop ? "تشغيل البوت" : "إيقاف البوت"}
          </Button>
        </div>
      )}

      <div className="overflow-hidden rounded-lg border">
        <TradingViewChart symbol="OANDA:XAUUSD" interval="1" />
      </div>

      <section className="rounded-lg border bg-card p-3">
        <h2 className="mb-2 font-semibold">الصفقات المفتوحة</h2>
        {data.positions.length === 0 ? <p className="text-sm text-muted-foreground">لا يوجد — البوت بانتظار فرصة</p> : (
          <ul className="space-y-1 text-sm">
            {data.positions.map((p) => (
              <li key={p.ticket} className="flex justify-between">
                <span>{p.type === "BUY" ? "🟢 شراء" : "🔴 بيع"} {p.volume} @ {p.price}</span>
                <span className={p.profit >= 0 ? "text-primary" : "text-destructive"}>{p.profit >= 0 ? "ربح +" : "خسارة "}{p.profit.toFixed(2)}$</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-lg border bg-card p-3">
        <h2 className="mb-2 font-semibold">آخر الأوامر</h2>
        <ul className="space-y-1 text-sm">
          {data.commands.map((c) => (
            <li key={c.id} className="flex justify-between gap-2">
              <span>{new Date(c.at).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" })} · {ACT[c.action] ?? c.action}{c.lot ? ` ${c.lot}` : ""} {c.auto ? "(بوت)" : "(يدوي)"}</span>
              <span className="text-muted-foreground">{STATUS[c.status] ?? c.status}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Card({ label, value, tone }: { label: string; value: string; tone?: "up" | "down" }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-bold ${tone === "up" ? "text-primary" : tone === "down" ? "text-destructive" : ""}`}>{value}</div>
    </div>
  );
}
