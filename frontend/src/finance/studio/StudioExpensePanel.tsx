import { h5FinancePagination, h5FinanceTotalsClass } from "@h5/finance/H5FinanceReport";
import { H5CashflowList, h5CashflowLayout } from "@h5/finance/H5Cashflow";
import { PlusOutlined } from "@ant-design/icons";
import { FilteredListEmpty } from "../../shared/ui/FilteredListEmpty";
import { useListViewColumns } from "@/shared/lib/listColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "../../shared/state/session";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { ToolbarSelect } from "../../shared/ui/ToolbarSelect";
/** 工作室收支：在指定资金账户上快速登记日常开销与零星收入（房租 / 日用 / 水电 …）。
 *
 * 设计约束（刻意不新增后端表）：
 * - **入账复用「新增独立流水」**：支出 = OUT / OPERATING_EXPENSE，
 *   收入 = IN / SELF_REVENUE，科目落在 `category`。只存在一套入账口径。
 * - **不走审核态**：提交即入账（后端独立流水直接 APPROVED，登记即计入损益，无需审核）。
 * - **统一汇总全部资金账户**：工作室运营页不再按资金账户拆分筛选；登记时仍需选择入账资金账户。
 */
import { Space } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { Cashflow, Pool } from "../../shared/api/types/finance";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { studioCategories } from "../shared/studioCategories";
import { FUND_FLOW_SOURCE_LABEL, STUDIO_EXPENSE_ITEM_SET, STUDIO_INCOME_ITEM_SET } from "../../shared/lib/labels";
import { useOptionSetWithHistory } from "../../shared/lib/optionSets";
import { DataTable,
  ErrorBanner,
  InlineError,
  MoneyText,
  PermissionButton,
  StatRow,
} from "../../shared/ui";
import type { FinancePageController } from "../controller/useFinancePageController";
import type { PeriodState } from "../../shared/state/businessPeriod";
import { BusinessPeriodPicker } from "../../shared/ui/BusinessPeriodPicker";
/** 弹窗视觉稿落地：作用域严格限定 .studio-ledger-modal（单一弹窗），不污染全站 .ant-modal。 */
import "./StudioExpensePanel.css";
import { useStudioLedger } from "./useStudioLedger";
import { useStudioActions } from "./useStudioActions";
import { useStudioDeleteActions } from "./useStudioDeleteActions";
import { StudioDeleteModal } from "./StudioDeleteModal";
import { StudioRegisterModal } from "./StudioRegisterModal";

export function StudioExpensePanel({ pools, ctrl, periodState }: { pools: Pool[]; ctrl?: Pick<FinancePageController, "active" | "load" | "fundsReady">; periodState: PeriodState }) {
  const mobile = useH5Viewport();
  const { arrange, view: listView } = useListViewColumns("STUDIO_CASHFLOW", !mobile);
  const { sortDesc, setSortDesc, flows, summary, expenseItems, incomeItems, loading, error, category, setCategory, onPageChange, page, pageSize, retry, retrying, reloadCurrent } = useStudioLedger(periodState, ctrl?.active ?? true, listView?.page_size ?? 10);
  // 与账簿同时读取历史及当前科目，共用一次词典请求和失败重试。
  const loadCategories = periodState.ready && (ctrl?.active ?? true);
  const expenseHistory = useOptionSetWithHistory(STUDIO_EXPENSE_ITEM_SET, loadCategories);
  const incomeHistory = useOptionSetWithHistory(STUDIO_INCOME_ITEM_SET, loadCategories);
  const actions = useStudioActions({ pools, fundsReady: ctrl?.fundsReady, refreshLedger: reloadCurrent, refreshFunds: ctrl?.load });
  const { registerOpen, registerForm, write, openRegister, openEdit } = actions;
  const deleteActions = useStudioDeleteActions({ write, refreshAfterWrite: actions.refreshAfterWrite });
  const { deleteTarget, openDelete } = deleteActions;

  // 三个金额与笔数都取服务端（Decimal 聚合 / 全量 COUNT），前端只负责显示。
  const income = summary?.income ?? "0.00";
  const expense = summary?.expense ?? "0.00";
  const netTotal = summary?.net ?? "0.00";
  const flowCount = summary?.count ?? 0;
  const summaryUnavailable = loading || Boolean(error) || !summary;
  const categories = studioCategories(expenseHistory ?? expenseItems, incomeHistory ?? incomeItems);

  const { can } = useSession();
  const columns: ColumnsType<Cashflow> = [
    { title: "流水号", dataIndex: "flow_no" },
    { title: "日期", dataIndex: "occurred_on" },
    {
      title: "资金账户",
      key: "pool_name",
      render: (_v, row) => ((ctrl?.fundsReady ?? true) ? pools.find((pool) => pool.id === row.pool_id)?.name : undefined) ?? `账户 ${row.pool_id}`,
    },
    {
      title: "收支",
      dataIndex: "direction",
      width: 70,
      render: (v: string) => (v === "IN" ? "收入" : "支出"),
    },
    { title: "科目", dataIndex: "category", render: (value: string, row) => {
      if (row.source === "REVERSAL" && value === "REVERSAL") return "冲销";
      return categories.label(value, row.direction) ?? value;
    } },
    {
      title: "金额",
      dataIndex: "amount",
      align: "right",
      render: (v: string) => <MoneyText value={v} />,
    },
    { title: "来源", dataIndex: "source", render: (v: string | null | undefined, row) => row.entry_source === "PAYROLL" ? `工资发放${row.payroll_month ? ` · ${row.payroll_month} · ${row.payroll_user_name}` : ""}` : v ? (FUND_FLOW_SOURCE_LABEL[v] ?? v) : "—" },
    { title: "建立时间", dataIndex: "occurred_at", render: (v: string | null | undefined) => formatDateTimeMinute(v) },
    { title: "操作人", key: "operator_user_ids", dataIndex: "operator", render: (name: string | null | undefined) => name || "-" },
    { title: "备注", dataIndex: "note", render: (v: string | null) => v || "—" },
    {
      title: "操作",
      key: "actions",
      width: 150,
      render: (_v, row) => (
        row.source_type !== "MANUAL" || row.entry_source === "PAYROLL" || row.is_reversed ? null : (
          <Space size={2}>
            <PermissionButton permission="deposit.post" size="small" disabled={ctrl ? !ctrl.fundsReady : false} onClick={() => openEdit(row)}>
              编辑
            </PermissionButton>
            <PermissionButton permission="deposit.post" size="small" danger onClick={() => openDelete(row)}>删除</PermissionButton>
          </Space>
        )
      ),
    },
  ];

  const visibleColumns = arrange(columns.filter(column => column.key !== "actions" || can("deposit.post")));
  const register = (
    <PermissionButton
      permission="deposit.post"
      type="primary"
      icon={mobile ? <PlusOutlined aria-hidden /> : undefined}
      disabled={loading || Boolean(error) || (ctrl ? !ctrl.fundsReady : false)}
      onClick={() => {
        openRegister();
        registerForm.setFieldValue("category", expenseItems.find((item) => item.is_default && !item.disabled)?.value);
      }}
    >
      记一笔
    </PermissionButton>
  );
  const table = (
    <DataTable<Cashflow>
      {...(mobile ? h5CashflowLayout(visibleColumns) : { columns: visibleColumns })}
      rows={error ? [] : flows}
      page={page}
      pageSize={pageSize}
      total={flowCount}
      controlledPaging
      loadFailed={Boolean(error)}
      emptyText={error ? "工作室收支数据不可用，请点击重新加载" : category || periodState.period ? <FilteredListEmpty compact={mobile}
        subject="工作室收支" clearLabel="清空工作室筛选条件" onClear={() => { setCategory(undefined); periodState.useAllPeriods(); }} /> : "暂无工作室收支"}
      loading={loading}
      pagination={error ? false : mobile ? h5FinancePagination(page, pageSize, flowCount) : undefined}
      onPageChange={onPageChange}
    />
  );

  return (
    <>
      <ListPanelCard desktopLayout="summary" className="studio-expense-shell" title="工作室运营"
        filterClassName="studio-expense-filters" filterLayout="flex"
        activeFilterCount={Number(Boolean(category)) + Number(mobile && Boolean(periodState.period))}
        createAction={!mobile && register}
        primaryControl={mobile && register}
        notices={
          <>
            <ErrorBanner error={error} onRetry={retry} retrying={retrying} />
            {!registerOpen && !deleteTarget && <InlineError error={write.error} />}
          </>
        }
        sortAction={!mobile && <TimeOrderControl descending={sortDesc} onChange={setSortDesc} />}
        filters={
          <>
            <BusinessPeriodPicker label="工作室支出日期区间" state={periodState} />
            <ToolbarSelect
              aria-label="工作室收支科目"
              allowClear
              value={category}
              placeholder="全部科目"
              options={categories.options}
              onChange={setCategory}
            />
          </>
        }
        stats={
          <StatRow className={mobile ? h5FinanceTotalsClass(income, expense) : undefined}
            illustrations={[["wallet", "blue"], ["coins", "orange"], ["chart", "purple"], ["list", "teal"]]}
            items={[
              { label: "收入", amount: summaryUnavailable ? null : income, yuan: mobile, tone: mobile ? "income" : "plain" },
              { label: "支出", amount: summaryUnavailable ? null : expense, yuan: mobile, tone: mobile ? "expense" : "plain" },
              { label: "净额", amount: summaryUnavailable ? null : netTotal, yuan: mobile, tone: mobile ? "auto" : "plain" },
              ...(mobile ? [] : [{ label: "笔数", kind: "count" as const, amount: summaryUnavailable ? null : flowCount }]),
            ]}
          />
        }
      >
        {mobile ? <H5CashflowList title="收支明细" count={summaryUnavailable ? null : flowCount}
          descending={sortDesc} onChange={setSortDesc}>
          {table}
        </H5CashflowList> : table}
      </ListPanelCard>

      {/* 按字段数量采用标准分栏，保留工作室收支弹窗的专属样式。 */}
      <StudioRegisterModal pools={pools} expenseItems={expenseHistory ?? expenseItems} incomeItems={incomeHistory ?? incomeItems} actions={actions} fundsReady={ctrl?.fundsReady} />

      <StudioDeleteModal pools={pools} actions={deleteActions} write={write} />

    </>
  );
}
