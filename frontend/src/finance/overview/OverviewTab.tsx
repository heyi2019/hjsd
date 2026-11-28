/** 资金账户总览 Tab：各资金池余额与收支汇总。 */
import { Card } from "antd";
import { useEffect, useState } from "react";
import { reportsApi } from "../../shared/api/reports.api";
import { sumMoney } from "../../shared/lib/money";
import type { ColumnsType } from "antd/es/table";
import { DataTable, MoneyText, PermissionButton, StatRow, StatusTag } from "../../shared/ui";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { today } from "../../shared/lib/format";
import type { FinancePageController } from "../useFinancePageController";
import type { Pool } from "../../shared/api/types/finance";

export function OverviewTab({ ctrl }: { ctrl: FinancePageController }) {
  const [transitCost, setTransitCost] = useState<string | null>(null);
  const [transitError, setTransitError] = useState(false);
  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => reportsApi.dataCenter()).then((summary) => {
      if (active) setTransitCost(summary.in_transit_cost);
    }).catch(() => { if (active) setTransitError(true); });
    return () => { active = false; };
  }, []);
  const { pools, balances, totalAvailable, totalDeposit, transferForm, setTransferOpen, fundsLoading, fundsReady, fundsError } = ctrl;
  const totalFunds = fundsError || transitError ? "不可用" : fundsReady && transitCost !== null
    ? sumMoney([totalAvailable, totalDeposit, transitCost]) : "—";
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
    { title: "状态", dataIndex: "status", width: 100, render: (v: string) => <StatusTag status={v} optionSet="POOL_STATUS" /> },
    { title: "收入", key: "income", align: "right", render: (_v, row) => <MoneyText value={balances[row.id]?.income} /> },
    { title: "支出", key: "expense", align: "right", render: (_v, row) => <MoneyText value={balances[row.id]?.expense} /> },
    { title: "押金", key: "deposit_held", align: "right", render: (_v, row) => <MoneyText value={balances[row.id]?.deposit_held} /> },
    { title: "可用余额", key: "available", align: "right", render: (_v, row) => <MoneyText value={balances[row.id]?.available} strong /> },
  ];
  return (
    <Card
      className="glass"
      title="资金账户卡片"
      extra={
        <PermissionButton permission="finance.transfer" type="primary" disabled={!fundsReady || fundsLoading || Boolean(fundsError)} onClick={() => { transferForm.setFieldsValue({ occurred_on: today() }); setTransferOpen(true); }}>
          资金账户划转
        </PermissionButton>
      }
    >
      <StatRow
        items={[
          { label: "资金总额", amount: totalFunds },
          { label: "可用余额合计", amount: totalAvailable },
          { label: "押金占用", amount: totalDeposit },
          { label: "在途成本", amount: transitError ? "不可用" : transitCost },
        ]}
      />
      <DataTable<Pool>
        columns={arrangeFundPoolColumns(poolColumns)}
        rows={pools}
        page={1}
        pageSize={10}
        total={pools.length}
        emptyText={fundsError ? "资金数据不可用，请点击重新加载" : "尚未配置资金账户"}
        loading={fundsLoading}
        onPageChange={() => undefined}
      />
    </Card>
  );
}
