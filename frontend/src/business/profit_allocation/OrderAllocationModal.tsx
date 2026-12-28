import { openOrderDetail, type OrderDetailRead } from "@/business/shared/order_detail/orderDetailRead";
import { HelpHint } from "@/shared/ui/HelpHint";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ArrowUpOutlined, FundOutlined, PartitionOutlined } from "@ant-design/icons";
import { Alert, Button, Form, Skeleton } from "antd";
import { useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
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
import { hundredths } from "@/shared/lib/money";
import { useAllocationNotification } from "./useAllocationNotification";
import type { AllocationDraft, useProfitAllocation } from "./useProfitAllocation";
import { allocationSubmission, configuredRecipients, markAllocationEdit, updateRecipients } from "./allocationDraft";
import { AllocationOverview } from "./AllocationOverview";
import { AllocationFields } from "./AllocationFields";
import {
  type AllocationFormRow,
} from "./allocationHelpers";

type AllocationController = ReturnType<typeof useProfitAllocation> & {
  allocationLink: { active: boolean; orderId?: number; notificationId?: number };
  load: () => Promise<void>;
  loadLedgerDetail: (order: Pick<Order, "id" | "account_id">, force?: boolean) => Promise<void>;
};

type AllocationFormValues = {
  allocations: AllocationFormRow[];
  form_extra?: Record<string, unknown>;
};

type AllocationProps = { onExit?: () => void; controller: AllocationController; onNavigate?: (key: string) => void };

export function AllocationModal(props: AllocationProps) {
  const [draft, show] = useState<AllocationDraft | null>(null);
  useImperativeHandle(props.controller.allocationDisplay, () => show, []);
  const { allocationLink, getAllocationSession, openAllocations, closeAllocations } = props.controller;
  const current = allocationLink.active && draft?.session === getAllocationSession();
  useAllocationNotification({
    ...allocationLink,
    openedOrderId: current && draft.fromLink ? draft.data?.order.id : undefined,
    open: openAllocations,
    close: closeAllocations,
  });
  if (!current) return null;
  return <AllocationEditor key={draft.session} {...props} draft={draft} />;
}

function AllocationEditor({ controller, draft, onNavigate, onExit }: AllocationProps & { draft: AllocationDraft }) {
  const { load, loadLedgerDetail, closeAllocations, getAllocationSession } = controller;
  const [allocationForm] = Form.useForm();
  const { order: actionOrder, result, employeeOptions, missingRate } = draft.data ?? {};
  const allocationSaved = Boolean(result?.items.length);
  const allocationProfit = result?.allocatable_profit ?? "0";
  const allocationOrderProfit = result?.order_profit ?? "0";
  const allocationIsLoss = (hundredths(allocationOrderProfit) ?? 0n) < 0n;
  const companyRateEditable = result?.company_rate_editable ?? false;
  const allocationBlockReason = result && !result.allocation_allowed
    ? result.allocation_block_reason ?? "当前订单不能配置分润" : null;
  const ruleConfigured = result?.rule_configured;
  const needsAdjustment = result?.needs_adjustment;
  const { can } = useSession();
  const readOnly = !can("order.allocation.manage") || !can("order.allocation.read");
  const finishAllocation = () => {
    closeAllocations();
    if (draft.fromLink) onExit?.();
  };
  const watchedRows = Form.useWatch<AllocationFormRow[]>("allocations", { form: allocationForm, preserve: true }) ?? result?.form_rows ?? [];
  const write = useKeyedAsyncAction("profit-allocation", String(actionOrder?.id ?? "closed"));
  const [writeError, setWriteError] = useState<NormalizedError | null>(null);
  const errorAnchor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = errorAnchor.current?.closest<HTMLElement>(".ant-modal-body");
    if (body && writeError) body.scrollTop = 0;
  }, [writeError]);
  const clearError = () => setWriteError(null);
  const [detailRead, setDetailRead] = useState<OrderDetailRead | null>(null);
  const [editingSaved, setEditingSaved] = useState(false);
  const editSnapshot = useRef<Record<string, unknown> | null>(null);
  const peopleSnapshot = useRef<RemainderRecipient[]>([]);
  const editedInputs = useRef<Record<number, "rate" | "amount">>({});
  const configuredPeople = useRef<RemainderRecipient[]>([]);
  useLayoutEffect(() => {
    if (result) configuredPeople.current = configuredRecipients(result.form_rows, result.remainder_recipient);
  }, [result]);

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

  const handleEdited = (rowIndex: number, input: "rate" | "amount") => {
    const row = allocationForm.getFieldValue(["allocations", rowIndex]) as AllocationFormRow | undefined;
    const next = markAllocationEdit(configuredPeople.current, editedInputs.current, row, rowIndex, input);
    editedInputs.current = next.inputs;
    configuredPeople.current = next.people;
  };
  const handlePeopleChanged = (rowIndex: number, employeeIds: number[]) => {
    const row = watchedRows[rowIndex];
    configuredPeople.current = updateRecipients(configuredPeople.current, row, employeeIds);
  };

  const submitAllocations = async (values: AllocationFormValues) => {
    if (readOnly || !actionOrder || !result || !showFields || viewingSaved || !config.ready || getAllocationSession() !== draft.session) return;
    const rows = values.allocations ?? [];
    const session = getAllocationSession();
    await write.run(async () => {
      clearError();
      try {
        if (rows.length === 0) throw new Error("请先在员工花名册里选择分润对象");
        const { amountsChanged, ratesChanged, payloadRows, last } =
          allocationSubmission(rows, editedInputs.current, configuredPeople.current);
        await profitAllocationApi.set(actionOrder.id, payloadRows, formExtraOrUndefined(values.form_extra),
          amountsChanged, allocationOrderProfit, ratesChanged, last, result.revision);
        appMessage.success("分润已保存");
        const savedOrder = actionOrder;
        if (getAllocationSession() === session) finishAllocation();
        // 保存成功后先关闭弹窗，台账和详情在后台刷新；刷新失败不应误报保存失败。
        void Promise.all([
          load(),
          savedOrder.account_id != null ? loadLedgerDetail(savedOrder, true) : undefined,
        ]).catch(() => appMessage.warning("分润已保存，台账刷新失败，请手动刷新"));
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
  const config = useOrderFormConfig("ALLOCATION");
  const { labels } = useOrderFormSectionLabels("ALLOCATION");
  const hasExtra = countCustomFields(config.config) > 0;
  const showFields = !!ruleConfigured && !allocationBlockReason;
  const viewingSaved = allocationSaved && !editingSaved;
  const actionText = allocationSaved ? editingSaved ? "保存" : "编辑" : "确定";
  const mobileActionText = viewingSaved ? "编辑" : editingSaved ? "保存修改" : "确认分润";
  const onConfirm = readOnly ? undefined : viewingSaved ? startEditing : () => allocationForm.submit();
  const primary = mobile && !readOnly && <PermissionButton permission="order.allocation.manage" className="h5-form-submit"
    type="primary" disabled={!showFields || !config.ready || write.pending} loading={write.pending} onClick={onConfirm}>
    {mobileActionText}
  </PermissionButton>;
  const actions = mobile && (readOnly || editingSaved
    ? <CompactActions divider={false} cancelText={readOnly ? "关闭" : "取消"} cancelDisabled={write.pending}
        onCancel={readOnly ? finishAllocation : cancelEditing}>{primary}</CompactActions>
    : primary);
  const title = actionOrder ? `分润 · ${actionOrder.order_no}` : "分润";
  const companyMissing = companyRateEditable && (mobile
    ? missingRate
    : !watchedRows.find(row => row.allocation_type === "COMPANY")?.allocation_rate);
  const ruleHint = companyRateEditable ? "公司比例按本单填写" : `公司比例按${ruleDateLabel}匹配`;
  const showOrderProfit = companyRateEditable || !showFields;
  const notice = allocationBlockReason ?? (!ruleConfigured ? `该订单${ruleDateLabel}未匹配分润规则，请检查${ruleDateLabel}和规则有效期。`
    : needsAdjustment ? "待调整：订单利润变化，原人员份额超出可分配范围，请重新配置分润。"
    : readOnly ? "当前账号只能查看分润。"
    : companyMissing ? "公司比例未配置，请填写；未分配的份额自动分给最后配置的人员。" : null);
  const detailButton = <Button type={mobile ? "link" : "default"} htmlType="button" onClick={() => actionOrder && openOrderDetail(actionOrder.id, setDetailRead, mobile)}>查看订单详情</Button>;
  const mobileSummary = mobile && (
    <Alert
      className="ui-form-spaced"
      type={allocationIsLoss || needsAdjustment ? "warning" : "info"}
      showIcon
      description={notice}
      message={(
        <span className="allocation-profit-summary">
          <span><HelpHint label="利润概览" text={showOrderProfit ? "订单利润" : "可分配利润"}>{`${ruleHint}，未分配的份额自动分给最后配置的人员。`}</HelpHint>：<MoneyText value={showOrderProfit ? allocationOrderProfit : allocationProfit} tone="auto" strong />
            {allocationIsLoss && "（亏损）"}
          </span>
          {detailButton}
        </span>
      )}
    />
  );
  return (
    <>
    <BusinessRegistrationModal
      editSessionKey={editingSaved ? "editing" : "initial"}
      h5FormCards
      title={!result ? "订单分润" : mobile ? title : <span className="allocation-title">{title}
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
      open
      confirmLoading={write.pending}
      okText={!mobile && !allocationSaved ? "确认分润" : actionText}
      okButtonProps={{ disabled: !showFields || !config.ready, "aria-label": actionText }}
      footer={mobile || !result ? null : (_, { OkBtn, CancelBtn }) => readOnly ? <CancelBtn /> : <>
        {allocationSaved && editingSaved ? <Button disabled={write.pending} onClick={cancelEditing}>取消</Button> : null}
        <OkBtn />
      </>}
      wrapClassName="allocation-modal"
      onCancel={finishAllocation}
      onOk={onConfirm}
      formProps={{
        scope: "ALLOCATION",
        form: allocationForm,
        initialValues: { allocations: result?.form_rows },
        disabled: readOnly || write.pending || viewingSaved,
        onFinish: (values) => void submitAllocations(values as AllocationFormValues),
      }}
      renderContent={(registrationForm) => !result ? <div role="status">正在读取分润资料…<Skeleton title={false} paragraph={{ rows: 3 }} /></div> : (
        <>
          {mobile && writeError
            ? <div ref={errorAnchor}><ErrorBanner error={writeError} /></div>
            : <ErrorBanner error={writeError} />}
          {actionOrder ? <InventoryAccountSummary orderInTitle order={actionOrder} /> : null}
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
      {showFields && result && employeeOptions ? <BusinessRegistrationSection title={mobile ? ruleName : "人员分润"}
        className="allocation-people"
        description={mobile ? undefined : `${ruleHint}。按订单利润计算，比例与金额自动换算。`}
        h5Icon={<PartitionOutlined />}
        h5Submit={!hasExtra && actions}>
        <AllocationFields
          allocationCandidates={result.action_candidates}
          allocationForm={allocationForm}
          companyRateEditable={companyRateEditable}
          companyInOverview={!mobile}
          mobileLossInput={mobile && allocationIsLoss && !readOnly && !viewingSaved}
          employeeOptions={employeeOptions}
          operationOperator={actionOrder?.operation_operator}
          overrideFlags={result.override_flags ?? { BUY: true, SELL: true, OPERATION: false }}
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
    {actionOrder && detailRead?.orderId === actionOrder.id && <OrderDetailDialog initialRead={detailRead} orderId={actionOrder.id} onClose={() => setDetailRead(null)} onPartyNavigate={onNavigate ? (path) => { closeAllocations(); onNavigate(path.replace(/^\//, "")); } : undefined} />}
    </>
  );
}
