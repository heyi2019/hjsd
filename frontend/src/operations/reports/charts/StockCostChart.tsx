import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { Segmented } from "antd";
import { useState, type ReactNode } from "react";
import { reportsApi } from "@/shared/api/reports.api";
import type { StockGroup } from "@/shared/api/types/reporting";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { money } from "@/shared/lib/format";
import { useSession } from "@/shared/state/session";
import { ErrorBanner } from "@/shared/ui";
import type { DetailSelection } from "../ReportDetailModal";
import { type ReportRange, useReport } from "../shared";
import { ReportBars } from "./ReportBars";

export function StockCostChart({ period, inspect, children }: {
  children?: ReactNode;
  period: ReportRange["params"];
  inspect: (selection: DetailSelection) => void;
}) {
  const [group, setGroup] = useState<StockGroup>("game");
  const { can } = useSession();
  const { gameLabel, channelLabel } = useGameReferences();
  const { data, loading, error, reload } = useReport(async () => ({
    group, rows: await reportsApi.stockGroups({ ...period, stock_group: group }),
  }), [period.from, period.to, group], result => Array.isArray(result.rows));
  const rows = data?.group === group ? data.rows : [];
  const groupLabel = group === "game" ? gameLabel : channelLabel;

  return <>
    <ReportBars title="在库资金占用" permission="inventory.read"
    control={<>
      <Segmented aria-label="在库资金占用维度" value={group} onChange={setGroup}
        options={[{ label: "按游戏", value: "game" }, { label: "按渠道", value: "channel" }]} />
      {error ? <ErrorBanner error={error} onRetry={reload} retrying={loading} />
        : loading || data?.group !== group ? <ChartRegion loading height={48} />
        : rows.length === 0 ? <p className="muted">所选范围暂无在库订单</p> : null}
    </>}
    rows={rows.map(row => {
      const label = groupLabel(row.name);
      return {
        key: row.key,
        label,
        value: Number(row.cost),
        display: money(row.cost) + " 元",
        onOpen: can("inventory.read") ? () => inspect({
          dimension: "stock", stockGroup: group, group: row.key, title: label + " · 在库订单",
        }) : undefined,
      };
    })} />
    {!loading && children}
  </>;
}
