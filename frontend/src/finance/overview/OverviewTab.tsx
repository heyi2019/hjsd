import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { MetricBars, MetricRing } from "../../shared/ui/MetricCharts";
/** 资金账户总览 Tab：各资金池余额与收支汇总。 */
import { Card } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DataTable, MoneyText, PermissionButton, StatRow, StatusTag } from "../../shared/ui";
import { useListViewColumns } from "../../shared/lib/listColumns";
import type { FinancePageController } from "../controller/useFinancePageController";
import { POOL_STATUS_LABEL } from "../../shared/lib/labels";
import type { Pool } from "../../shared/api/types/finance";

export function OverviewTab({ ctrl }: { ctrl: Pick<FinancePageController, "pools" | "balances" | "overview" | "totalAvailable" | "totalDeposit" | "openTransfer" | "fundsLoading" | "fundsReady" | "fundsError"> }) {
  const { pools, balances, overview, totalAvailable, totalDeposit, openTransfer, fundsLoading, fundsReady, fundsError } = ctrl;
  const unavailable = fundsError ? "不可用" : null;
  const { arrange: arrangeFundPoolColumns } = useListViewColumns("FUND_POOLS");
  const poolColumns: ColumnsType<Pool> = [
    {
      title: "资金账户",
      key: "pool_code",
      dataIndex: "name",
      render: (_v, row) => row.name,
      className: "ui-col-wrap",
      onCell: () => ({ className: "ui-col-wrap" }),
    },
    { title: "状态", dataIndex: "status", width: 100, render: (v: string) => <StatusTag status={v} label={POOL_STATUS_LABEL[v]} optionSet="POOL_STATUS" /> },
    { title: "收入", key: "income", align: "right", render: (_v, row) => <MoneyText value={balances[row.id]?.income} /> },
    { title: "支出", key: "expense", align: "right", render: (_v, row) => <MoneyText value={balances[row.id]?.expense} /> },
    { title: "押金", key: "deposit_held", align: "right", render: (_v, row) => <MoneyText value={balances[row.id]?.deposit_held} /> },
    { title: "可用余额", key: "available", align: "right", render: (_v, row) => <MoneyText value={balances[row.id]?.available} strong /> },
  ];
  const mobile = useH5Viewport();
  const stats = (
      <StatRow illustrations={["wallet", "coins", "shield", "list"]}
        items={[
          { label: "资金总额", amount: overview?.total_funds ?? unavailable },
          { label: "可用余额合计", amount: totalAvailable },
          { label: "押金占用", amount: totalDeposit },
          { label: "在途成本", amount: overview?.in_transit_cost ?? unavailable },
        ]}
      />
  );
  return <>
    {!mobile && stats}
    {!mobile && fundsReady && overview && !fundsError && <div className="desktop-visuals">
      <MetricRing title="可用余额分布" money items={(overview.items ?? []).map(item => ({ label: item.pool_name, value: item.available }))} />
      <MetricBars title="各账户可用余额" items={(overview.items ?? []).map(item => ({ label: item.pool_name, value: item.available }))} />
    </div>}
    <Card
      className="glass"
      title={<h2 className="ui-card-heading">总览</h2>}
      extra={
        <PermissionButton permission="finance.transfer" type="primary" disabled={!fundsReady || fundsLoading || Boolean(fundsError)} onClick={openTransfer}>
          划转
        </PermissionButton>
      }
    >
      {mobile && stats}
      <DataTable<Pool>
        className="finance-overview-records"
        h5Summary={["pool_code", "status", "available", "deposit_held", "income", "expense"]}
        columns={arrangeFundPoolColumns(poolColumns)}
        rows={fundsReady ? pools : []}
        pagination={false}
        page={1}
        pageSize={10}
        total={fundsReady ? pools.length : 0}
        emptyText={fundsError ? "资金数据不可用，请点击重新加载" : "尚未配置资金账户"}
        loading={fundsLoading}
        onPageChange={() => undefined}
      />
    </Card>
  </>;
}
