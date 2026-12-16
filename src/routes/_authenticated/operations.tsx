import { createFileRoute, Link } from "@tanstack/react-router";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowRight, History } from "lucide-react";
import { getMt5Overview } from "@/functions/mt5-admin.functions";
import { Button } from "@/components/ui/button";

const overview = (fn: () => ReturnType<typeof getMt5Overview>) =>
  queryOptions({ queryKey: ["mt5"], queryFn: () => fn(), refetchInterval: 5000 });

export const Route = createFileRoute("/_authenticated/operations")({
  head: () => ({
    meta: [
      { title: "سجل العمليات — MT5 X DIAB ┃ P8" },
      { name: "description", content: "سجل آخر أوامر الذهب والفضة وحالة تنفيذها على MT5." },
      { property: "og:title", content: "سجل العمليات — MT5 X DIAB ┃ P8" },
      { property: "og:description", content: "متابعة أوامر البوت والأوامر اليدوية وحالة تنفيذها." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(overview(() => getMt5Overview())),
  component: Operations,
});

const ACTION: Record<string, string> = {
  BUY: "شراء",
  SELL: "بيع",
  CLOSE: "إغلاق",
  CLOSE_PARTIAL: "إغلاق جزئي",
  BREAKEVEN: "حماية شاندلير",
};
const STATUS: Record<string, string> = {
  executed: "تنفّذ",
  failed: "فشل",
  pending: "بالانتظار",
  leased: "عم يتنفذ",
  unknown: "بدون رد",
  cancelled: "ملغي",
};

function Operations() {
  const fetchFn = useServerFn(getMt5Overview);
  const { data } = useSuspenseQuery(overview(fetchFn));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <History className="h-5 w-5" /> سجل العمليات
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">MT5 X DIAB ┃ P8 · آخر 15 أمر · الذهب والفضة</p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link to="/dashboard">
            <ArrowRight className="h-4 w-4" /> العودة للوحة
          </Link>
        </Button>
      </div>
      {data.commands.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted-foreground">لا توجد عمليات مسجلة</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-right text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                {["التاريخ والوقت", "الرمز", "العملية", "اللوت", "المصدر", "الحالة"].map(
                  (label) => (
                    <th key={label} className="px-3 py-3 font-medium">
                      {label}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {data.commands.map((c) => (
                <tr key={c.id} className="border-b border-border hover:bg-muted/40">
                  <td className="num px-3 py-3">
                    {new Date(c.at).toLocaleString("ar", {
                      month: "2-digit",
                      day: "2-digit",
                      year: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </td>
                  <td className="px-3 py-3">
                    {c.symbol === "XAGUSD" ? "🥈" : "🥇"} {c.symbol}
                  </td>
                  <td className="px-3 py-3">{ACTION[c.action] ?? c.action}</td>
                  <td className="num px-3 py-3">{c.lot ?? "—"}</td>
                  <td className="px-3 py-3 text-muted-foreground">{c.auto ? "بوت" : "يدوي"}</td>
                  <td
                    className={`px-3 py-3 ${c.status === "failed" ? "text-destructive" : c.status === "executed" ? "text-primary" : "text-muted-foreground"}`}
                  >
                    {STATUS[c.status] ?? c.status}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
