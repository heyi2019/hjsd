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
import { DatePicker, Input, Segmented, Space } from "antd";
import type { ColumnsType } from "antd/es/table";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { CustomFieldSections } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigScope } from "../../shared/forms/configurable-field/context";
import type { OptionItem } from "../../shared/api/types/common";
import type { Cashflow, Pool } from "../../shared/api/types/finance";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { requiredMoneyRules } from "../../shared/lib/validators";
import { FUND_FLOW_SOURCE_LABEL, STUDIO_INCOME_ITEMS } from "../../shared/lib/labels";
import { DataTable,
  BusinessActionModal,
  BusinessRegistrationForm,
  ErrorBanner,
  InlineError,
  MoneyInput,
  MoneyText,
  PermissionButton,
  Select,
  StatRow,
} from "../../shared/ui";
import { useOpenVersion } from "../../shared/hooks/useOpenVersion";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { ResponsibleEmployeeSelect } from "../../shared/forms/ResponsibleEmployeeSelect";
import type { FinancePageController } from "../controller/useFinancePageController";
import type { PeriodState } from "../../shared/state/businessPeriod";
import { BusinessPeriodPicker } from "../../shared/ui/BusinessPeriodPicker";
import { EmployeeDirectoryError } from "../EmployeeDirectoryError";
/** 弹窗视觉稿落地：作用域严格限定 .studio-ledger-modal（单一弹窗），不污染全站 .ant-modal。 */
import "./StudioExpensePanel.css";
import { useStudioLedger } from "./useStudioLedger";
import { useStudioActions } from "./useStudioActions";

/** 费用科目词典与收入科目已抽到 shared/lib/labels.ts（资金明细类别筛选共用同一事实源）。 */
const INCOME_ITEMS: OptionItem[] = [...STUDIO_INCOME_ITEMS];

/** 登记弹窗标题节点：图标砖 + 主副标题。
 * BusinessActionModal 只对字符串标题包拖拽 handle，传节点则由本节点自行承担（见 .studio-ledger-head 的 grab 光标）。 */
const REGISTER_TITLE = (
  <div className="studio-ledger-head">
    <span className="studio-ledger-head__icon" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 7h18M3 12h18M3 17h12" />
        <path d="M16 15l2 2 4-4" />
      </svg>
    </span>
    <span className="studio-ledger-head__text">
      <span className="studio-ledger-head__title">工作室收支登记</span>
      <span className="studio-ledger-head__sub">登记一笔收入或支出流水</span>
    </span>
  </div>
);

/** 收支两项固定：支出 / 收入属于资金流水的语义约束，不交给表单字段配置改写。 */
const DIRECTION_OPTIONS = [
  { value: "OUT", label: "支出" },
  { value: "IN", label: "收入" },
];

export function StudioExpensePanel({ pools, ctrl, periodState }: { pools: Pool[]; ctrl?: Pick<FinancePageController, "active" | "load" | "fundsReady">; periodState: PeriodState }) {
  const { sortDesc, setSortDesc, flows, summary, expenseItems, loading, error, category, setCategory, filterKey, setPaging, page, pageSize, retry, retrying, loadRef } = useStudioLedger(periodState, ctrl?.active ?? true);
  const { activeEmployees, error: employeeError, settled: employeesSettled, loading: employeesLoading, reloadFresh: reloadEmployees } = useEmployeeOptions();
  const employeesReady = employeesSettled && !employeesLoading && !employeeError;
  const { registerOpen, editTarget, reverseTarget, registerDirection, setRegisterDirection,
    registerForm, reverseForm, write, submitRegister, submitReverse, openRegister, openEdit, closeRegister, openReverse, closeReverse } = useStudioActions(pools, ctrl, loadRef);
  const registerVersion = useOpenVersion(registerOpen);
  const reverseVersion = useOpenVersion(Boolean(reverseTarget));

  // 三个金额与笔数都取服务端（Decimal 聚合 / 全量 COUNT），前端只负责显示。
  const income = summary?.income ?? "0.00";
  const expense = summary?.expense ?? "0.00";
  const netTotal = summary?.net ?? "0.00";
  const flowCount = summary?.count ?? 0;
  const summaryUnavailable = loading || Boolean(error) || !summary;
  const categoryOptions = Array.from(
    new Map([...expenseItems, ...INCOME_ITEMS].map((item) => [item.value, item])).values(),
  );

  const columns: ColumnsType<Cashflow> = [
    { title: "流水号", dataIndex: "flow_no" },
    { title: "日期", dataIndex: "occurred_on" },
    {
      title: "资金账户",
      render: (_v, row) => ((ctrl?.fundsReady ?? true) ? pools.find((pool) => pool.id === row.pool_id)?.name : undefined) ?? row.pool_id,
    },
    {
      title: "收支",
      dataIndex: "direction",
      width: 70,
      render: (v: string) => (v === "IN" ? "收入" : "支出"),
    },
    { title: "科目", dataIndex: "category", render: (value: string) => [...expenseItems, ...INCOME_ITEMS].find((item) => item.value === value)?.label ?? value },
    {
      title: "金额",
      dataIndex: "amount",
      align: "right",
      render: (v: string) => <MoneyText value={v} />,
    },
    { title: "来源", dataIndex: "source", render: (v: string | null | undefined) => v ? (FUND_FLOW_SOURCE_LABEL[v] ?? v) : "—" },
    { title: "建立时间", dataIndex: "occurred_at", render: (v: string | null | undefined) => formatDateTimeMinute(v) },
    { title: "操作人", key: "operator_user_ids", dataIndex: "operator", render: (name: string | null | undefined) => name || "-" },
    { title: "备注", dataIndex: "note", render: (v: string | null) => v || "—" },
    {
      title: "操作",
      width: 150,
      render: (_v, row) => (
        // 冲销流水及已冲销的原流水均不可编辑或再次冲销。
        row.source_type !== "MANUAL" || row.is_reversed ? null : (
          <Space size={2}>
            <PermissionButton permission="deposit.post" size="small" disabled={ctrl ? !ctrl.fundsReady : false} onClick={() => openEdit(row)}>
              编辑
            </PermissionButton>
            <PermissionButton permission="deposit.post" size="small" danger onClick={() => openReverse(row)}>冲销</PermissionButton>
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
            onClick={openRegister}
          >
            记一笔
          </PermissionButton>
        }
        notices={
          <>
            <ErrorBanner error={error} onRetry={retry} retrying={retrying} />
            {!registerOpen && !reverseTarget && <InlineError error={write.error} />}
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
          columns={columns}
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

      {/* 6 个字段的操作弹窗：compact 560 宽比 full 1200 更贴合体量；
          studio-ledger-modal 是视觉稿的唯一作用域锚点（样式见 StudioExpensePanel.css）。 */}
      <BusinessActionModal
        size="compact"
        wrapClassName="studio-ledger-modal"
        title={editTarget ? "编辑工作室收支" : REGISTER_TITLE}
        open={registerOpen}
        closable={!write.pending}
        maskClosable={!write.pending}
        onCancel={() => { if (!write.isPending()) closeRegister(); }}
        footer={null}
      >
        <InlineError error={write.error} />
        <EmployeeDirectoryError error={employeeError} reload={reloadEmployees} />
        <BusinessRegistrationForm
          className="studio-ledger-form"
          layout="horizontal"
          labelAlign="right"
          labelCol={{ flex: "76px" }}
          wrapperCol={{ flex: "auto" }}
          scope="STUDIOEXP"
          form={registerForm}
          disabled={write.pending}
          onFinish={(values) => { if (employeesReady) void submitRegister(values); }}
        >
          <FieldConfigScope scope="STUDIOEXP" active={registerOpen}>
          <CfgItem name="pool_id" label="资金账户" rules={[{ required: true, message: "请选择资金账户" }]}>
            <Select
              options={pools.map((pool) => ({ value: pool.id, label: pool.name, disabled: pool.status !== "ACTIVE" }))}
              placeholder="选择资金账户"
            />
          </CfgItem>
          <CfgItem name="occurred_on" label="日期" rules={[{ required: true, message: "请输入日期" }]}>
            <DatePicker format="YYYY-MM-DD" />
          </CfgItem>
          <CfgItem name="direction" label="收支" rules={[{ required: true, message: "请选择收支" }]}>
            {/* 两项互斥且高频：分段控件一步可选，比「点开下拉再选」少一次点击 */}
            <Segmented
              block
              disabled={write.pending}
              options={DIRECTION_OPTIONS}
              onChange={(value) => {
                setRegisterDirection(String(value));
                registerForm.setFieldValue("category", undefined);
              }}
            />
          </CfgItem>
          <CfgItem name="category" label="科目" rules={[{ required: true, message: "请选择科目" }]}>
            <Select
              options={registerDirection === "OUT" ? expenseItems : INCOME_ITEMS}
              placeholder="请选择科目"
            />
          </CfgItem>
          <CfgItem name="amount" label="金额" rules={requiredMoneyRules("金额")}>
            <MoneyInput placeholder="0.00" />
          </CfgItem>
          <CfgItem name="note" label="备注">
            <Input.TextArea rows={2} />
          </CfgItem>
          <ResponsibleEmployeeSelect key={registerVersion} name="operator_user_ids" label="操作人" employees={activeEmployees} />
          <CustomFieldSections testIdSuffix="studio-expense" />
          <PermissionButton permission="deposit.post" type="primary" htmlType="submit" loading={write.pending} disabled={!employeesReady || Boolean(ctrl && !ctrl.fundsReady)}>
            {editTarget ? "保存修改" : "登记入账"}
          </PermissionButton>
          </FieldConfigScope>
        </BusinessRegistrationForm>
      </BusinessActionModal>

      <BusinessActionModal
        size="compact"
        title="冲销工作室收支"
        open={Boolean(reverseTarget)}
        closable={!write.pending}
        maskClosable={!write.pending}
        onCancel={closeReverse}
        footer={null}
      >
        <InlineError error={write.error} />
        <EmployeeDirectoryError error={employeeError} reload={reloadEmployees} />
        <BusinessRegistrationForm scope="STUDIOREV" form={reverseForm} disabled={write.pending} onFinish={(values) => { if (employeesReady) void submitReverse(values); }}>
          <FieldConfigScope scope="STUDIOREV" active={Boolean(reverseTarget)}>
            <CfgItem name="reversed_on" label="冲销日期" alwaysActive rules={[{ required: true, message: "请选择冲销日期" }]}><DatePicker format="YYYY-MM-DD" /></CfgItem>
            <CfgItem name="reason" label="冲销原因" alwaysActive rules={[{ required: true, whitespace: true, message: "请填写冲销原因" }]}><Input.TextArea rows={2} /></CfgItem>
            <ResponsibleEmployeeSelect key={reverseVersion} name="operator_user_ids" label="操作人" employees={activeEmployees} />
            <CustomFieldSections testIdSuffix="studio-reverse" />
            <PermissionButton permission="deposit.post" type="primary" htmlType="submit" loading={write.pending} disabled={!employeesReady}>确认冲销</PermissionButton>
          </FieldConfigScope>
        </BusinessRegistrationForm>
      </BusinessActionModal>

    </>
  );
}
