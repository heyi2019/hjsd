import { HelpHint } from "@/shared/ui/HelpHint";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ArrowUpOutlined, FundOutlined, PartitionOutlined } from "@ant-design/icons";
import { Alert, Button, Form } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { OrderDetailDialog } from "../shared/order_detail/OrderDetailDialog";
import { InventoryAccountSummary } from "../shared/inventory/InventoryAccountSummary";
import "./OrderAllocationModal.css";
import "@h5/business/orders/H5AllocationModal.css";
import { CustomFieldSections } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigBoundary, useOrderFormConfig, useOrderFormSectionLabels } from "../../shared/forms/configurable-field/context";
import {
  BusinessRegistrationModal,
  BusinessRegistrationSection,
  CompactActions,
  PermissionButton,
  ErrorBanner,
  MoneyText,
} from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import { useKeyedAsyncAction } from "../../shared/hooks/useKeyedAsyncAction";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { profitAllocationApi } from "../../shared/api/profitAllocation.api";
import { profitRuleLabel } from "@/shared/lib/labels";
import { useSession } from "@/shared/state/session";
import { countCustomFields, formExtraOrUndefined } from "../../shared/lib/formExtra";
import type { Order } from "../../shared/api/types/orders";
import type { RemainderRecipient } from "../../shared/api/types/profitAllocation";
import type { useProfitAllocation } from "./useProfitAllocation";
import { AllocationOverview } from "./AllocationOverview";
import { AllocationFields } from "./AllocationFields";
import {
  type AllocationFormRow,
} from "./allocationHelpers";

type AllocationController = ReturnType<typeof useProfitAllocation> & {
  load: () => Promise<void>;
  loadLedgerDetail: (order: Pick<Order, "id" | "account_id">, force?: boolean) => Promise<void>;
};

type AllocationFormValues = {
  allocations: AllocationFormRow[];
  form_extra?: Record<string, unknown>;
};

export function AllocationModal({ controller, onNavigate, onExit }: { onExit?: () => void; controller: AllocationController; onNavigate?: (key: string) => void }) {
  const {
    actionOrder,
    allocationCandidates,
    allocationForm,
    allocationIsLoss,
    allocationOpen,
    allocationSaved,
    allocationProfit,
    allocationOrderProfit,
    allocationRevision,
    companyRateEditable,
    companyRateConfigured,
    ruleConfigured,
    needsAdjustment,
    allocationBlockReason,
    savedRemainderRecipient,
    employeeOptions,
    allocationOverrideFlags,
    load,
    loadLedgerDetail,
    closeAllocations,
    getAllocationSession,
  } = controller;
  const { can } = useSession();
  const readOnly = !can("order.allocation.manage") || !can("order.allocation.read");
  const finishAllocation = () => {
    closeAllocations();
    onExit?.();
  };
  const watchedRows = Form.useWatch<AllocationFormRow[]>("allocations", { form: allocationForm, preserve: true }) ?? [];
  const write = useKeyedAsyncAction("profit-allocation", String(actionOrder?.id ?? "closed"));
  const [writeError, setWriteError] = useState<NormalizedError | null>(null);
  const clearError = useCallback(() => setWriteError(null), []);
  const [showOrderDetail, setShowOrderDetail] = useState(false);
  const [editingSaved, setEditingSaved] = useState(false);
  const editSnapshot = useRef<Record<string, unknown> | null>(null);
  const peopleSnapshot = useRef<RemainderRecipient[]>([]);
  const editedInputs = useRef<Record<number, "rate" | "amount">>({});
  const configuredPeople = useRef<RemainderRecipient[]>([]);
  useEffect(() => {
    clearError();
    setShowOrderDetail(false);
    setEditingSaved(false);
    editSnapshot.current = null;
    editedInputs.current = {};
    const rows = allocationForm.getFieldValue("allocations") as AllocationFormRow[] | undefined;
    const people = (rows ?? []).flatMap((row): RemainderRecipient[] => {
      const kind = row.allocation_type;
      return kind && kind !== "COMPANY" ? (row.employee_ids ?? []).map((id) => ({ allocation_type: kind, user_id: id })) : [];
    });
    const saved = savedRemainderRecipient && people.find((person) => person.allocation_type === savedRemainderRecipient.allocation_type && person.user_id === savedRemainderRecipient.user_id);
    configuredPeople.current = saved ? [...people.filter((person) => person !== saved), saved] : people;
  }, [allocationOpen, actionOrder?.id, allocationForm, savedRemainderRecipient, clearError]);

  const startEditing = () => {
    editSnapshot.current = allocationForm.getFieldsValue(true) as Record<string, unknown>;
    peopleSnapshot.current = [...configuredPeople.current];
    setEditingSaved(true);
  };
  const cancelEditing = () => {
    allocationForm.resetFields();
    if (editSnapshot.current) allocationForm.setFieldsValue(editSnapshot.current);
    configuredPeople.current = [...peopleSnapshot.current];
    editedInputs.current = {};
    clearError();
    setEditingSaved(false);
  };

  const rememberPerson = (person: RemainderRecipient) => {
    configuredPeople.current = [
      ...configuredPeople.current.filter((item) => item.allocation_type !== person.allocation_type || item.user_id !== person.user_id),
      person,
    ];
  };
  const handleEdited = (rowIndex: number, input: "rate" | "amount") => {
    editedInputs.current[rowIndex] = input;
    const row = allocationForm.getFieldValue(["allocations", rowIndex]) as AllocationFormRow | undefined;
    const lastId = row?.employee_ids?.[row.employee_ids.length - 1];
    if (row?.allocation_type && row.allocation_type !== "COMPANY" && lastId != null) {
      rememberPerson({ allocation_type: row.allocation_type, user_id: lastId });
    }
  };
  const handlePeopleChanged = (rowIndex: number, employeeIds: number[]) => {
    const row = watchedRows[rowIndex];
    const kind = row?.allocation_type;
    if (!kind || kind === "COMPANY") return;
    const previous = new Set(row.employee_ids);
    const selected = new Set(employeeIds);
    // 重复编号沿用最后出现的位置，保留余数归属顺序。
    const added = new Set<number>();
    for (const id of employeeIds) {
      if (previous.has(id)) continue;
      added.delete(id);
      added.add(id);
    }
    configuredPeople.current = configuredPeople.current.filter(item =>
      item.allocation_type !== kind || (selected.has(item.user_id) && !added.has(item.user_id)));
    for (const userId of added) configuredPeople.current.push({ allocation_type: kind, user_id: userId });
  };

  const submitAllocations = async (values: AllocationFormValues) => {
    if (readOnly || !actionOrder) return;
    const rows = values.allocations ?? [];
    const session = getAllocationSession();
    await write.run(async () => {
      clearError();
      try {
        if (rows.length === 0) throw new Error("请先在员工花名册里选择分润对象");
        const amountsChanged = Object.values(editedInputs.current).some((input) => input === "amount");
        const ratesChanged = Object.values(editedInputs.current).some((input) => input === "rate");
        const payloadRows = rows.map((item) => ({
          allocation_type: item.allocation_type,
          employee_ids: item.employee_ids ?? [],
          role: item.role ?? "OWNER",
          allocation_rate: item.allocation_rate?.trim() || null,
          allocation_amount: item.allocation_amount?.trim() || null,
        }));
        const selected = new Map<AllocationFormRow["allocation_type"], Set<number>>();
        for (const row of payloadRows) {
          const ids = selected.get(row.allocation_type) ?? new Set<number>();
          for (const id of row.employee_ids) ids.add(id);
          selected.set(row.allocation_type, ids);
        }
        let last: RemainderRecipient | undefined;
        for (let i = configuredPeople.current.length - 1; i >= 0; i--) {
          const person = configuredPeople.current[i];
          if (selected.get(person.allocation_type)?.has(person.user_id)) {
            last = person;
            break;
          }
        }
        if (allocationRevision) {
          await profitAllocationApi.set(actionOrder.id, payloadRows, formExtraOrUndefined(values.form_extra), amountsChanged, allocationOrderProfit, ratesChanged, last, allocationRevision);
        } else if (last) {
          await profitAllocationApi.set(actionOrder.id, payloadRows, formExtraOrUndefined(values.form_extra), amountsChanged, allocationOrderProfit, ratesChanged, last);
        } else {
          await profitAllocationApi.set(actionOrder.id, payloadRows, formExtraOrUndefined(values.form_extra), amountsChanged, allocationOrderProfit, ratesChanged);
        }
        appMessage.success("分润已保存");
        const savedOrder = actionOrder;
        if (getAllocationSession() === session) finishAllocation();
        // 保存成功后先关闭弹窗，台账和详情在后台刷新；刷新失败不应误报保存失败。
        void (async () => {
          await load();
          if (savedOrder.account_id != null) await loadLedgerDetail(savedOrder, true);
        })().catch(() => appMessage.warning("分润已保存，台账刷新失败，请手动刷新"));
      } catch (error) {
        if (getAllocationSession() === session) setWriteError(normalizeError(error));
        else appMessage.error(`${actionOrder.order_no}：${normalizeError(error).message}`);
      }
    });
  };

  const ruleName = profitRuleLabel(
    companyRateEditable ? "profit_allocation_rule_01" : "profit_allocation_rule_02",
    allocationIsLoss ? "LOSS" : "PROFIT",
  );
  const ruleDateLabel = allocationIsLoss ? "入库日期" : actionOrder?.status === "CANCELLED" ? "取消日期" : "出库日期";
  const mobile = useH5Viewport();
  const config = useOrderFormConfig(allocationOpen ? "ALLOCATION" : undefined);
  const { labels } = useOrderFormSectionLabels(allocationOpen ? "ALLOCATION" : undefined);
  const hasExtra = countCustomFields(config.config) > 0;
  const showFields = ruleConfigured && !allocationBlockReason;
  const viewingSaved = allocationSaved && !editingSaved;
  const actionText = allocationSaved ? editingSaved ? "保存" : "编辑" : "确定";
  const onConfirm = readOnly ? undefined : viewingSaved ? startEditing : () => allocationForm.submit();
  const primary = mobile && !readOnly && <PermissionButton permission="order.allocation.manage" className="h5-form-submit"
    type="primary" disabled={!showFields || write.pending} loading={write.pending} onClick={onConfirm}>
    {actionText}
  </PermissionButton>;
  const actions = mobile && (readOnly || editingSaved
    ? <CompactActions divider={false} cancelText={readOnly ? "关闭" : "取消"} cancelDisabled={write.pending}
        onCancel={readOnly ? finishAllocation : cancelEditing}>{primary}</CompactActions>
    : primary);
  const title = actionOrder ? `分润 · ${actionOrder.order_no}` : "分润";
  const companyMissing = companyRateEditable && (mobile
    ? !companyRateConfigured
    : !watchedRows.find(row => row.allocation_type === "COMPANY")?.allocation_rate);
  const ruleHint = companyRateEditable ? "公司比例按本单填写" : `公司比例按${ruleDateLabel}匹配`;
  const showOrderProfit = companyRateEditable || !showFields;
  const notice = allocationBlockReason ?? (!ruleConfigured ? `该订单${ruleDateLabel}未匹配分润规则，请检查${ruleDateLabel}和规则有效期。`
    : needsAdjustment ? "待调整：订单利润变化，原人员份额超出可分配范围，请重新配置分润。"
    : readOnly ? "当前账号只能查看分润。"
    : companyMissing ? "公司比例未配置，请填写；未分配的份额自动分给最后配置的人员。" : null);
  const detailButton = <Button htmlType="button" disabled={false} onClick={() => setShowOrderDetail(true)}>查看订单详情</Button>;
  const mobileSummary = mobile && (
    <Alert
      className="ui-form-spaced"
      type={allocationIsLoss || needsAdjustment ? "warning" : "info"}
      showIcon
      description={notice}
      message={(
        <span className="allocation-profit-summary">
          <span><HelpHint label="利润概览" text={showOrderProfit ? "订单利润" : "可分配利润"}>{`${ruleHint}，未分配的份额自动分给最后配置的人员。`}</HelpHint>：<MoneyText value={showOrderProfit ? allocationOrderProfit : allocationProfit} tone="auto" strong />
            {allocationIsLoss ? readOnly ? "（亏损）" : "（亏损）金额分润请填负数，表示该人分担的亏损额" : null}
          </span>
          {detailButton}
        </span>
      )}
    />
  );
  return (
    <>
    <BusinessRegistrationModal
      h5FormCards h5Sheet="adaptive"
      title={mobile ? title : <span className="allocation-title">{title}
        {showFields && <span className="allocation-rule">{ruleName}</span>}
        <span className="allocation-details" onMouseDown={e => e.stopPropagation()}>
          {detailButton}<ArrowUpOutlined rotate={45} aria-hidden />
        </span>
      </span>}
      desktopPresentation={{ icon: <PartitionOutlined aria-hidden />, hint: showFields && !readOnly ? "剩余份额自动分给最后配置的人员" : undefined, addCancel: !readOnly && !(allocationSaved && editingSaved) }}
      cancelText="关闭"
      cancelButtonProps={{ disabled: write.pending }}
      fieldCount={8}
      desktopMinWidth={900}
      open={allocationOpen}
      confirmLoading={write.pending}
      okText={!mobile && !allocationSaved ? "确认分润" : actionText}
      okButtonProps={{ disabled: !showFields, "aria-label": actionText }}
      footer={mobile ? null : (_, { OkBtn, CancelBtn }) => readOnly ? <CancelBtn /> : <>
        {allocationSaved && editingSaved ? <Button disabled={write.pending} onClick={cancelEditing}>取消</Button> : null}
        <OkBtn />
      </>}
      wrapClassName="allocation-modal"
      onCancel={finishAllocation}
      onOk={onConfirm}
      formProps={{
        scope: "ALLOCATION",
        form: allocationForm,
        disabled: readOnly || write.pending || viewingSaved,
        onFinish: (values) => void submitAllocations(values as AllocationFormValues),
      }}
      renderContent={(registrationForm) => (
        <>
          <ErrorBanner error={writeError} />
          {actionOrder ? <InventoryAccountSummary order={actionOrder} /> : null}
          {registrationForm}
        </>
      )}
    >
      {mobile ? <BusinessRegistrationSection title="利润概览" h5Icon={<FundOutlined />}
        h5Submit={!showFields && !hasExtra && actions}>
        {mobileSummary}
      </BusinessRegistrationSection> : <>
        {showFields && <AllocationOverview rows={watchedRows} editable={companyRateEditable}
          orderProfit={allocationOrderProfit} allocatable={allocationProfit} onEdit={index => handleEdited(index, "rate")} />}
        {notice && <Alert type={readOnly && showFields && !needsAdjustment ? "info" : "warning"} showIcon message={notice} />}
        {allocationIsLoss && showFields && !readOnly && <Alert type="warning" showIcon message="亏损订单的分润金额请填负数，表示该人分担的亏损额。" />}
      </>}
      {showFields ? <BusinessRegistrationSection title={mobile ? ruleName : "人员分润"}
        className="allocation-people"
        description={mobile ? undefined : `${ruleHint}。按订单利润计算，比例与金额自动换算。`}
        h5Icon={<PartitionOutlined />}
        h5Submit={!hasExtra && actions}>
        <AllocationFields
          allocationCandidates={allocationCandidates}
          allocationForm={allocationForm}
          companyRateEditable={companyRateEditable}
          companyInOverview={!mobile}
          employeeOptions={employeeOptions}
          operationOperator={actionOrder?.operation_operator}
          overrideFlags={allocationOverrideFlags}
          orderProfit={allocationOrderProfit}
          onEdited={handleEdited}
          onPeopleChanged={handlePeopleChanged}
          watchedRows={watchedRows}
        />
      </BusinessRegistrationSection> : null}
      <FieldConfigBoundary scope="ALLOCATION" state={config} labels={labels} keepMounted>
        <CustomFieldSections testIdSuffix="order-allocation" afterFields={actions} />
      </FieldConfigBoundary>
    </BusinessRegistrationModal>
    {allocationOpen && actionOrder && showOrderDetail && <OrderDetailDialog orderId={actionOrder.id} onClose={() => setShowOrderDetail(false)} onPartyNavigate={onNavigate ? (path) => { closeAllocations(); onNavigate(path.replace(/^\//, "")); } : undefined} />}
    </>
  );
}
