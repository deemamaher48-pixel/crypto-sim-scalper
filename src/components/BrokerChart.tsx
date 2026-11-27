import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { getBrokerCandles } from "@/functions/gold.functions";

const FRAMES = [
  ["15m", "15 د"],
  ["1h", "ساعة"],
  ["4h", "4 ساعات"],
] as const;
type Frame = (typeof FRAMES)[number][0];

// Gold chart drawn from the broker's own (Inzo) candles — the same bars the bot analyses.
export default function BrokerChart() {
  const [symbol, setSymbol] = useState<"XAUUSD" | "XAGUSD">("XAUUSD");
  const [tf, setTf] = useState<Frame>("1h");
  const fn = useServerFn(getBrokerCandles);
  const { data } = useQuery({
    queryKey: ["broker-candles", symbol, tf],
    queryFn: () => fn({ data: { interval: tf, symbol } }),
    refetchInterval: 10_000,
  });
  const box = useRef<HTMLDivElement>(null);
  const api = useRef<{ chart: any; series: any } | null>(null);
  const latestRows = useRef(data?.rows);
  latestRows.current = data?.rows;

  useEffect(() => {
    let dead = false;
    import("lightweight-charts").then(({ createChart, CandlestickSeries }) => {
      if (dead || !box.current) return;
      const css = getComputedStyle(document.documentElement);
      // Chart library requires RGB; let the browser resolve semantic OKLCH tokens.
      const c = (v: string) => {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext("2d");
        if (!ctx) return css.getPropertyValue(v).trim();
        ctx.fillStyle = css.getPropertyValue(v).trim();
        ctx.fillRect(0, 0, 1, 1);
        const pixel = ctx.getImageData(0, 0, 1, 1).data;
        return `rgb(${pixel[0]}, ${pixel[1]}, ${pixel[2]})`;
      };
      const chart = createChart(box.current, {
        autoSize: true,
        layout: { background: { color: "transparent" }, textColor: c("--muted-foreground") },
        grid: { vertLines: { visible: false }, horzLines: { visible: false } },
        timeScale: { timeVisible: true },
      });
      const series = chart.addSeries(CandlestickSeries, {
        priceFormat: {
          type: "price",
          precision: symbol === "XAGUSD" ? 3 : 2,
          minMove: symbol === "XAGUSD" ? 0.001 : 0.01,
        },
      });
      api.current = { chart, series };
      if (latestRows.current?.length)
        series.setData(
          latestRows.current.map((r) => ({
            time: r.time as any,
            open: r.open,
            high: r.high,
            low: r.low,
            close: r.close,
          })),
        );
    });
    return () => {
      dead = true;
      api.current?.chart.remove();
      api.current = null;
    };
  }, [symbol]);

  useEffect(() => {
    if (!api.current) return;
    if (!data?.rows.length) {
      api.current.series.setData([]);
      return;
    }
    api.current.series.setData(
      data.rows.map((r) => ({
        time: r.time,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
      })),
    );
  }, [data]);

  const last = data?.rows.at(-1);
  const stale = !data?.rows.length || (data.ageSec ?? 999) > 180;
  return (
    <div className="p-2">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
        <div className="flex gap-1">
          <Button
            size="sm"
            variant={symbol === "XAUUSD" ? "default" : "outline"}
            onClick={() => setSymbol("XAUUSD")}
          >
            الذهب
          </Button>
          <Button
            size="sm"
            variant={symbol === "XAGUSD" ? "default" : "outline"}
            onClick={() => setSymbol("XAGUSD")}
          >
            الفضة
          </Button>
        </div>
        <span className="font-semibold">{symbol} · إنزو</span>
        {last && (
          <span className="font-mono">{last.close.toFixed(symbol === "XAGUSD" ? 3 : 2)}</span>
        )}
        <span className={stale ? "text-destructive" : "text-primary"}>
          {stale ? "● الشموع ما عم توصل" : "● مباشر من البروكر"}
        </span>
        <div className="ms-auto flex gap-1">
          {FRAMES.map(([v, l]) => (
            <Button
              key={v}
              size="sm"
              variant={tf === v ? "default" : "secondary"}
              onClick={() => setTf(v)}
            >
              {l}
            </Button>
          ))}
        </div>
      </div>
      <div ref={box} className="h-[420px] w-full" />
    </div>
  );
}
