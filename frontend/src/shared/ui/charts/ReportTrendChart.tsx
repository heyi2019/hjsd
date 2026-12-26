import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "@h5/shared/ui/charts/H5ReportTrend.css";
import "./DesktopTrendChart.css";
import "./ReportTrendChart.css";

export const TREND_WIDTH = 600;
const TREND_PADDING = 30;
export const TREND_SPAN = TREND_WIDTH - 2 * TREND_PADDING;

type Point = {
  date: string;
  offset: number;
  value: number | null;
  display: string;
  annotation?: string;
  secondary?: number | null;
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

/** 横轴严格递增时二分定位，等距沿用前一点；异常或重复坐标保留首次匹配。 */
function nearestPoint(data: { x: number }[], x: number, ordered: boolean) {
  if (!ordered) return data.reduce((best, point, i) => Math.abs(point.x - x) < Math.abs(data[best].x - x) ? i : best, 0);
  let left = 0;
  let right = data.length - 1;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (data[mid].x < x) left = mid + 1;
    else right = mid;
  }
  return left > 0 && Math.abs(x - data[left - 1].x) <= Math.abs(data[left].x - x) ? left - 1 : left;
}

function trendLayout(points: Point[], unit: string, width: number, mobile: boolean, monthly: boolean) {
  const { ticks, y } = scaleFor(points.flatMap(p => [p.value, p.secondary].filter((v): v is number => v != null)), unit === "元");
  const first = points[0];
  const last = points[points.length - 1];
  const span = last.offset - first.offset;
  const multiYear = first.date.slice(0, 4) !== last.date.slice(0, 4);
  const data = points.map(point => ({
    ...point,
    x: span ? TREND_PADDING + (point.offset - first.offset) * TREND_SPAN / span : TREND_WIDTH / 2,
    y: point.value == null ? 87.5 : y(point.value),
  }));
  const ordered = data.every((point, i) => !i || point.x > data[i - 1].x);
  const ratio = TREND_WIDTH / width;
  const labels: typeof data = [];
  const spacing = mobile ? (monthly ? (multiYear ? 68 : 38) : 48)
    : Math.max(56, monthly ? Math.max(...data.map(p => p.display.length)) * 8 + 20 : 100);
  // 首尾日期可向内收，按实际文字的中心间距去掉拥挤的中间标签，数据点保持原位。
  const center = (x: number) => Math.max(spacing / 2, Math.min(width - spacing / 2, x / ratio));
  const labelX = (x: number) => mobile ? center(x) : x / ratio;
  for (const point of data) {
    const prev = labels[labels.length - 1];
    if (!prev || point === data[data.length - 1] ||
      (Math.round(labelX(point.x) - labelX(prev.x)) >= spacing && labelX(TREND_WIDTH - TREND_PADDING) - labelX(point.x) >= spacing * (mobile ? 1 : .8))) {
      labels.push(point);
    }
  }
  const baseline = y(0);
  const area = data.map((p, i) => {
    const prev = data[i - 1];
    const next = data[i + 1];
    if (p.value == null) return "";
    const start = prev?.value == null || p.offset - prev.offset > 1;
    const end = next?.value == null || next.offset - p.offset > 1;
    return `${start ? `M${p.x} ${baseline}` : ""} L${p.x} ${p.y} ${end ? `L${p.x} ${baseline} Z` : ""}`;
  }).join(" ");
  // SVG 横向自适应，文字、提示框和圆点保持原始像素比例。
  const centers = labels.map(p => center(p.x));
  const canShowValues = !mobile && monthly && labels.length === data.length && width >= spacing
    && centers.every((x, i) => !i || x - centers[i - 1] >= spacing - 8);
  const description = data.map(p => p.date + "：" + p.display + (p.value == null ? "" : " " + unit)).join("；");
  return { ticks, y, first, multiYear, data, ordered, ratio, labels, baseline, area, centers, canShowValues, description };
}

/** 日、月报共享绘图区。日期按真实间隔定位，缺月只画虚线，不补零或填色。 */
export function ReportTrendChart({ points, label, unit, monthly = false, singlePointAction = false, selectedDate, onSelectDate, panByDay = false }: {
  points: Point[]; label: string; unit: string; monthly?: boolean; singlePointAction?: boolean; selectedDate?: string; onSelectDate?: (day: string) => void;
  panByDay?: boolean;
}) {
  const id = useId();
  const mobile = useH5Viewport();
  const scope = mobile ? "h5-report-trend" : "desktop-trend";
  const single = monthly && points.length === 1 && mobile;
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(mobile ? 280 : 900);
  const [cursor, setCursor] = useState<number | null>(null);
  const beforeTouch = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!plot.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) setWidth(entry.contentRect.width);
    });
    observer.observe(plot.current);
    return () => observer.disconnect();
  }, [single]);

  const { ticks, y, first, multiYear, data, ordered, ratio, labels, baseline, area, centers, canShowValues, description } =
    useMemo(() => trendLayout(points, unit, width, mobile, monthly), [points, unit, width, mobile, monthly]);
  // 平移后，相同的游标下标已指向另一天，读数跟随新的日期窗口。
  useLayoutEffect(() => { if (panByDay) setCursor(null); }, [panByDay, first.date]);
  const pinned = selectedDate ? data.find(point => point.date === selectedDate) : undefined;
  const initialIndex = pinned ? data.indexOf(pinned) : mobile ? data.length - 1 : 0;
  const active = cursor == null ? pinned : data[cursor];
  const pointAt = (event: PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width) return;
    const x = (event.clientX - bounds.left) * TREND_WIDTH / bounds.width;
    setCursor(nearestPoint(data, x, ordered));
  };
  const showValues = canShowValues && !active;
  const tip = active ? `${active.date}：${active.display}${active.value == null ? "" : " " + unit}${active.annotation ? " · " + active.annotation : ""}` : "";
  const tipWidth = Math.min(width, tip.length * 8 + 24);
  const tipX = active ? Math.max(tipWidth / 2, Math.min(width - tipWidth / 2, active.x / ratio)) : 0;
  // 单月没有可比较的区间。保留原始读数，不把单个点连成一条线。
  if (single && singlePointAction && onSelectDate) return <button type="button" className="h5-report-trend__single"
    aria-label={label + " " + first.date + " " + first.display + " " + unit} onClick={() => onSelectDate(first.date)}>
    <span>仅 {first.date} 有记录</span><strong>{first.display} <small>{unit}</small></strong>
  </button>;
  if (single) return <div className="h5-report-trend__single" role="img" aria-label={label} aria-description={`${first.date} ${first.display} ${unit}`}>
    <span>仅 {first.date} 有记录</span><strong>{first.display} <small>{unit}</small></strong>
  </div>;
  const selected = active ?? data[data.length - 1];
  const marker = mobile ? selected : active;
  const reverse = mobile && baseline < 87.5;
  return <div className={scope}>
    {mobile && <div className={monthly ? "profit-trend__readout" : "daily-trend__readout"}>
      <span aria-live="polite" aria-atomic="true"><span>{selected.date}：</span><strong>{selected.display} {selected.value != null && <small>{unit}</small>}</strong></span>
      {selected.display.length <= 12 && <span className="h5-report-trend__hint">{panByDay ? "拖动逐日查看" : "点按或滑动"}</span>}
    </div>}
    <div className={`${scope}__axis`} aria-hidden>
      {ticks.map(tick => <span key={tick}>{tick.toLocaleString("zh-CN", mobile && Math.abs(tick) >= 10000
        ? { notation: "compact", maximumFractionDigits: 2 } : { maximumFractionDigits: 3 })}</span>)}
    </div>
    <div className={`${scope}__plot`} ref={plot}>
      <svg role="img" aria-label={label} viewBox={`0 0 ${TREND_WIDTH} 175`} preserveAspectRatio="none"
        onClick={onSelectDate ? event => {
          const box = event.currentTarget.getBoundingClientRect();
          if (box.width) onSelectDate(data[nearestPoint(data, (event.clientX - box.left) * TREND_WIDTH / box.width, ordered)].date);
        } : undefined}
        onPointerMove={pointAt} onPointerDown={event => {
          if (event.pointerType === "touch") beforeTouch.current = cursor;
          pointAt(event);
        }}
        onPointerCancel={event => {
          // 纵向滑动被浏览器接管，撤回手指落下时的临时读数。
          if (event.pointerType === "touch") setCursor(beforeTouch.current);
        }}
        onPointerLeave={event => { if (event.pointerType !== "touch") setCursor(null); }}
        tabIndex={0} aria-keyshortcuts="ArrowLeft ArrowRight Home End Escape"
        onFocus={() => { if (!mobile) setCursor(current => current ?? initialIndex); }}
        onBlur={() => setCursor(null)} onKeyDown={event => {
          const index = cursor ?? initialIndex;
          switch (event.key) {
            case "Enter": case " ": if (onSelectDate) { onSelectDate(data[index].date); event.preventDefault(); } return;
            case "Escape": setCursor(null); return;
            case "Home": setCursor(0); break;
            case "End": setCursor(data.length - 1); break;
            case "ArrowLeft": setCursor(Math.max(index - 1, 0)); break;
            case "ArrowRight": setCursor(Math.min(index + 1, data.length - 1)); break;
            default: return;
          }
          event.preventDefault();
        }}>
        <desc>{description}</desc>
        <defs><linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1={reverse ? 150 : 25} x2="0" y2={reverse ? 25 : 150}>
          <stop stopColor="currentColor" stopOpacity={mobile ? .33 : .21} />
          {mobile && <stop offset="60%" stopColor="var(--chart-2)" stopOpacity=".13" />}
          <stop offset="100%" stopColor="currentColor" stopOpacity=".025" />
        </linearGradient></defs>
        {ticks.map(tick => <line key={tick} x1="0" x2={TREND_WIDTH} y1={y(tick)} y2={y(tick)}
          className={`${scope}__grid`} strokeDasharray={tick ? "3 5" : undefined} />)}
        <g className={`${scope}__series`}>
          {!points.some(p => p.secondary !== undefined) && <path d={area} fill={`url(#${id})`} />}
          {data.slice(1).map((p, index) => {
            const prev = data[index];
            if (p.value == null || prev.value == null) return null;
            const gap = p.offset - prev.offset > 1;
            return <line key={p.date} x1={prev.x} y1={prev.y} x2={p.x} y2={p.y}
              className={`${scope}__line${gap ? " profit-trend__line--gap" : ""}`} />;
          })}
          {data.map((point, i) => {
            if (point.secondary == null) return null;
            const prev = data[i - 1];
            return <g key={point.date} stroke="var(--chart-5)">
              {prev?.secondary != null && <line x1={prev.x} y1={y(prev.secondary)} x2={point.x} y2={y(point.secondary)}
                strokeWidth="3" strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />}
              {marker === point && <circle cx={point.x} cy={y(point.secondary)} r="4" fill="var(--chart-5)" />}
            </g>;
          })}
          {marker && marker.value != null && <line className="daily-trend__cursor" x1={marker.x} x2={marker.x} y1={mobile && active ? 25 : marker.y} y2="150" />}
          {data.map(p => p.value != null && <circle key={p.date} cx={p.x} cy={p.y} r={marker === p ? 5 : 3}
            transform={`translate(${p.x} 0) scale(${ratio} 1) translate(${-p.x} 0)`}
            data-selected={mobile && selected === p ? true : undefined}
            className={`${scope}__dot`} opacity={monthly || marker === p ? 1 : 0} />)}
          {data.map(p => p.annotation && p.value != null && <g key={p.date}
            transform={`translate(${p.x} ${p.y}) scale(${ratio} 1)`}>
            <title>{p.date} {p.annotation}</title>
            <path d="M 0 -6 L 6 0 L 0 6 L -6 0 Z" fill="var(--chart-5)" />
          </g>)}
        </g>
        {labels.map((p, index) => <g key={p.date} className={`${scope}__label`} transform={`translate(${p.x} 0) scale(${ratio} 1)`}>
          <text y="171" x={mobile ? centers[index] - p.x / ratio : undefined} textAnchor="middle">
            {monthly ? (multiYear ? p.date : Number(p.date.slice(5)) + "月") : p.date.slice(5).replace("-", "/")}
          </text>
          {showValues && p.value != null && <text className="desktop-trend__value" x={centers[index] - p.x / ratio}
            y={p.value < 0 && p.y < 138 ? p.y + 18 : p.y - 10}>{p.display}</text>}
        </g>)}
        {!mobile && active && <g className="desktop-trend__tooltip" transform={`scale(${ratio} 1) translate(${tipX} ${active.y - 10})`}>
          <rect x={-tipWidth / 2} y="-28" width={tipWidth} height="28" rx="7" />
          <text y="-10" aria-live="polite">{tip}</text>
        </g>}
      </svg>
    </div>
  </div>;
}
