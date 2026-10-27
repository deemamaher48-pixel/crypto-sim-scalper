import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getBrokerCandles } from "@/functions/gold.functions";

const FRAMES = [["1m", "دقيقة"], ["5m", "5 د"], ["15m", "15 د"], ["1h", "ساعة"]] as const;
type Frame = (typeof FRAMES)[number][0];

// Gold chart drawn from the broker's own (Inzo) candles — the same bars the bot analyses.
export default function BrokerChart() {
  const [tf, setTf] = useState<Frame>("1m");
  const fn = useServerFn(getBrokerCandles);
  const { data } = useQuery({ queryKey: ["broker-candles", tf], queryFn: () => fn({ data: { interval: tf } }), refetchInterval: 10_000 });
  const box = useRef<HTMLDivElement>(null);
  const api = useRef<{ chart: any; series: any } | null>(null);

  useEffect(() => {
    let dead = false;
    import("lightweight-charts").then(({ createChart, CandlestickSeries }) => {
      if (dead || !box.current) return;
      const css = getComputedStyle(document.documentElement);
      const c = (v: string) => `hsl(${css.getPropertyValue(v).trim()})`;
      const chart = createChart(box.current, {
        autoSize: true,
        layout: { background: { color: "transparent" }, textColor: css.getPropertyValue("--muted-foreground") ? c("--muted-foreground") : "#999" },
        grid: { vertLines: { visible: false }, horzLines: { visible: false } },
        timeScale: { timeVisible: true },
      });
      const series = chart.addSeries(CandlestickSeries, {});
      api.current = { chart, series };
    });
    return () => { dead = true; api.current?.chart.remove(); api.current = null; };
  }, []);

  useEffect(() => {
    if (!api.current || !data?.rows.length) return;
    api.current.series.setData(data.rows.map((r) => ({ time: r.time, open: r.open, high: r.high, low: r.low, close: r.close })));
  }, [data]);

  const last = data?.rows.at(-1);
  const stale = !data?.rows.length || (data.ageSec ?? 999) > 180;
  return (
    <div className="p-2">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">XAUUSD · إنزو</span>
        {last && <span className="font-mono">{last.close.toFixed(2)}</span>}
        <span className={stale ? "text-destructive" : "text-primary"}>{stale ? "● الشموع ما عم توصل" : "● مباشر من البروكر"}</span>
        <div className="ms-auto flex gap-1">
          {FRAMES.map(([v, l]) => (
            <button key={v} onClick={() => setTf(v)} className={`rounded px-2 py-1 ${tf === v ? "bg-primary text-primary-foreground" : "bg-muted"}`}>{l}</button>
          ))}
        </div>
      </div>
      <div ref={box} className="h-[420px] w-full" />
    </div>
  );
}
