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
import type { OptionItem } from "../../shared/api/types/common";
import type { Cashflow, Pool } from "../../shared/api/types/finance";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { FUND_FLOW_SOURCE_LABEL, STUDIO_INCOME_ITEMS } from "../../shared/lib/labels";
import { DataTable,
  BusinessActionModal,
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
import { StudioRegisterModal } from "./StudioRegisterModal";

/** 费用科目词典与收入科目已抽到 shared/lib/labels.ts（资金明细类别筛选共用同一事实源）。 */
const INCOME_ITEMS: OptionItem[] = [...STUDIO_INCOME_ITEMS];

export function StudioExpensePanel({ pools, ctrl, periodState }: { pools: Pool[]; ctrl?: Pick<FinancePageController, "active" | "load" | "fundsReady">; periodState: PeriodState }) {
  const { sortDesc, setSortDesc, flows, summary, expenseItems, loading, error, category, setCategory, filterKey, setPaging, page, pageSize, retry, retrying, loadRef } = useStudioLedger(periodState, ctrl?.active ?? true);
  const actions = useStudioActions({ pools, fundsReady: ctrl?.fundsReady, refreshLedger: () => loadRef.current(), refreshFunds: ctrl?.load });
  const { registerOpen, registerForm, write, openRegister, openEdit } = actions;
  const { deleteTarget, submitDelete, openDelete, closeDelete } = useStudioDeleteActions({ write, refreshAfterWrite: actions.refreshAfterWrite });

  // 三个金额与笔数都取服务端（Decimal 聚合 / 全量 COUNT），前端只负责显示。
  const income = summary?.income ?? "0.00";
  const expense = summary?.expense ?? "0.00";
  const netTotal = summary?.net ?? "0.00";
  const flowCount = summary?.count ?? 0;
  const summaryUnavailable = loading || Boolean(error) || !summary;
  const categoryOptions = Array.from(
    new Map([...expenseItems, ...INCOME_ITEMS].map((item) => [item.value, { value: item.value, label: item.label }])).values(),
  );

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
      return [...expenseItems, ...INCOME_ITEMS].find((item) => item.value === value)?.label ?? value;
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

  return (
    <>
      <ListPanelCard className="studio-expense-shell" title="工作室运营" showMobileTitle filterClassName="studio-expense-filters" filterLayout="flex"
        activeFilterCount={Number(Boolean(category))}
        createAction={
          <PermissionButton
            permission="deposit.post"
            type="primary"
            disabled={loading || Boolean(error) || (ctrl ? !ctrl.fundsReady : false)}
            onClick={() => {
              openRegister();
              registerForm.setFieldValue("category", expenseItems.find((item) => item.is_default && !item.disabled)?.value);
            }}
          >
            记一笔
          </PermissionButton>
        }
        notices={
          <>
            <ErrorBanner error={error} onRetry={retry} retrying={retrying} />
            {!registerOpen && !deleteTarget && <InlineError error={write.error} />}
          </>
        }
        primaryControl={
          <BusinessPeriodPicker label="工作室支出日期区间" state={periodState} showAll />
        }
        filters={
          <>
            <ToolbarSelect
              aria-label="工作室收支科目"
              allowClear
              value={category}
              placeholder="全部科目"
              options={categoryOptions}
              onChange={setCategory}
            />
            <TimeOrderControl descending={sortDesc} onChange={setSortDesc} />
          </>
        }
        stats={
          <StatRow
            items={[
              // 失败态一律显示「—」（amount: null），不把未知状态当成可信 0
              { label: "收入", amount: summaryUnavailable ? null : income },
              { label: "支出", amount: summaryUnavailable ? null : expense },
              { label: "净额", amount: summaryUnavailable ? null : netTotal },
              { label: "笔数", kind: "count", amount: summaryUnavailable ? null : flowCount },
            ]}
          />
        }
      >
        <DataTable<Cashflow>
          mobileSummary={["category", "amount", "direction", "occurred_on"]}
          columns={columns.filter((column) => column.key !== "actions" || can("deposit.post"))}
          rows={error ? [] : flows}
          page={page}
          pageSize={pageSize}
          total={flowCount}
          controlledPaging
          emptyText={error ? "工作室收支数据不可用，请点击重新加载" : "暂无工作室收支"}
          loading={loading}
          pagination={error ? false : undefined}
          onPageChange={(nextPage, nextPageSize) => setPaging({ filterKey, page: nextPageSize === pageSize ? nextPage : 1, pageSize: nextPageSize })}
        />

      </ListPanelCard>

      {/* 按字段数量采用标准分栏，保留工作室收支弹窗的专属样式。 */}
      <StudioRegisterModal pools={pools} expenseItems={expenseItems} actions={actions} fundsReady={ctrl?.fundsReady} />

      {deleteTarget && <BusinessActionModal
        size="compact"
        title="删除工作室收支"
        open
        okText="确认删除"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ disabled: write.pending }}
        confirmLoading={write.pending}
        closable={!write.pending}
        maskClosable={!write.pending}
        onOk={submitDelete}
        onCancel={closeDelete}
      >
        <InlineError error={write.error} />
        <p>确认删除 {deleteTarget.occurred_on} 的流水 {deleteTarget.flow_no}？</p>
        <p>{pools.find((pool) => pool.id === deleteTarget.pool_id)?.name ?? `账户 ${deleteTarget.pool_id}`} · {deleteTarget.direction === "OUT" ? "支出" : "收入"} <MoneyText value={deleteTarget.amount} /> 元。删除后将重新计算收支合计和账户余额。</p>
      </BusinessActionModal>}

    </>
  );
}
