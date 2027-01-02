import { usePanelPreload } from "@/shared/hooks/useIdlePreload";
import { CashflowProof } from "../shared/ProofGallery";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { useMemo, useState } from "react";
import { usePoolIndex } from "../shared/usePoolIndex";
import { h5FinancePagination } from "@h5/finance/shared/H5FinanceReport";
import { H5CashflowList, h5CashflowLayout } from "@h5/finance/cashflow/H5Cashflow";
import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "../../shared/state/session";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { H5StudioTotals } from "@h5/finance/studio/H5StudioTotals";
import { FinanceTotals } from "../shared/FinanceTotals";
import type { AmountCountItem } from "../shared/AmountCountSummary";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { ToolbarSelect } from "../../shared/ui/toolbar/ToolbarSelect";
/** 工作室收支：在指定资金账户上快速登记日常开销与零星收入（房租 / 日用 / 水电 …）。
 *
 * 设计约束（刻意不新增后端表）：
 * - **入账复用「新增独立流水」**：支出 = OUT / OPERATING_EXPENSE，
 *   收入 = IN / SELF_REVENUE，科目落在 `category`。只存在一套入账口径。
 * - **不走审核态**：提交即入账（后端独立流水直接 APPROVED，登记即计入损益，无需审核）。
 * - **统一汇总全部资金账户**：工作室运营页不再按资金账户拆分筛选；登记时仍需选择入账资金账户。
 */
import "../shared/CashflowCells.css";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { Space, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { Cashflow, Pool } from "../../shared/api/types/finance";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { studioCategories } from "../shared/studioCategories";
import { FUND_FLOW_SOURCE_LABEL, STUDIO_EXPENSE_ITEM_SET, STUDIO_INCOME_ITEM_SET } from "../../shared/lib/labels";
import { useOptionSetWithHistory } from "@/shared/lib/options/optionSets";
import { DataTable,
  ErrorBanner,
  InlineError,
  MoneyText,
  PermissionButton,
} from "../../shared/ui";
import type { FinancePageController } from "../controller/useFinancePageController";
import dayjs from "dayjs";
import { currentReportPeriod, previousReportPeriod } from "../../shared/lib/reportPeriod";
import type { PeriodState } from "../../shared/state/businessPeriod";
import { BusinessPeriodPicker } from "../../shared/ui/BusinessPeriodPicker";
/** 弹窗视觉稿落地：作用域严格限定 .studio-ledger-modal（单一弹窗），不污染全站 .ant-modal。 */
import "./StudioExpensePanel.css";
import { useStudioLedger } from "./useStudioLedger";
import { useStudioActions } from "./useStudioActions";
import { useStudioDeleteActions } from "./useStudioDeleteActions";
import { StudioComparisonPanel } from "./StudioComparisonPanel";
import { StudioDeleteModal } from "./StudioDeleteModal";
import { StudioRegisterModal } from "./StudioRegisterModal";

export function StudioExpensePanel({ pools, ctrl, periodState: sharedPeriod }: { pools: Pool[]; ctrl?: Pick<FinancePageController["studio"], "active" | "load" | "fundsReady">; periodState: PeriodState }) {
  const mobile = useH5Viewport();
  const [desktopPeriod, setDesktopPeriod] = useState<PeriodState["period"]>(null);
  const periodState: PeriodState = mobile ? sharedPeriod : {
    ...sharedPeriod,
    period: desktopPeriod,
    setPeriod: setDesktopPeriod,
    useCurrentPeriod: () => setDesktopPeriod(currentReportPeriod(dayjs(), sharedPeriod.startDay)),
    usePreviousPeriod: () => setDesktopPeriod(previousReportPeriod(dayjs(), sharedPeriod.startDay)),
    useAllPeriods: () => setDesktopPeriod(null),
  };
  const { poolNames } = usePoolIndex(pools);
  const { arrange, isVisible, view: listView } = useListViewColumns("STUDIO_CASHFLOW", !mobile);
  const { sortDesc, setSortDesc, flows, summary, expenseItems, incomeItems, loading, error, direction, setDirection, category, setCategory, onPageChange, page, pageSize, retry, retrying, reloadCurrent } = useStudioLedger(periodState, ctrl?.active ?? true, listView?.page_size ?? 10, mobile);
  // 与账簿同时读取历史及当前科目，共用一次词典请求和失败重试。
  const loadCategories = periodState.ready && (ctrl?.active ?? true);
  const expenseHistory = useOptionSetWithHistory(STUDIO_EXPENSE_ITEM_SET, loadCategories);
  const incomeHistory = useOptionSetWithHistory(STUDIO_INCOME_ITEM_SET, loadCategories);
  const [comparisonRevision, setComparisonRevision] = useState(0);
  const actions = useStudioActions({ pools, fundsReady: ctrl?.fundsReady, refreshLedger: () => { setComparisonRevision(value => value + 1); return reloadCurrent(); }, refreshFunds: ctrl?.load });
  const { registerOpen, registerForm, write, openRegister, openEdit } = actions;
  const deleteActions = useStudioDeleteActions({ write, refreshAfterWrite: actions.refreshAfterWrite });
  const { deleteTarget, openDelete } = deleteActions;

  // 三个金额与笔数都取服务端（Decimal 聚合 / 全量 COUNT），前端只负责显示。
  const income = summary?.income ?? "0.00";
  const expense = summary?.expense ?? "0.00";
  const flowCount = summary?.count ?? 0;
  const summaryFailed = Boolean(error || periodState.error);
  usePanelPreload(loadCategories && !!summary && !loading && !retrying && !summaryFailed);
  const refreshing = !!summary && !summaryFailed && !retrying && loading;
  const summaryStatus = retrying || (loading && !refreshing) ? "loading" : summaryFailed ? "unavailable" : summary ? "ready" : "loading";
  const summaryItems: AmountCountItem[] = [
    { label: "收入", direction: "income", amount: income, count: summary?.count_in },
    { label: "支出", direction: "expense", amount: expense, count: summary?.count_out },
  ];
  const expenses = expenseHistory ?? expenseItems;
  const incomes = incomeHistory ?? incomeItems;
  const categories = useMemo(() => studioCategories(expenses, incomes, false), [expenses, incomes]);

  const categoryOptions = direction
    ? categories.options.flatMap(({ value }) => {
      const label = categories.label(value, direction);
      return label ? [{ value, label }] : [];
    })
    : categories.options;
  const { can } = useSession();
  const columns: ColumnsType<Cashflow> = [
    { title: "流水号", dataIndex: "flow_no", width: mobile ? undefined : 128,
      render: (value: string) => mobile || !value ? value || "—" : <span className="cashflow-identifier">
        <span>{value}</span><CopyableValue inline buttonOnly label="流水号" value={value} />
      </span> },
    { title: "日期", dataIndex: "occurred_on", width: mobile ? undefined : 112 },
    {
      title: "资金账户",
      key: "pool_name",
      render: (_v, row) => ((ctrl?.fundsReady ?? true) ? poolNames.get(row.pool_id) : undefined) ?? `账户 ${row.pool_id}`,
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
      dataIndex: "amount", width: mobile ? undefined : 132,
      align: "right",
      render: (v: string, row) => <MoneyText value={v} tone={mobile || !isVisible("direction") ? "plain" : row.direction === "IN" ? "income" : "expense"} />,
    },
    { title: "支付凭证", dataIndex: "proof_files", width: mobile ? undefined : 128, render: (_, row) => !mobile && row.has_proof === false ? "—" :
      <CashflowProof number={row.flow_no} studio files={row.proof_files} /> },
    { title: "来源", dataIndex: "source", render: (v: string | null | undefined, row) => row.entry_source === "PAYROLL" ? `工资发放${row.payroll_month ? ` · ${row.payroll_month} · ${row.payroll_user_name}` : ""}` : v ? (FUND_FLOW_SOURCE_LABEL[v] ?? v) : "—" },
    { title: "建立时间", dataIndex: "occurred_at", width: mobile ? undefined : 158, render: (v: string | null | undefined) => formatDateTimeMinute(v) },
    { title: "操作人", key: "operator_user_ids", dataIndex: "operator", render: (name: string | null | undefined) => name || "-" },
    { title: "备注", dataIndex: "note", width: mobile ? undefined : 200, render: (v: string | null) => mobile || !v ? v || "—" :
        <Typography.Text className="cashflow-note" ellipsis={{ tooltip: v }}>{v}</Typography.Text> },
    {
      title: "操作",
      key: "actions",
      width: can("studio.update") && can("studio.delete") ? 144 : 86,
      render: (_v, row) => (
        (row.category === "投资款" && !can("studio.invest")) || (row.category === "利润提取" && !can("studio.withdraw")) ||
        row.source_type !== "MANUAL" || row.entry_source === "PAYROLL" || row.is_reversed ? null : (
          <Space size={mobile ? 2 : "small"}>
            <PermissionButton permission="studio.update" size="small" disabled={ctrl ? !ctrl.fundsReady : false} onClick={() => openEdit(row)}>
              编辑
            </PermissionButton>
            <PermissionButton permission="studio.delete" size="small" danger onClick={() => openDelete(row)}>删除</PermissionButton>
          </Space>
        )
      ),
    },
  ];

  const visibleColumns = arrange(columns.filter(column => column.key !== "actions" || can("studio.update") || can("studio.delete")));
  const register = (
    <ListActionButton
      permission="studio.create"
      disabled={loading || Boolean(error) || (ctrl ? !ctrl.fundsReady : false)}
      onClick={() => {
        openRegister();
        registerForm.setFieldValue("category", expenseItems.find((item) => item.is_default && !item.disabled)?.value);
      }}
    >
      记一笔
    </ListActionButton>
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
      emptyText={error ? "工作室收支数据不可用，请点击重新加载" : direction || category || periodState.period ? <FilteredListEmpty compact={mobile}
        subject="工作室收支" clearLabel="清空工作室筛选条件" onClear={() => { setCategory(undefined); if (!mobile) setDirection(undefined); periodState.useAllPeriods(); }} /> : "暂无工作室收支"}
      loading={refreshing || summaryStatus === "loading"}
      retainResult={refreshing}
      pagination={error ? false : mobile ? h5FinancePagination(page, pageSize, flowCount) : undefined}
      onPageChange={onPageChange}
    />
  );

  return (
    <div className="ui-stack">
      <ListPanelCard desktopLayout="summary" className="studio-expense-shell" title="工作室运营" hideTitle
        filterClassName="studio-expense-filters" filterLayout="period"
        periodControl={<BusinessPeriodPicker part={mobile ? undefined : "presets"} label="工作室支出日期区间" state={periodState} />}
        activeFilterCount={Number(Boolean(category)) + Number(mobile && Boolean(periodState.period))}
        primaryControl={mobile && register}
        notices={
          <>
            <ErrorBanner error={error} onRetry={retry} retrying={retrying} />
            {!registerOpen && !deleteTarget && <InlineError error={write.error} />}
          </>
        }
        shortcuts={!mobile && <TimeOrderControl descending={sortDesc} onChange={setSortDesc} />}
        sortAction={!mobile && register}
        filters={<>
          {!mobile && <ToolbarSelect aria-label="工作室收支方向" allowClear placeholder="全部收支"
            value={direction} options={[{ value: "IN", label: "收入" }, { value: "OUT", label: "支出" }]}
            onChange={value => {
              if (value && category && !categories.label(category, value)) setCategory(undefined);
              setDirection(value);
            }} />}
          <ToolbarSelect
            aria-label="工作室收支科目"
            allowClear
            value={category}
            placeholder="全部科目"
            options={categoryOptions}
            onChange={setCategory}
          />
        </>}
        stats={mobile
          ? <H5StudioTotals status={summaryStatus} items={summaryItems} net={summary?.net ?? "0.00"} />
          : <FinanceTotals scope="studio" status={summaryStatus} items={summaryItems} net={summary?.net ?? "0.00"} count={flowCount} />}
      >
        {mobile ? <H5CashflowList studio title="收支明细" count={summaryStatus === "ready" ? flowCount : null}
          descending={sortDesc} onChange={setSortDesc}>
          {table}
        </H5CashflowList> : table}
      </ListPanelCard>

      <StudioComparisonPanel waitingForLedger={refreshing || summaryStatus === "loading"} active={loadCategories} revision={comparisonRevision} startDay={periodState.startDay}
        label={categories.label} poolNames={poolNames} />

      {/* 按字段数量采用标准分栏，保留工作室收支弹窗的专属样式。 */}
      {registerOpen && <StudioRegisterModal pools={pools} expenseItems={expenses} incomeItems={incomes} actions={actions} fundsReady={ctrl?.fundsReady} />}

      {deleteTarget && <StudioDeleteModal pools={pools} actions={deleteActions} write={write} label={categories.label} />}

    </div>
  );
}
