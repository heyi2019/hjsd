import { appMessage } from "../../../shared/ui/appFeedback";
/** 库存账号售出：回收 / 提号 / 代挂账号从库存中心售出，按货源类型映射订单类型与买家角色。 */
import { Form } from "antd";
import dayjs from "dayjs";
import { useCallback, useEffect, useId, useState } from "react";
import { employeesApi } from "../../../shared/api/org.api";
import { poolsApi } from "../../../shared/api/pools.api";
import type { Account } from "../../../shared/api/types/accounts";
import type { Pool } from "../../../shared/api/types/finance";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { currentDevUser, normalizeError } from "../../../shared/api/client";
import { useSession } from "../../../shared/state/session";
import { BusinessActionModal, BusinessRegistrationForm, ErrorBanner, PermissionButton } from "../../../shared/ui";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigScope } from "../../../shared/forms/configurable-field/context";
import { RecoveryCustomerSection } from "../forms/RecoveryCustomerSection";
import { ParticipantChoice, useParticipantChoice } from "../../../shared/forms/ParticipantChoice";
import { DeliveryInfoSection } from "../forms/DeliveryInfoSection";
import { InventoryAccountSummary } from "../inventory/InventoryAccountSummary";
import { collectFullPayment, collectInstallmentPayment } from "./receiver";
import { SaleFinanceCard } from "./SaleFinanceCard";
import { useSaleInstallmentPlan } from "./useSaleInstallmentPlan";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { useLatestRequest, useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import { optionHasBehavior } from "../../../shared/lib/optionSets";
import "./SaleModal.css";

type SaleInventoryType = "RECOVERY" | "PICKUP" | "CONSIGNMENT" | (string & {});

/** 三类售出各自独立的表单作用域：改一份的字段/必填/板块标题不影响另外两份。 */
const SALE_SCOPE_BY_INVENTORY_TYPE: Record<string, string> = {
  RECOVERY: "SALEREC",
  PICKUP: "SALETH",
  CONSIGNMENT: "SALEDG",
};

/** 买家角色：代挂（CONSIGNMENT）为委托方 CONSIGNOR，其余（回收/提号）为买家 BUYER。 */
function buyerRoleOf(inventoryType: string | null | undefined): "BUYER" | "CONSIGNOR" {
  return inventoryType === "CONSIGNMENT" ? "CONSIGNOR" : "BUYER";
}

interface InventorySaleModalProps {
  account: Account | null;
  onClose: () => void;
  onCreated: (account: Account) => void | Promise<void>;
  /** 固定货源类型（RECOVERY/PICKUP/CONSIGNMENT），由三个业务入口显式注入。 */
  inventoryType: SaleInventoryType;
  /** 弹窗标题，按货源类型差异化。 */
  title?: string;
  /** 买家信息区标题，按货源类型差异化（代挂为委托方信息）。 */
  buyerInfoTitle?: string;
}

type SaleWrapperProps = Pick<InventorySaleModalProps, "account" | "onClose" | "onCreated">;

/**
 * 库存售出表单的共享实现。回收 / 提号 / 代挂三种货源共用同一套字段、校验与提交逻辑，
 * 仅通过 inventoryType 注入的标题、买家信息标题与买家角色产生差异。
 */
function InventorySaleModalBase(props: InventorySaleModalProps) {
  const { account, inventoryType, title = "售出账号", buyerInfoTitle = "买家信息" } = props;
  const resolvedType = inventoryType;
  const isConsignment = resolvedType === "CONSIGNMENT";
  const [pools, setPools] = useState<Pool[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [lookupError, setLookupError] = useState<{ message: string; code?: string } | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const accountKey = `${account?.id ?? "closed"}:${account?.source_order_id ?? "none"}`;
  const choice = useParticipantChoice(accountKey);
  const write = useKeyedAsyncAction("sale", accountKey);
  const submitting = write.pending;
  const session = useRequestSession(accountKey);
  const lookupRequest = useLatestRequest();
  const idempotency = useIdempotencyDraft();
  const [form] = Form.useForm();
  const formName = useId();
  const { username } = useSession();
  const open = Boolean(props.account);
  const saleScope = SALE_SCOPE_BY_INVENTORY_TYPE[resolvedType ?? ""];
  const { paymentMethod, saleAmount, downPayment, perPeriod, plan, resetPlan, resolvePeriodServiceFee } = useSaleInstallmentPlan(form, accountKey);

  const loadLookups = useCallback(async () => {
    const token = session.current();
    const request = lookupRequest.start();
    setLookupLoading(true);
    try {
      const [poolList, employeeList] = await Promise.all([poolsApi.list(), employeesApi.list()]);
      if (!session.isCurrent(token) || !lookupRequest.isCurrent(request)) return;
      setPools(poolList.filter((pool) => pool.status === "ACTIVE"));
      const defaultPool = poolList.find((pool) => pool.status === "ACTIVE" && pool.is_default);
      if (defaultPool && form.getFieldValue("pool_id") == null && !form.isFieldTouched("pool_id")) form.setFieldValue("pool_id", defaultPool.id);
      setEmployees(employeeList);
      setLookupError(null);
    } catch (cause) {
      if (session.isCurrent(token) && lookupRequest.isCurrent(request)) setLookupError(normalizeError(cause));
    } finally {
      if (session.isCurrent(token) && lookupRequest.isCurrent(request)) setLookupLoading(false);
    }
  }, [form, lookupRequest, session]);

  useEffect(() => {
    if (!open) return;
    setPools([]);
    setEmployees([]);
    setLookupError(null);
    void loadLookups();
  }, [accountKey, open, loadLookups]);

  useEffect(() => {
    if (!open || !props.account) return;
    form.resetFields();
    setError(null);
    resetPlan();
  }, [form, open, props.account?.id, props.account?.source_order_id, resetPlan]);

  useEffect(() => {
    if (!open || !props.account) return;
    form.setFieldsValue({ bound_phone: props.account.bound_phone ?? undefined });
  }, [form, open, props.account?.id, props.account?.bound_phone]);

  const submit = async (values: Record<string, unknown>) => {
    const submittedAccount = props.account;
    if (!submittedAccount || choice.needsChoice) return;
    const customerNickname = String(values.customer_nickname ?? "").trim();
    const sourceOrderId = submittedAccount.source_order_id;
    if (sourceOrderId == null) {
      setError({ message: "该库存账号未关联到入库订单，无法在其上登记售出" });
      return;
    }
    const submittedSession = session.current();
    const success = (message: string) => appMessage.success(session.isCurrent(submittedSession)
      ? message : `${submittedAccount.source_order_no ?? `账号 ${submittedAccount.id}`}：${message}`);
    const customerSourceIsOther = optionHasBehavior("CUSTOMER_SOURCE", values.customer_source, "OTHER");
    const platformIsOther = optionHasBehavior("INTERMEDIARY_PLATFORM", values.intermediary_platform, "OTHER");
    const customerInput = customerNickname ? {
      display_name: customerNickname,
      role: buyerRoleOf(resolvedType),
      ...(choice.decision && { resolution: choice.decision }),
      contact_name: values.customer_contact_name as string | undefined,
      phone: values.customer_phone as string | undefined,
      wechat: values.customer_wechat as string | undefined,
      qq: values.customer_qq as string | undefined,
      source: (customerSourceIsOther ? values.customer_source_other : values.customer_source) as string | undefined,
      note: values.note as string | undefined,
    } : undefined;
    await write.run(async () => {
      setError(null);
      try {
        const selectedOperatorIds = Array.isArray(values.operator_user_ids)
          ? (values.operator_user_ids as unknown[]).filter((id): id is number => typeof id === "number")
          : [];
        const devUsername = import.meta.env.DEV ? currentDevUser() : undefined;
        let currentEmployeeId = employees.find((employee) => employee.is_active && employee.username === username)?.id
          ?? (devUsername ? employees.find((employee) => employee.is_active && employee.username === devUsername)?.id : undefined);
        // 未选操作人时重新读取人员，避免弹窗刚打开时丢失默认当前人。
        if (selectedOperatorIds.length === 0 && currentEmployeeId === undefined) {
          const latestEmployees = await employeesApi.list();
          currentEmployeeId = latestEmployees.find((employee) => employee.is_active && employee.username === username)?.id
            ?? (devUsername ? latestEmployees.find((employee) => employee.is_active && employee.username === devUsername)?.id : undefined);
        }
        const operatorUserIds = selectedOperatorIds.length > 0
          ? selectedOperatorIds
          : currentEmployeeId === undefined ? [] : [currentEmployeeId];
        if (operatorUserIds.length === 0) {
          if (session.isCurrent(submittedSession)) setError({ message: "售出操作人必填" });
          else appMessage.error(`${submittedAccount.source_order_no ?? `账号 ${submittedAccount.id}`}：售出操作人必填`);
          return;
        }
        if (!session.isCurrent(submittedSession)) return;
        values.operator_user_ids = operatorUserIds;
        const deliveryFormExtra: Record<string, unknown> = {};
        for (const key of ["bound_phone", "bound_phone_owner", "intermediary_platform", "intermediary_type", "compensation_type"]) {
          const value = values[key];
          if (value !== undefined && value !== null && value !== "") deliveryFormExtra[key] = value;
        }
        if (values.intermediary_platform !== undefined && values.intermediary_platform !== null && values.intermediary_platform !== "") {
          deliveryFormExtra.intermediary_platform_other = platformIsOther
            ? values.intermediary_platform_other || null : null;
        }
        const deliveryResponsibleIds = Array.isArray(values.delivery_responsible_ids)
          ? (values.delivery_responsible_ids as unknown[]).filter((id): id is number => typeof id === "number")
          : [];
        if (deliveryResponsibleIds.length > 0) deliveryFormExtra.delivery_responsible_ids = deliveryResponsibleIds;
        const draft = idempotency.get(submittedSession);
        const draftDate = dayjs(draft.startedAt).format("YYYY-MM-DD");
        if (values.payment_method === "INSTALLMENT") {
          const periodServiceFee = await resolvePeriodServiceFee(values);
          if (!session.isCurrent(submittedSession)) return;
          await collectInstallmentPayment({ sourceOrderId, values: { ...values, per_period_service_fee: periodServiceFee }, customerInput, deliveryFormExtra, idempotencyKey: draft.key, draftDate });
          success("分期售出已创建，账号已进入分期中");
        } else {
          await collectFullPayment({ sourceOrderId, values, isConsignment, customerInput, deliveryFormExtra, idempotencyKey: draft.key, draftDate });
          success("账号已售出");
        }
        if (session.isCurrent(submittedSession)) {
          form.resetFields();
          close();
        }
        void Promise.resolve().then(() => props.onCreated(submittedAccount))
          .catch(() => appMessage.warning("售出已保存，但刷新失败，请手动刷新"));
      } catch (cause) {
        const error = normalizeError(cause);
        if (session.isCurrent(submittedSession)) {
          if (!choice.handleError(error, customerInput)) setError(error);
        } else appMessage.error(`${submittedAccount.source_order_no ?? `账号 ${submittedAccount.id}`}：${error.message}`);
      }
    });
  };

  const close = () => {
    session.invalidate();
    props.onClose();
  };

  return (
    <BusinessActionModal
      mobileCard
      title={title}
      fieldCount={21}
      open={open}
      className="inventory-sale-modal"
      destroyOnHidden
      onCancel={close}
      footer={
        <PermissionButton permission="order.create" type="primary" loading={submitting} disabled={choice.needsChoice} onClick={() => form.submit()}>
          确认售出
        </PermissionButton>
      }
    >
      <ErrorBanner error={error} />
      <ErrorBanner error={lookupError} onRetry={() => void loadLookups()} retrying={lookupLoading} />
      <ParticipantChoice choice={choice} disabled={submitting} />
      <InventoryAccountSummary account={props.account} />
      <FieldConfigScope scope={saleScope ?? ""} active={open && Boolean(saleScope)}>
        <BusinessRegistrationForm
          name={formName}
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: "108px" }}
          wrapperCol={{ flex: "auto" }} scope={saleScope ?? ""} form={form} onFinish={submit} disabled={submitting}
          onValuesChange={(changed) => { if (Object.keys(changed).some((key) => key.startsWith("customer_"))) choice.clear(); }}>
          <RecoveryCustomerSection title={buyerInfoTitle} customerOptional />
          <DeliveryInfoSection showIntermediary employees={employees} showSaleOperator active={open} />
          <SaleFinanceCard
            isConsignment={isConsignment}
            paymentMethod={paymentMethod}
            saleAmount={saleAmount}
            downPayment={downPayment}
            perPeriod={perPeriod}
            plan={plan}
            pools={pools}
          />
          <CustomFieldSections testIdSuffix="inventory-sale" />
        </BusinessRegistrationForm>
      </FieldConfigScope>
    </BusinessActionModal>
  );
}

/** 回收账号售出（RECOVERY）。 */
export function RecoverySaleModal(props: SaleWrapperProps) {
  return <InventorySaleModalBase {...props} inventoryType="RECOVERY" title="售出回收账号" buyerInfoTitle="买家信息" />;
}

/** 提号账号售出（PICKUP）。 */
export function PickupSaleModal(props: SaleWrapperProps) {
  return <InventorySaleModalBase {...props} inventoryType="PICKUP" title="售出提号账号" buyerInfoTitle="买家信息" />;
}

/** 代挂账号售出（CONSIGNMENT），买家为委托方。 */
export function ConsignmentSaleModal(props: SaleWrapperProps) {
  return <InventorySaleModalBase {...props} inventoryType="CONSIGNMENT" title="售出代挂账号" buyerInfoTitle="委托方信息" />;
}
