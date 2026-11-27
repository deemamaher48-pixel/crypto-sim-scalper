import { createFileRoute } from "@tanstack/react-router";
import { queryOptions, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Power } from "lucide-react";
import { getMt5Overview, setEmergencyStop, setMetalEnabled } from "@/functions/mt5-admin.functions";
import BrokerChart from "@/components/BrokerChart";
import { Button } from "@/components/ui/button";

const overview = (fn: () => ReturnType<typeof getMt5Overview>) =>
  queryOptions({ queryKey: ["mt5"], queryFn: () => fn(), refetchInterval: 5000 });

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: "MT5 X DIAB — لوحة الذهب والفضة SMC" },
      {
        name: "description",
        content:
          "لوحة الذهب XAUUSD والفضة XAGUSD باستراتيجية SMC: الحساب، الصفقات المفتوحة، وإشارات كسر الهيكل.",
      },
      { property: "og:title", content: "MT5 X DIAB — لوحة الذهب والفضة SMC" },
      { property: "og:description", content: "متابعة الذهب والفضة باستراتيجية SMC على MT5." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(overview(() => getMt5Overview())),
  component: Dashboard,
});

const money = (n: number | null) => (n == null ? "—" : `${n.toFixed(2)}$`);
const MODE: Record<string, string> = {
  live: "🟢 تداول حي",
  shadow: "👁️ مراقبة بس",
  off: "⏸️ مطفي",
};
const OUT: Record<string, string> = { win: "✅ هدف", loss: "❌ ستوب", closed: "انسكرت" };

function Dashboard() {
  const fetchFn = useServerFn(getMt5Overview);
  const metalFn = useServerFn(setMetalEnabled);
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
    } catch {
      toast.error("ما زبط التغيير");
    }
  }

  async function toggleMetal(symbol: "XAUUSD" | "XAGUSD", enabled: boolean) {
    try {
      await metalFn({ data: { symbol, enabled } });
      await qc.invalidateQueries({ queryKey: ["mt5"] });
      toast.success(enabled ? "تم تفعيل الرمز" : "تم إيقاف دخول الرمز");
    } catch {
      toast.error("ما انحفظ التغيير");
    }
  }
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card
          label="الاتصال"
          value={data.connected ? (data.candlesOk ? "متصل" : "متصل · الشموع واقفة") : "غير متصل"}
          tone={data.connected && data.candlesOk ? "up" : "down"}
        />
        <Card label="الرصيد" value={money(data.balance)} />
        <Card label="الإيكويتي" value={money(data.equity)} />
        <Card
          label="ربح عائم"
          value={`${floating >= 0 ? "+" : ""}${floating.toFixed(2)}$`}
          tone={floating >= 0 ? "up" : "down"}
        />
      </div>

      {data.control && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3 text-sm">
          <span className="font-semibold">🥇 الذهب · 🥈 الفضة · SMC + ICT</span>
          <span>
            {data.control.stop ? "⏸️ متوقف" : (MODE[data.control.mode] ?? data.control.mode)}
          </span>
          <span className="text-muted-foreground">
            سبريد {data.spread == null ? "—" : data.spread.toFixed(2)}
          </span>
          <Button
            size="sm"
            variant={data.control.stop ? "default" : "destructive"}
            onClick={toggle}
            className="ms-auto"
          >
            <Power className="h-4 w-4" /> {data.control.stop ? "تشغيل البوت" : "إيقاف البوت"}
          </Button>
        </div>
      )}

      {data.control && (
        <section className="flex flex-wrap gap-3 border-y py-3" aria-label="تشغيل الرموز">
          <Button
            size="sm"
            variant="outline"
            onClick={() => toggleMetal("XAUUSD", !data.control?.gold)}
          >
            {" "}
            <Power className="h-4 w-4" /> الذهب · {data.control.gold ? "مفعّل" : "متوقف"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => toggleMetal("XAGUSD", !data.control?.silver)}
          >
            {" "}
            <Power className="h-4 w-4" /> الفضة · {data.control.silver ? "مفعّلة" : "متوقفة"} · 0.01
          </Button>
        </section>
      )}
      <section className="border-y py-4 text-sm" aria-label="حالة البوت">
        <h2 className="mb-2 font-semibold">حالة محرك SMC + ICT</h2>
        {data.trading.blockers.length ? (
          <ul className="space-y-1 text-destructive">
            {data.trading.blockers.map((reason) => (
              <li key={reason}>⛔ {reason}</li>
            ))}
          </ul>
        ) : (
          <p className="text-primary">🟢 {data.trading.status}</p>
        )}
        <p className="mt-2 text-muted-foreground">
          آخر فحص:{" "}
          {data.trading.analyzedAt
            ? new Date(data.trading.analyzedAt).toLocaleString("ar")
            : "بانتظار أول فحص"}
        </p>
        <div className="mt-3 flex flex-wrap gap-4">
          <span>رصيد البداية: {money(data.trading.startingBalance)}</span>
          <span>صافي المرحلة: {money(data.trading.totalPnl)}</span>
          <span>اليوم: {money(data.trading.todayPnl)}</span>
          <span>الأسبوع: {money(data.trading.weekPnl)}</span>
        </div>
        <p className="mt-1 text-muted-foreground">
          النتائج من صفقات MT5 المؤكدة منذ البداية الجديدة؛ الإيداعات والصفقات القديمة خارج الحسبة.
        </p>
      </section>

      <section className="border-y py-4 text-sm" aria-label="حالة الفضة">
        <h2 className="mb-2 font-semibold">🥈 الفضة XAGUSD.INZO · لوت 0.01</h2>
        {data.silver.blockers.length ? (
          <ul className="space-y-1 text-destructive">
            {data.silver.blockers.map((reason) => (
              <li key={reason}>⛔ {reason}</li>
            ))}
          </ul>
        ) : (
          <p className="text-primary">🟢 {data.silver.status}</p>
        )}
      </section>
      <section className="rounded-lg border bg-card p-3 text-sm">
        <h2 className="mb-2 font-semibold">قواعد الاستراتيجية</h2>
        <ul className="grid gap-1 text-muted-foreground md:grid-cols-2">
          <li>📐 الاتجاه من 4 ساعات — مع الاتجاه بس</li>
          <li>💥 كسر هيكل على الساعة أولاً</li>
          <li>🧱 دخول عند إعادة اختبار FVG أو Order Block</li>
          <li>📅 حتى 3 فرص لكل رمز باليوم عند تحقق تقييم SMC + ICT</li>
          <li>📦 مخاطرة 1.5% · هدف 2R أو أكتر</li>
          <li>
            🏄 عند +1R: سكّر 50% إذا سمح اللوت والوقف للتعادل · بعد +1.5R: ملاحقة قمم/قيعان 1H
          </li>
          <li>🛡️ حد خسارة 3% يومي / 6% أسبوعي</li>
        </ul>
      </section>

      <div className="overflow-hidden rounded-lg border">
        <BrokerChart />
      </div>

      <section className="rounded-lg border bg-card p-3">
        <h2 className="mb-2 font-semibold">الصفقات المفتوحة</h2>
        {data.positions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            لا يوجد — البوت ناطر كسر هيكل وإعادة اختبار
          </p>
        ) : (
          <ul className="space-y-1 text-sm">
            {data.positions.map((p) => (
              <li key={p.ticket} className="flex flex-wrap justify-between gap-2">
                <span>
                  {p.symbol} · {p.type === "BUY" ? "🟢 شراء" : "🔴 بيع"} {p.volume} @ {p.price} · 🛑{" "}
                  {p.sl || "—"} · 🎯 {p.tp || "—"}
                </span>
                <span className={p.profit >= 0 ? "text-primary" : "text-destructive"}>
                  {p.profit >= 0 ? "+" : ""}
                  {p.profit.toFixed(2)}$
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-lg border bg-card p-3">
        <h2 className="mb-2 font-semibold">آخر إشارات SMC</h2>
        {data.signals.length === 0 ? (
          <p className="text-sm text-muted-foreground">لسا ما في إشارات</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {data.signals.map((s) => (
              <li key={s.id} className="flex flex-wrap justify-between gap-2">
                <span>
                  {s.symbol} · {s.side === "long" ? "🟢 شراء" : "🔴 بيع"} ·{" "}
                  {s.type === "fvg" ? "FVG" : "Order Block"} · {s.entry} → 🎯 {s.target} · 🛑{" "}
                  {s.stop}
                </span>
                <span className="text-muted-foreground">
                  {s.outcome ? (OUT[s.outcome] ?? s.outcome) : "⏳ مفتوحة"} ·{" "}
                  {new Date(s.at).toLocaleString("ar", {
                    month: "2-digit",
                    day: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Card({ label, value, tone }: { label: string; value: string; tone?: "up" | "down" }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div
        className={`text-lg font-bold ${tone === "up" ? "text-primary" : tone === "down" ? "text-destructive" : ""}`}
      >
        {value}
      </div>
    </div>
  );
}
