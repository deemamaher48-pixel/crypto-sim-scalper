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
      { title: "MT5 X DIAB ┃ P8 — لوحة الذهب والفضة" },
      {
        name: "description",
        content:
          "لوحة MT5 X DIAB بنسخة P8: الحساب، الصفقات المفتوحة، وحالة محركات الذهب والفضة.",
      },
      { property: "og:title", content: "MT5 X DIAB ┃ P8 — لوحة الذهب والفضة" },
      { property: "og:description", content: "متابعة محركات الذهب والفضة بنسخة P8 على MT5." },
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
  shadow: "👁️ مراقبة فقط",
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
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">
          <span className="text-primary">◆</span> MT5 X DIAB
        </h1>
        <span className="num rounded border border-primary/40 px-2 py-0.5 text-xs text-primary">
          P8 v18.1
        </span>
        <span
          className={`ms-auto flex items-center gap-2 text-sm ${data.connected && data.candlesOk ? "text-bull" : "text-bear"}`}
        >
          <span className="h-2 w-2 rounded-full bg-current" />
          {data.connected ? (data.candlesOk ? "متصل" : "الشموع واقفة") : "غير متصل"}
        </span>
      </div>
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
          <span className="font-semibold">
            <span className="text-gold">🥇 الذهب</span> ·{" "}
            <span className="text-silver">🥈 الفضة</span>
          </span>
          <span>
            {data.control.stop ? "⏸️ متوقف" : (MODE[data.control.mode] ?? data.control.mode)}
          </span>
          <span className="text-muted-foreground">
            سبريد <span className="num">{data.spread == null ? "—" : data.spread.toFixed(2)}</span>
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
            <Power className="h-4 w-4" /> <span className="text-gold">الذهب</span> ·{" "}
            {data.control.gold ? "مفعّل" : "متوقف"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => toggleMetal("XAGUSD", !data.control?.silver)}
          >
            {" "}
            <Power className="h-4 w-4" /> <span className="text-silver">الفضة</span> ·{" "}
            {data.control.silver ? "مفعّلة" : "متوقفة"}
          </Button>
        </section>
      )}
      <section className="border-y py-4 text-sm" aria-label="حالة البوت">
        <h2 className="mb-2 font-semibold text-gold">🥇 الذهب · حالة المحرك</h2>
        {data.trading.blockers.length ? (
          <ul className="space-y-1 text-destructive">
            {data.trading.blockers.map((reason) => (
              <li key={reason}>⛔ {reason}</li>
            ))}
          </ul>
        ) : (
          <p className="text-bull">🟢 {data.trading.status}</p>
        )}
        <p className="mt-2 text-muted-foreground">
          آخر فحص:{" "}
          {data.trading.analyzedAt
            ? new Date(data.trading.analyzedAt).toLocaleString("ar")
            : "بانتظار أول فحص"}
        </p>
        <div className="mt-3 flex flex-wrap gap-4">
          <Stat label="رصيد البداية" value={data.trading.startingBalance} plain />
          <Stat label="صافي المرحلة" value={data.trading.totalPnl} />
          <Stat label="اليوم" value={data.trading.todayPnl} />
          <Stat label="الأسبوع" value={data.trading.weekPnl} />
        </div>
        <p className="mt-1 text-muted-foreground">
          النتائج من صفقات MT5 المؤكدة منذ البداية الجديدة؛ الإيداعات والصفقات القديمة خارج الحسبة.
        </p>
      </section>

      <section className="border-y py-4 text-sm" aria-label="حالة الفضة">
        <h2 className="mb-2 font-semibold text-silver">🥈 الفضة · حالة المحرك</h2>
        {data.silver.blockers.length ? (
          <ul className="space-y-1 text-destructive">
            {data.silver.blockers.map((reason) => (
              <li key={reason}>⛔ {reason}</li>
            ))}
          </ul>
        ) : (
          <p className="text-bull">🟢 {data.silver.status}</p>
        )}
      </section>
      <section className="rounded-lg border bg-card p-3 text-sm">
        <h2 className="mb-2 flex items-center gap-2 font-semibold">
          قواعد الاستراتيجية
          <span className="num rounded border border-primary/40 px-1.5 text-xs text-primary">
            P8 v18.1
          </span>
        </h2>
        <ul className="grid gap-1 text-muted-foreground md:grid-cols-2">
          <li>🛡️ شاندلير موحّد: لا تحريك للستوب قبل +1R، بعدها قفل الدخول وتريل 1.5× ATR — تشديد فقط</li>
          <li>🎯 هدف 4R لكل المحركات · بدون إغلاق جزئي</li>
          <li>🏛 سوينغ 1H: اتجاه 4H · إعادة اختبار FVG أو Order Block · مخاطرة 1.5% · حتى 3 لكل معدن يومياً</li>
          <li>⚡ سكالب M5: ذهب فقط · لوت حتى 0.02 · سقف مخاطرة 20$ · صفقتان يومياً</li>
          <li>🚀 انفجار M15: صفقة واحدة مفتوحة عبر المعدنين · سقف مخاطرة 20$</li>
          <li>🧷 حارس انزلاق: 25% من مسافة الستوب مقارنةً بالسعر المخطط</li>
          <li>📰 حماية الأخبار: تجميد الدخول قبل 20 دقيقة · إغلاق صفقات البوت قبل 5 دقائق</li>
          <li>♾️ حدّا الخسارة اليومي والأسبوعي ملغيان — الحماية بالستوب لكل صفقة</li>
        </ul>
      </section>

      <div className="overflow-hidden rounded-lg border">
        <BrokerChart />
      </div>

      <section className="rounded-lg border bg-card p-3">
        <h2 className="mb-2 font-semibold">الصفقات المفتوحة</h2>
        {data.positions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            لا يوجد — المحركات بانتظار إشارة مكتملة
          </p>
        ) : (
          <ul className="space-y-1 text-sm">
            {data.positions.map((p) => (
              <li key={p.ticket} className="flex flex-wrap justify-between gap-2">
                <span>
                  {p.symbol} · {p.type === "BUY" ? "🟢 شراء" : "🔴 بيع"}{" "}
                  <span className="num">{p.volume}</span> @ <span className="num">{p.price}</span> · 🛑{" "}
                  <span className="num">{p.sl || "—"}</span> · 🎯{" "}
                  <span className="num">{p.tp || "—"}</span>
                </span>
                <span className={`num ${p.profit >= 0 ? "text-bull" : "text-bear"}`}>
                  {p.profit >= 0 ? "+" : ""}
                  {p.profit.toFixed(2)}$
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-lg border bg-card p-3">
        <h2 className="mb-2 font-semibold">آخر الإشارات</h2>
        {data.signals.length === 0 ? (
          <p className="text-sm text-muted-foreground">لا إشارات بعد</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {data.signals.map((s) => (
              <li key={s.id} className="flex flex-wrap justify-between gap-2">
                <span>
                  {s.symbol} · {s.side === "long" ? "🟢 شراء" : "🔴 بيع"} ·{" "}
                  {s.type === "fvg" ? "FVG" : "Order Block"} ·{" "}
                  <span className="num">{s.entry}</span> → 🎯 <span className="num">{s.target}</span>{" "}
                  · 🛑 <span className="num">{s.stop}</span>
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

function Stat({ label, value, plain }: { label: string; value: number | null; plain?: boolean }) {
  const tone = plain || value == null || value === 0 ? "" : value > 0 ? "text-bull" : "text-bear";
  return (
    <span>
      {label}: <span className={`num ${tone}`}>{money(value)}</span>
    </span>
  );
}

function Card({ label, value, tone }: { label: string; value: string; tone?: "up" | "down" }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div
        className={`num text-right text-lg font-bold ${tone === "up" ? "text-bull" : tone === "down" ? "text-bear" : ""}`}
      >
        {value}
      </div>
    </div>
  );
}
