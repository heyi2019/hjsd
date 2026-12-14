import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { MetricBars, MetricRing } from "../../shared/ui/MetricCharts";
/** 资金账户总览 Tab：各资金池余额与收支汇总。 */
import { Card } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DataTable, MoneyText, PermissionButton, StatRow, StatusTag } from "../../shared/ui";
import { useListViewColumns } from "../../shared/lib/listColumns";
import type { FinancePageController } from "../controller/useFinancePageController";
import { POOL_STATUS_LABEL } from "../../shared/lib/labels";
import { formatHundredths, hundredths } from "../../shared/lib/money";
import type { FinanceOverview, Pool } from "../../shared/api/types/finance";

function FundsComposition({ overview }: { overview: FinanceOverview }) {
  const { total_funds, available, deposit_held, in_transit_cost } = overview;
  const [total, cash, held, cost] = [total_funds, available, deposit_held, in_transit_cost]
    .map(value => typeof value === "string" ? hundredths(value) : null);
  if (total == null || cash == null || held == null || cost == null) return null;
  // 以服务端已扣重的资金总额切分扇区，保留押金全额。原始在途成本仍展示在顶部。
  const transit = total - cash - held;
  const overlap = cost - transit;
  return <MetricRing title="资金构成" total={total_funds} caption="资金总额（元）" money items={[
    { label: "可用余额", value: available },
    { label: "在途成本", value: formatHundredths(transit) },
    { label: "押金占用", value: deposit_held },
  ]}>
    {overlap > 0n && <p className="muted">图中在途成本已剔除重复计入的押金 {formatHundredths(overlap)} 元。</p>}
  </MetricRing>;
}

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
      <StatRow illustrations={[["wallet", "blue"], ["coins", "teal"], ["shield", "orange"], ["box", "purple"]]}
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
      <FundsComposition overview={overview} />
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
