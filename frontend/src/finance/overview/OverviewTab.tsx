import { H5FundsPie } from "@h5/finance/H5FundsPie";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { MetricBars, MetricRing } from "../../shared/ui/MetricCharts";
/** 资金账户总览 Tab：各资金池余额与收支汇总。 */
import { Flex } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DataTable, HelpHint, MoneyText, PermissionButton, StatRow, StatusTag } from "../../shared/ui";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { useListViewColumns } from "../../shared/lib/listColumns";
import type { FinancePageController } from "../controller/useFinancePageController";
import { POOL_STATUS_LABEL } from "../../shared/lib/labels";
import { money } from "../../shared/lib/format";
import type { FinanceOverview, Pool } from "../../shared/api/types/finance";

function FundsComposition({ overview, mobile = false }: { overview: FinanceOverview; mobile?: boolean }) {
  const { total_funds, available, deposit_held, inventory_occupied, deposit_overlap, in_transit_cost } = overview;
  const items = [
    { label: "可用余额", value: available },
    { label: "库存占用", value: inventory_occupied },
    { label: "押金占用", value: deposit_held },
    { label: "分期资金占用", value: overview.installment_occupied },
  ];
  const note = Number(deposit_overlap) > 0 && <p className="muted">
    在途成本 {money(in_transit_cost)} 元，库存占用已剔除重复计入的押金 {money(deposit_overlap)} 元。
  </p>;
  if (mobile) return <H5FundsPie total={total_funds} items={items} />;
  return <MetricRing title="资金构成" total={total_funds} caption="资金总额（元）" money items={items}>
    {note}
  </MetricRing>;
}

function PeriodSummary({ overview, mobile }: { overview: FinanceOverview; mobile: boolean }) {
  const { period, open_count, open_difference } = overview;
  const note = `统计至 ${period.as_of} · 收支不含内部划转`;
  return <section aria-label="本期资金变化">
    <Flex vertical gap="small">
      <h3 className="ui-card-heading">本期资金变化{mobile && <HelpHint label="本期资金变化">{note}</HelpHint>}</h3>
      <p className="muted">{period.start} 至 {period.end}{!mobile && ` · ${note}`}</p>
      <StatRow illustrations={["wallet", "coins", "list", "chart"]} items={[
        { label: "期初余额", amount: period.opening },
        { label: "本期流入", amount: period.inflow },
        { label: "本期流出", amount: period.outflow },
        { label: "本期净流入", amount: period.net },
      ]} />
      <Flex wrap gap="middle" className="finance-period-transfers">
        <strong>本期内部划转</strong>
        <span>转入 <MoneyText value={period.transfer_in} /> 元</span>
        <span>转出 <MoneyText value={period.transfer_out} /> 元</span>
        <span>本期余额校准 <MoneyText value={period.adjustment} /> 元</span>
      </Flex>
      <p><strong>累计待核销对账差异</strong>　{open_count} 笔{open_count > 0 && <>，逐笔绝对值合计 <MoneyText value={open_difference} strong /> 元</>}</p>
    </Flex>
  </section>;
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
    { title: "可用余额", key: "available", align: "right", render: (_v, row) => <>
      <MoneyText value={balances[row.id]?.available} strong />
      {balances[row.id]?.adjustment && !/^-?0+(?:\.0+)?$/.test(balances[row.id].adjustment!) &&
        <div className="muted">含累计校准 <MoneyText value={balances[row.id].adjustment} /></div>}
    </> },
  ];
  const mobile = useH5Viewport();
  const stats = (
      <StatRow className="finance-capital" illustrations={[["wallet", "blue"], ["coins", "teal"], ["shield", "orange"], ["box", "purple"], ["clock", "green"]]}
        items={[
          { label: "资金总额", amount: overview?.total_funds ?? unavailable },
          { label: "可用余额合计", amount: totalAvailable },
          { label: "押金占用", amount: totalDeposit },
          { label: "在途成本", amount: overview?.in_transit_cost ?? unavailable,
            hint: overview
              ? `库存占用 ${money(overview.inventory_occupied)} 元。在途成本扣除重复计入的押金 ${money(overview.deposit_overlap)} 元后，计入资金总额和占比。`
              : "库存占用为在途成本扣除重复计入的押金后的金额。" },
          { label: "分期资金占用", amount: overview?.installment_occupied ?? unavailable,
            hint: "未结束分期逐单计算尚未收回的投入。已回本按零计，在库订单、押金和内部划转不重复计入。" },
        ]}
      />
  );
  return <>
    {!mobile && <div className="finance-capital-panel">{stats}</div>}
    {!mobile && fundsReady && overview && !fundsError && <div className="desktop-visuals">
      <FundsComposition overview={overview} />
      <MetricBars title="各账户可用余额" items={(overview.items ?? []).map(item => ({ label: item.pool_name, value: item.available }))} />
    </div>}
    <ListPanelCard title="总览" showH5Title
      createAction={
        <PermissionButton permission="finance.transfer" type="primary" disabled={!fundsReady || fundsLoading || Boolean(fundsError)} onClick={openTransfer}>
          划转
        </PermissionButton>
      }
    >
      <Flex vertical gap="small">
        {mobile && stats}
        {overview && <>
          {mobile && <FundsComposition overview={overview} mobile />}
          <PeriodSummary overview={overview} mobile={mobile} />
        </>}
        <p className="muted">各账户收入、支出累计至今天，含内部划转。</p>
      </Flex>
      <DataTable<Pool> loadFailed={Boolean(fundsError)}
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
    </ListPanelCard>
  </>;
}
