import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5SaleCartIcon } from "@h5/business/shared/H5OrderIcons";
import "@h5/business/shared/sale/H5SaleModal.css";
import { ShoppingCartOutlined } from "@ant-design/icons";
/** 库存账号售出：回收 / 提号 / 代挂账号从库存中心售出，按货源类型映射订单类型与买家角色。 */
import { Alert, Form } from "antd";
import { useEffect, useId, useRef } from "react";
import type { Account } from "../../../shared/api/types/accounts";
import { BusinessRegistrationModal, ErrorBanner, PermissionButton } from "../../../shared/ui";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { isConditionActive, useConditionValues } from "../../../shared/forms/configurable-field/rules";
import { FieldConfigScope, useFieldConfig } from "../../../shared/forms/configurable-field/context";
import { CustomerSection } from "../forms/CustomerSection";
import { ParticipantChoice } from "../../../shared/forms/ParticipantChoice";
import { DeliveryInfoSection } from "../forms/DeliveryInfoSection";
import { InventoryAccountSummary } from "../inventory/InventoryAccountSummary";
import { ConfirmDialog } from "../../../shared/ui/modals/ConfirmDialog";
import { SaleFinanceCard } from "./SaleFinanceCard";
import "../forms/OrderRegistration.css";
import { useSaleInitialization } from "./useSaleInitialization";
import { useSaleSubmission } from "./useSaleSubmission";
import "./SaleModal.css";

type SaleInventoryType = "RECOVERY" | "PICKUP" | "CONSIGNMENT" | (string & {});

/** 三类售出各自独立的表单作用域：改一份的字段/必填/板块标题不影响另外两份。 */
const SALE_SCOPE_BY_INVENTORY_TYPE: Record<string, string> = {
  RECOVERY: "SALEREC",
  PICKUP: "SALETH",
  CONSIGNMENT: "SALEDG",
};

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
  const isConsignment = inventoryType === "CONSIGNMENT";
  const open = Boolean(account);
  const missingSource = Boolean(account && account.source_order_id == null);
  const [form] = Form.useForm();
  const formName = useId();
  const saleScope = SALE_SCOPE_BY_INVENTORY_TYPE[inventoryType];
  const {
    accountKey, session, employees, pools, lookupError, lookupLoading, loadLookups,
    phoneEdited, requestedMethod, setRequestedMethod, paymentMethod, saleAmount,
    downPayment, perPeriod, plan, markPlanEdits, resolvePlan, planError,
  } = useSaleInitialization(form, account);
  const { submit, close, error, choice, submitting } = useSaleSubmission({
    account, form, isConsignment, onCreated: props.onCreated, onClose: props.onClose,
    accountKey, session, employees, resolvePlan,
  });
  const saleError = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && mobile && error) saleError.current?.scrollIntoView?.({ block: "center", behavior: "instant" });
  }, [error, mobile, open]);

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
