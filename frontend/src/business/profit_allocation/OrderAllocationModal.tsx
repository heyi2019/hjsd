import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { openOrderDetail, type OrderDetailRead } from "@/business/shared/order_detail/orderDetailRead";
import { HelpHint } from "@/shared/ui/HelpHint";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ArrowUpOutlined, FundOutlined, PartitionOutlined } from "@ant-design/icons";
import { Alert, Form, Skeleton } from "antd";
import { useLayoutEffect, useRef, useState } from "react";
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
  reloadAfterAllocation?: (orderId: number) => Promise<void>;
  loadLedgerDetail: (order: Pick<Order, "id" | "account_id">, force?: boolean) => Promise<void>;
};

type AllocationFormValues = {
  allocations: AllocationFormRow[];
  form_extra?: Record<string, unknown>;
};

export function AllocationModal({ controller, draft, onNavigate, onClose: finishAllocation }: {
  controller: AllocationController;
  draft: AllocationDraft;
  onNavigate?: (key: string) => void;
  onClose: () => void;
}) {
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
  const watchedRows = Form.useWatch<AllocationFormRow[]>("allocations", { form: allocationForm, preserve: true }) ?? result?.form_rows ?? [];
  const write = useKeyedAsyncAction("profit-allocation", String(actionOrder?.id ?? "closed"));
  const [writeError, setWriteError] = useState<NormalizedError | null>(null);
  const errorAnchor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = errorAnchor.current?.closest<HTMLElement>(".ant-modal-body");
    if (body && writeError) body.scrollTop = 0;
  }, [writeError]);
  const stale = writeError?.code === "VERSION_CONFLICT";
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
    if (!stale) clearError();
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

  const [cancelRevision, setCancelRevision] = useState<string>();
  const submitAllocations = async (values: AllocationFormValues | null) => {
    if (stale || readOnly || !actionOrder || !result || !showFields || getAllocationSession() !== draft.session) return;
    if (values ? viewingSaved || !config.ready : !viewingSaved || !cancelRevision || cancelRevision !== result.revision) return;
    const session = getAllocationSession();
    const success = values ? "分润已保存" : "分润已取消";
    await write.run(async () => {
      clearError();
      try {
        if (values) {
          const rows = values.allocations ?? [];
          if (rows.length === 0) throw new Error("请先在员工花名册里选择分润对象");
          const { amountsChanged, ratesChanged, payloadRows, last } =
            allocationSubmission(rows, editedInputs.current, configuredPeople.current);
          await profitAllocationApi.set(actionOrder.id, payloadRows, formExtraOrUndefined(values.form_extra),
            amountsChanged, allocationOrderProfit, ratesChanged, last, result.revision);
        } else {
          await profitAllocationApi.cancel(actionOrder.id, result.revision!);
        }
        appMessage.success(success);
        const savedOrder = actionOrder;
        if (getAllocationSession() === session) finishAllocation();
        // 保存成功后先关闭弹窗，台账和详情在后台刷新；刷新失败不应误报保存失败。
        void Promise.all([
          controller.reloadAfterAllocation?.(savedOrder.id) ?? load(),
          savedOrder.account_id != null ? loadLedgerDetail(savedOrder, true) : undefined,
        ]).catch(() => appMessage.warning(`${success}，台账刷新失败，请手动刷新`));
      } catch (error) {
        if (getAllocationSession() === session) {
          setCancelRevision(undefined);
          setWriteError(normalizeError(error));
        }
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
  const submitDisabled = stale || !showFields || !config.ready || write.pending;
  const onConfirm = readOnly || submitDisabled ? undefined : viewingSaved ? startEditing : () => allocationForm.submit();
  const primary = mobile && !readOnly && <PermissionButton permission="order.allocation.manage" className="h5-form-submit"
    type="primary" disabled={submitDisabled} loading={write.pending} onClick={onConfirm}>
    {mobileActionText}
  </PermissionButton>;
  const cancelButton = viewingSaved && !readOnly && showFields && result?.revision &&
    <PermissionButton permission="order.allocation.manage" danger disabled={stale || write.pending}
      htmlType="button" onClick={() => setCancelRevision(result.revision)}>取消分润</PermissionButton>;
  const actions = mobile && (readOnly || editingSaved
    ? <CompactActions divider={false} cancelText={readOnly ? "关闭" : "取消"} cancelDisabled={write.pending}
        onCancel={readOnly ? finishAllocation : cancelEditing}>{primary}</CompactActions>
    : cancelButton ? <CompactActions divider={false} cancelText="关闭" cancelDisabled={write.pending}>{cancelButton}{primary}</CompactActions> : primary);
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
  const detailButton = <LocalActionButton disabled={write.pending || !actionOrder} type={mobile ? "link" : "default"} onView={() => actionOrder && openOrderDetail(actionOrder.id, setDetailRead, mobile)}>查看订单详情</LocalActionButton>;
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
        {showFields && <small className="allocation-rule">{ruleName}</small>}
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
      okButtonProps={{ disabled: submitDisabled, "aria-label": actionText }}
      footer={mobile || !result ? null : (_, { OkBtn, CancelBtn }) => readOnly ? <CancelBtn /> : <>
        {allocationSaved && editingSaved ? <LocalActionButton disabled={write.pending} onDismiss={cancelEditing}>取消</LocalActionButton> : null}
        {cancelButton}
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
          {stale && <Alert type="warning" showIcon message="当前输入尚未保存，请先记录修改，再重新打开分润配置核对。" />}
          {actionOrder ? <InventoryAccountSummary orderInTitle order={actionOrder} /> : null}
          {registrationForm}
        </>
      )}
    >
      <FieldConfigBoundary scope="ALLOCATION" state={config} labels={labels} keepMounted>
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
        <CustomFieldSections testIdSuffix="order-allocation" afterFields={actions} />
      </FieldConfigBoundary>
    </BusinessRegistrationModal>
    {cancelButton && cancelRevision === result?.revision && actionOrder && <ConfirmDialog
      open danger title={`取消 ${actionOrder.order_no} 的分润？`}
      description="将清除本单人员和公司分润，订单恢复待配置。不会改变利润或资金流水。可重新配置，原分润保留在操作明细中。"
      okText="确认取消分润" cancelText="保留分润" onCancel={() => setCancelRevision(undefined)}
      onConfirm={() => submitAllocations(null)} />}
    {actionOrder && detailRead?.orderId === actionOrder.id && <OrderDetailDialog initialRead={detailRead} orderId={actionOrder.id} onClose={() => setDetailRead(null)} onPartyNavigate={onNavigate ? (path) => { closeAllocations(); onNavigate(path.replace(/^\//, "")); } : undefined} />}
    </>
  );
}
