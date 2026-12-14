import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import "./DesktopTrendChart.css";

type Point = {
  date: string;
  offset: number;
  value: number;
  display: string;
};

function scaleFor(values: number[], currency: boolean) {
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const raw = (high - low || 4) / 4;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(currency ? 0.01 : 1, ([1, 2, 2.5, 5, 10].find(n => n * base >= raw) ?? 10) * base);
  const interval = currency ? step : Math.ceil(step);
  const first = Math.floor(low / interval);
  const last = high === low ? 4 : Math.ceil(high / interval);
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => (first + i) * interval);
  return { ticks, y: (value: number) => 150 - (value / interval - first) * 125 / (last - first) };
}

/** 日、月报共享绘图区。日期按真实间隔定位，缺月只画虚线，不补零或填色。 */
export function DesktopTrendChart({ points, label, unit, monthly = false }: {
  points: Point[]; label: string; unit: string; monthly?: boolean;
}) {
  const id = useId();
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [cursor, setCursor] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!plot.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) setWidth(entry.contentRect.width);
    });
    observer.observe(plot.current);
    return () => observer.disconnect();
  }, []);

  const { ticks, y } = scaleFor(points.map(p => p.value), unit === "元");
  const first = points[0];
  const last = points[points.length - 1];
  const span = last.offset - first.offset;
  const multiYear = first.date.slice(0, 4) !== last.date.slice(0, 4);
  const data = points.map(point => ({
    ...point,
    x: span ? 30 + (point.offset - first.offset) * 540 / span : 300,
    y: y(point.value),
  }));
  const active = cursor == null ? undefined : data[cursor];
  const pointAt = (event: PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width) return;
    const x = (event.clientX - bounds.left) * 600 / bounds.width;
    setCursor(data.reduce((best, point, i) => Math.abs(point.x - x) < Math.abs(data[best].x - x) ? i : best, 0));
  };
  const labels: typeof data = [];
  const spacing = Math.max(56, monthly ? Math.max(...data.map(p => p.display.length)) * 8 + 20 : 100);
  for (const point of data) {
    const prev = labels[labels.length - 1];
    if (!prev || point === data[data.length - 1] ||
      (Math.round((point.x - prev.x) * width / 600) >= spacing && (570 - point.x) * width / 600 >= spacing * 0.8)) labels.push(point);
  }
  const baseline = y(0);
  const area = data.map((p, i) => {
    const prev = data[i - 1];
    const next = data[i + 1];
    const start = !prev || p.offset - prev.offset > 1;
    const end = !next || next.offset - p.offset > 1;
    return `${start ? `M${p.x} ${baseline}` : ""} L${p.x} ${p.y} ${end ? `L${p.x} ${baseline} Z` : ""}`;
  }).join(" ");
  // SVG 横向自适应，文字、提示框和圆点保持原始像素比例。
  const ratio = 600 / width;
  // 标签以像素绘制，限制文字中心而不移动数据点。过密时通过悬停或键盘读取。
  const halfLabel = spacing / 2;
  const centers = labels.map(p => Math.max(halfLabel, Math.min(width - halfLabel, p.x / ratio)));
  const showValues = monthly && !active && labels.length === data.length && width >= spacing
    && centers.every((x, i) => !i || x - centers[i - 1] >= spacing - 8);
  const tip = active ? `${active.date}：${active.display} ${unit}` : "";
  const tipWidth = Math.min(width, tip.length * 8 + 24);
  const tipX = active ? Math.max(tipWidth / 2, Math.min(width - tipWidth / 2, active.x / ratio)) : 0;
  return <div className="desktop-trend">
    <div className="desktop-trend__axis" aria-hidden>
      {ticks.map(tick => <span key={tick}>{tick.toLocaleString("zh-CN", { maximumFractionDigits: 3 })}</span>)}
    </div>
    <div className="desktop-trend__plot" ref={plot}>
      <svg role="img" aria-label={label} viewBox="0 0 600 175" preserveAspectRatio="none"
        onPointerMove={pointAt} onPointerDown={pointAt} onPointerLeave={event => { if (event.pointerType !== "touch") setCursor(null); }}
        tabIndex={0} onFocus={() => setCursor(current => current ?? 0)} onBlur={() => setCursor(null)} onKeyDown={event => {
          if (event.key === "Escape") setCursor(null);
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          setCursor(event.key === "ArrowRight" ? Math.min((cursor ?? -1) + 1, data.length - 1) : Math.max((cursor ?? data.length) - 1, 0));
        }}>
        <desc>{data.map(p => p.date + "：" + p.display + " " + unit).join("；")}</desc>
        <defs><linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1="25" x2="0" y2="150">
          <stop stopColor="currentColor" stopOpacity=".21" />
          <stop offset="100%" stopColor="currentColor" stopOpacity=".025" />
        </linearGradient></defs>
        {ticks.map(tick => <line key={tick} x1="0" x2="600" y1={y(tick)} y2={y(tick)}
          className="desktop-trend__grid" strokeDasharray={tick ? "3 5" : undefined} />)}
        <path d={area} fill={`url(#${id})`} />
        {data.slice(1).map((p, index) => {
          const prev = data[index];
          const gap = p.offset - prev.offset > 1;
          return <line key={p.date} x1={prev.x} y1={prev.y} x2={p.x} y2={p.y}
            className={gap ? "desktop-trend__line profit-trend__line--gap" : "desktop-trend__line"} />;
        })}
        {active && <line className="daily-trend__cursor" x1={active.x} x2={active.x} y1={active.y} y2="150" />}
        {data.map(p => <circle key={p.date} cx={p.x} cy={p.y} r={active === p ? 5 : 3}
          transform={`translate(${p.x} 0) scale(${ratio} 1) translate(${-p.x} 0)`}
          className="desktop-trend__dot" opacity={monthly || active === p ? 1 : 0} />)}
        {labels.map((p, index) => <g key={p.date} className="desktop-trend__label" transform={`translate(${p.x} 0) scale(${ratio} 1)`}>
          <text y="171">{monthly ? (multiYear ? p.date : Number(p.date.slice(5)) + "月") : p.date.slice(5).replace("-", "/")}</text>
          {showValues && <text className="desktop-trend__value" x={centers[index] - p.x / ratio}
            y={p.value < 0 && p.y < 138 ? p.y + 18 : p.y - 10}>{p.display}</text>}
        </g>)}
        {active && <g className="desktop-trend__tooltip" transform={`scale(${ratio} 1) translate(${tipX} ${active.y - 10})`}>
          <rect x={-tipWidth / 2} y="-28" width={tipWidth} height="28" rx="7" />
          <text y="-10" aria-live="polite">{tip}</text>
        </g>}
      </svg>
    </div>
  </div>;
}
