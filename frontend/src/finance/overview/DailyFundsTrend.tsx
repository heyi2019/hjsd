import { PageLoading } from "@/shared/ui/PageLoading";
import { BalanceNavigation } from "./balanceReturn";
import { ReconciliationOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Segmented } from "antd";
import { lazyPage } from "@/shared/reload/moduleRecovery";
import { Suspense, useContext, useState } from "react";
import type { FinanceOverview } from "@/shared/api/types/finance";
import { compareMoney } from "@/shared/lib/money";
import { money } from "@/shared/lib/format";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import "./DailyFundsTrend.css";

const AvailableBalanceTrend = lazyPage(() => import("./AvailableBalanceTrend")
  .then(({ AvailableBalanceTrend }) => ({ default: AvailableBalanceTrend })));

export function DailyFundsTrend({ overview, onOpen, onAccount }: {
  overview: FinanceOverview; onAccount?: (pool: number, day: string) => void; onOpen?: (day: string, direction: "inflow" | "outflow") => void;
}) {
  const mobile = useH5Viewport();
  const { period } = overview;
  const { restore } = useContext(BalanceNavigation);
  const [mode, setMode] = useState<"flows" | "balance">(!mobile && restore?.day ? "balance" : "flows");
  const [day, setDay] = useState("");
  const rows = period.daily ?? [];
  const selected = rows.find(row => row.day === day) ?? rows[rows.length - 1];
  const noActivity = mobile && Array.isArray(period.daily) && rows.every(row =>
    compareMoney(row.inflow, "0") === 0 && compareMoney(row.outflow, "0") === 0);
  const max = Math.max(1, ...rows.flatMap(row => [Number(row.inflow), Number(row.outflow)]));
  return <ListPanelCard title={mode === "flows" ? "每日收支趋势" : "可用余额走势"} className="daily-funds-trend-card" showH5Title>
    <div className="daily-funds-trend">
      <Segmented aria-label="资金趋势指标" value={mode} onChange={setMode}
        options={[{ label: "每日收支", value: "flows" }, { label: "可用余额", value: "balance" }]} />
      {mode === "balance" ? (
        <Suspense fallback={<PageLoading message="正在加载余额走势…" />}>
          <AvailableBalanceTrend overview={overview} onAccount={onAccount} />
        </Suspense>
      ) : <>
      <span className="muted">{period.start} 至 {period.as_of} · 上方流入，下方流出（元）</span>
      {noActivity || !selected ? <span className="muted daily-funds-empty">
        {mobile && <ReconciliationOutlined aria-hidden />}
        当前业务期间暂无每日收支数据
      </span> : <>
        <div className="daily-funds-scroll"><div className="daily-funds-bars">
          {rows.map(row => <button type="button" key={row.day} aria-pressed={row.day === selected.day}
            title={row.day + " 流入 " + money(row.inflow) + " 元，流出 " + money(row.outflow) + " 元"}
            aria-label={row.day + " 收支"} onFocus={() => setDay(row.day)} onMouseEnter={() => setDay(row.day)} onClick={() => setDay(row.day)}>
            <svg aria-hidden="true" width="100%" height="108" viewBox="0 0 100 200" preserveAspectRatio="none">
              <rect x="27" y={100 - Number(row.inflow) / max * 100} width="46" height={Number(row.inflow) / max * 100} />
              <rect x="27" y="100" width="46" height={Number(row.outflow) / max * 100} />
              <line x1="0" x2="100" y1="100" y2="100" />
            </svg>
            <small>{row.day.slice(8)}</small>
          </button>)}
        </div></div>
        <div className="daily-funds-values"><strong>{selected.day}</strong>
          {(["inflow", "outflow"] as const).map(key => <button type="button" className="funds-detail-link" key={key}
            disabled={!onOpen} onClick={() => onOpen?.(selected.day, key)}>
            {key === "inflow" ? "流入" : "流出"} {money(selected[key])} 元
          </button>)}
        </div>
      </>}
      </>}
    </div>
  </ListPanelCard>;
}
