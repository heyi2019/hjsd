import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5SaleCartIcon } from "@h5/business/shared/H5OrderIcons";
import "@h5/business/shared/sale/H5SaleModal.css";
import { activePoolList, currentActiveEmployeeId } from "@/shared/lib/referenceOptions";
import { ShoppingCartOutlined } from "@ant-design/icons";
import { appMessage } from "../../../shared/ui/appFeedback";
/** 库存账号售出：回收 / 提号 / 代挂账号从库存中心售出，按货源类型映射订单类型与买家角色。 */
import { Alert, Form } from "antd";
import dayjs from "dayjs";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { employeesApi } from "../../../shared/api/org.api";
import { poolsApi } from "../../../shared/api/pools.api";
import type { Account } from "../../../shared/api/types/accounts";
import type { Pool } from "../../../shared/api/types/finance";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { currentDevUser, normalizeError } from "../../../shared/api/client";
import { useSession } from "../../../shared/state/session";
import { BusinessRegistrationModal, ErrorBanner, PermissionButton } from "../../../shared/ui";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { isConditionActive, useConditionValues } from "../../../shared/forms/configurable-field/rules";
import { FieldConfigScope, useFieldConfig } from "../../../shared/forms/configurable-field/context";
import { buildCustomerDraft } from "../forms/customerDraft";
import { CustomerSection } from "../forms/CustomerSection";
import { ParticipantChoice, useParticipantChoice } from "../../../shared/forms/ParticipantChoice";
import { DeliveryInfoSection } from "../forms/DeliveryInfoSection";
import { InventoryAccountSummary } from "../inventory/InventoryAccountSummary";
import { collectFullPayment, collectInstallmentPayment, installmentSaleError, saleSchedule } from "./receiver";
import { ConfirmDialog } from "../../../shared/ui/modals/ConfirmDialog";
import { SaleFinanceCard } from "./SaleFinanceCard";
import { useSaleInstallmentPlan } from "./useSaleInstallmentPlan";
import { useKeyedAsyncAction } from "../../../shared/hooks/useKeyedAsyncAction";
import { useLatestRequest, useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import { optionHasBehavior } from "../../../shared/lib/optionSets";
import "../forms/OrderRegistration.css";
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

function SaleCustomerNotice({ consignment }: { consignment: boolean }) {
  const config = useFieldConfig();
  const link = config.sale_customer_link;
  const values = useConditionValues(config, "sale_customer_link");
  if (!link?.is_active || link.is_custom || !(link.required || isConditionActive(link.required_when, values))) return null;
  return <Alert type="info" showIcon message={consignment
    ? "售出前须关联委托方。订单已关联委托方时无需重复选择。"
    : "售出前须关联买家。首次售出可沿用订单已有买家，回库再售时请重新选择本次买家。"} />;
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
  const mobile = useH5Viewport();
  const resolvedType = inventoryType;
  const isConsignment = resolvedType === "CONSIGNMENT";
  const [pools, setPools] = useState<Pool[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [lookupError, setLookupError] = useState<{ message: string; code?: string } | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const accountKey = `${account?.id ?? "closed"}:${account?.source_order_id ?? "none"}`;
  const [requestedMethod, setRequestedMethod] = useState<string | null>(null);
  const phoneEdited = useRef(false);
  const missingSource = Boolean(account && account.source_order_id == null);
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
  const saleError = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && mobile && error) saleError.current?.scrollIntoView?.({ block: "center", behavior: "instant" });
  }, [error, mobile, open]);
  const saleScope = SALE_SCOPE_BY_INVENTORY_TYPE[resolvedType ?? ""];
  const { paymentMethod, saleAmount, downPayment, perPeriod, plan, resetPlan, markPlanEdits, resolvePlan, planError } = useSaleInstallmentPlan(form, accountKey);

  const loadLookups = useCallback(async () => {
    const token = session.current();
    const request = lookupRequest.start();
    setLookupLoading(true);
    try {
      const [poolList, employeeList] = await Promise.all([poolsApi.list(), employeesApi.list()]);
      if (!session.isCurrent(token) || !lookupRequest.isCurrent(request)) return;
      setPools(activePoolList(poolList));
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
    phoneEdited.current = false;
    setRequestedMethod(null);
    setError(null);
    resetPlan();
  }, [form, open, props.account?.id, props.account?.source_order_id, resetPlan]);

  useEffect(() => {
    if (!open || !props.account) return;
    if (!phoneEdited.current) form.setFieldValue("bound_phone", props.account.bound_phone ?? undefined);
  }, [form, open, accountKey, props.account?.bound_phone]);

  const submit = async (values: Record<string, unknown>) => {
    const submittedAccount = props.account;
    if (!submittedAccount || choice.needsChoice) return;
    const sourceOrderId = submittedAccount.source_order_id;
    if (sourceOrderId == null) {
      setError({ message: "该库存账号未关联到入库订单，无法在其上登记售出" });
      return;
    }
    const submittedSession = session.current();
    const success = (message: string) => appMessage.success(session.isCurrent(submittedSession)
      ? message : `${submittedAccount.source_order_no ?? `账号 ${submittedAccount.id}`}：${message}`);
    const platformIsOther = optionHasBehavior("INTERMEDIARY_PLATFORM", values.intermediary_platform, "OTHER");
    const customerDraft = buildCustomerDraft(values, buyerRoleOf(resolvedType));
    const customerInput = customerDraft && choice.decision ? { ...customerDraft, resolution: choice.decision } : customerDraft;
    await write.run(async () => {
      setError(null);
      try {
        const selectedOperatorIds = Array.isArray(values.operator_user_ids)
          ? (values.operator_user_ids as unknown[]).filter((id): id is number => typeof id === "number")
          : [];
        const devUsername = import.meta.env.DEV ? currentDevUser() : undefined;
        let currentEmployeeId = currentActiveEmployeeId(employees, username, devUsername);
        // 未选操作人时重新读取人员，避免弹窗刚打开时丢失默认当前人。
        if (selectedOperatorIds.length === 0 && currentEmployeeId === undefined) {
          const latestEmployees = await employeesApi.list();
          currentEmployeeId = currentActiveEmployeeId(latestEmployees, username, devUsername);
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
          const schedule = saleSchedule(values, draftDate);
          const validationError = installmentSaleError(values, draftDate, schedule);
          if (validationError) {
            setError({ message: validationError });
            return;
          }
          const amounts = await resolvePlan(values);
          if (!session.isCurrent(submittedSession)) return;
          await collectInstallmentPayment({ sourceOrderId, values: { ...values, ...amounts }, customerInput, deliveryFormExtra, idempotencyKey: draft.key, draftDate }, schedule);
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
    <>
    <BusinessRegistrationModal
      h5FormCards
      title={title}
      desktopPresentation={{ icon: mobile ? <H5SaleCartIcon /> : <ShoppingCartOutlined aria-hidden />, hint: "售出前请核对账号与收款信息", addCancel: true }}
      fieldCount={21}
      open={open}
      className="inventory-sale-modal"
      wrapClassName="order-registration-modal order-sale-modal"
      destroyOnHidden
      onCancel={close}
      cancelText="取消"
      cancelButtonProps={{ disabled: submitting }}
      footer={
        <PermissionButton permission="order.sale" type="primary" loading={submitting} disabled={missingSource || choice.needsChoice} onClick={() => form.submit()}>
          确认售出
        </PermissionButton>
      }
      formProps={{
        name: formName,
        scope: saleScope ?? "",
        form,
        onFinish: submit,
        ...(mobile && {
          scrollToFirstError: false,
          onFinishFailed: ({ errorFields }) => {
            const first = errorFields[0];
            if (!first) return;
            const token = session.current();
            // 等待折叠卡片展开，再将错误字段滚到固定页脚上方。
            requestAnimationFrame(() => {
              if (session.isCurrent(token)) form.scrollToField(first.name, { block: "center" });
            });
          },
        }),
        disabled: submitting,
        onValuesChange: (changed) => {
          markPlanEdits(changed);
          if (Object.keys(changed).some((key) => key.startsWith("customer_"))) choice.clear();
          if ("bound_phone" in changed) phoneEdited.current = true;
          if ("payment_method" in changed) form.resetFields(["proof_images"]);
        },
      }}
      renderContent={(registrationForm) => (
        <>
          {missingSource && <Alert type="warning" showIcon message="该库存账号未关联到入库订单，无法登记售出" />}
          {mobile && error ? <div ref={saleError}><ErrorBanner error={error} /></div> : <ErrorBanner error={error} />}
          {!error && <ErrorBanner error={planError} />}
          <ErrorBanner error={lookupError} onRetry={() => void loadLookups()} retrying={lookupLoading} />
          <ParticipantChoice choice={choice} disabled={submitting} />
          <InventoryAccountSummary account={account} metric={mobile ? undefined : {
            label: isConsignment ? "代挂利润" : paymentMethod === "INSTALLMENT" ? "首付金额" : "售出金额",
            value: (paymentMethod === "INSTALLMENT" ? downPayment : saleAmount) ?? null,
          }} />
          <FieldConfigScope scope={saleScope ?? ""} active={open && Boolean(saleScope)}>
            {registrationForm}
          </FieldConfigScope>
        </>
      )}
    >
      <SaleCustomerNotice consignment={isConsignment} />
      <CustomerSection desktopCreate={!mobile} key={accountKey} createPermission="customer.create" title={buyerInfoTitle} customerOptional onPartyInteraction={choice.clear} />
      <DeliveryInfoSection standalone={mobile} showIntermediary employees={employees} sale active={open} />
      <SaleFinanceCard
        resolvePaymentChange={(next) => {
          if (next !== paymentMethod && form.getFieldValue("proof_images")?.length) {
            setRequestedMethod(next);
            return paymentMethod;
          }
          return next;
        }}
        isConsignment={isConsignment}
        paymentMethod={paymentMethod}
        saleAmount={saleAmount}
        downPayment={downPayment}
        perPeriod={perPeriod}
        plan={plan}
        pools={pools}
      />
      <CustomFieldSections testIdSuffix="inventory-sale" />
    </BusinessRegistrationModal>
    <ConfirmDialog open={open && requestedMethod !== null} title="切换付款方式？"
      description="切换后需重新上传支付凭证。" okText="确认切换" cancelText="保留当前方式" danger
      onCancel={() => setRequestedMethod(null)}
      onConfirm={async () => {
        if (requestedMethod) {
          form.resetFields(["proof_images"]);
          form.setFieldValue("payment_method", requestedMethod);
        }
        setRequestedMethod(null);
      }} />
    </>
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
