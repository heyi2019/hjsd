import { Tooltip } from "antd";
import type { ReactNode } from "react";
import "./ReportColumns.css";

type Column = { start: number; end: number; color: string; description: string };
type Group = { key: string; bars: Column[]; onClick?: () => void; caption: ReactNode };

// 数值仅用于坐标，标签与提示保留接口原值。正负数据共用零线。
export function ReportColumns({ groups, linked = false }: { groups: Group[]; linked?: boolean }) {
  const values = groups.flatMap(group => group.bars.flatMap(bar => [bar.start, bar.end]));
  if (!values.length || !values.every(Number.isFinite)) return <p className="muted">暂无完整数据</p>;
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const y = (value: number) => 148 - (value - min) / span * 132;
  const width = groups.length * 100;
  return <div className="report-columns">
    {min === 0 && max === 0 && <span className="report-columns__zero">各项均为零</span>}
    <svg viewBox={`0 0 ${width} 160`} preserveAspectRatio="none" aria-hidden>
      {[16, 60, 104, 148].map(level =>
        <line key={level} x2={width} y1={level} y2={level} stroke="var(--desk-line)" strokeDasharray="3 3" />)}
      <line x2={width} y1={y(0)} y2={y(0)} stroke="var(--color-text-tertiary)" />
      {groups.map(({ key, bars, onClick }, index) => <g key={key} onClick={onClick} className={onClick ? "report-columns__action" : undefined}>
        {onClick && <rect x={index * 100} width={100} height={160} fill="transparent" />}
        {bars.map(({ start, end, color, description }, i) => {
          const x = index * 100 + (linked ? 29 : 24 + 28 * i);
          const height = Math.abs(y(start) - y(end));
          return <g key={description}>
            <rect x={x} y={Math.min(y(start), y(end))} width={linked ? 42 : 24} height={height} fill={color} rx={Math.min(3, height / 2)}>
              <title>{description}</title>
            </rect>
            {linked && index + 1 < groups.length && <line x1={x + 42} x2={x + 100} y1={y(end)} y2={y(end)}
              stroke="var(--color-text-secondary)" strokeDasharray="4 3" />}
          </g>;
        })}
      </g>)}
    </svg>
    <div className="report-columns__labels">
      {groups.map(group => <Tooltip key={group.key} trigger={["hover", "focus"]}
        title={group.bars.map(bar => <div key={bar.description}>{bar.description}</div>)}>
        <div tabIndex={group.onClick ? undefined : 0}>{group.caption}</div>
      </Tooltip>)}
    </div>
  </div>;
}
