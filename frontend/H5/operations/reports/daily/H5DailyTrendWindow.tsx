import { useRef, type ReactNode } from "react";
import { TREND_SPAN, TREND_WIDTH } from "@/shared/ui/charts/ReportTrendChart";
import "./H5DailyTrendWindow.css";

type Drag = { id: number; x: number; y: number; origin: number; step: number; horizontal: boolean };

/** 折线跟手移动，横向位移按真实点距换算成日，纵向滚动交给浏览器。 */
export function H5DailyTrendWindow({ offset, limit, days, onChange, children }: {
  offset: number;
  limit: number;
  days: number;
  onChange: (offset: number) => void;
  children: ReactNode;
}) {
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const wheel = useRef({ last: 0, position: 0 });
  const clamp = (value: number) => Math.min(limit, Math.max(0, value));
  const interval = TREND_SPAN / (days - 1);
  const dayWidth = (el: HTMLElement) => {
    const plot = el.querySelector("svg") ?? el;
    return plot.getBoundingClientRect().width * interval / TREND_WIDTH;
  };
  const finish = (el: HTMLElement) => {
    drag.current = null;
    el.style.removeProperty("--trend-shift");
  };

  return <div className="h5-daily-trend-window"
    onPointerDownCapture={event => {
      if (event.button || event.isPrimary === false) return;
      wheel.current.last = 0;
      suppressClick.current = false;
      const step = dayWidth(event.currentTarget);
      if (!step) return;
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: offset, step, horizontal: false };
      // 轻点由图表的 click 选日，避免拖动时先跳到手指的落点。
      event.stopPropagation();
    }}
    onPointerMoveCapture={event => {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      event.stopPropagation();
      const dx = event.clientX - start.x;
      if (!start.horizontal) {
        const dy = event.clientY - start.y;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 5) return;
        suppressClick.current = true;
        if (Math.abs(dy) >= Math.abs(dx)) return finish(event.currentTarget);
        start.horizontal = true;
        if (event.isTrusted) event.currentTarget.setPointerCapture(event.pointerId);
      }
      const position = clamp(start.origin + dx / start.step);
      const next = Math.round(position);
      // 不足一天的位移只平移数据线，松手后对齐日期，坐标轴保持固定。
      event.currentTarget.style.setProperty("--trend-shift", (position - next) * interval + "px");
      onChange(next);
    }}
    onPointerUp={event => { if (drag.current?.id === event.pointerId) finish(event.currentTarget); }}
    onPointerCancelCapture={event => {
      if (drag.current?.id === event.pointerId) finish(event.currentTarget);
      event.stopPropagation();
    }}
    onClickCapture={event => {
      if (suppressClick.current && event.detail > 0) event.stopPropagation();
    }}
    onWheel={event => {
      if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      const step = dayWidth(event.currentTarget);
      if (!step) return;
      const scroll = wheel.current;
      if (!scroll.last || event.timeStamp - scroll.last > 180) scroll.position = offset;
      scroll.last = event.timeStamp;
      scroll.position = clamp(scroll.position - event.deltaX / step);
      onChange(Math.round(scroll.position));
    }}
    onKeyDown={event => {
      if (event.key !== "PageUp" && event.key !== "PageDown") return;
      event.preventDefault();
      wheel.current.last = 0;
      onChange(clamp(offset + (event.key === "PageUp" ? 1 : -1)));
    }}>
    {children}
  </div>;
}
