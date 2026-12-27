import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5SaleCartIcon } from "@h5/business/shared/H5OrderIcons";
import "@h5/business/shared/sale/H5SaleModal.css";
import { ShoppingCartOutlined } from "@ant-design/icons";
/** 库存账号售出：回收 / 提号 / 代挂账号从库存中心售出，按货源类型映射订单类型与买家角色。 */
import { Alert, Form } from "antd";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { Account } from "../../../shared/api/types/accounts";
import { BusinessRegistrationModal, ErrorBanner, PermissionButton } from "../../../shared/ui";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { isConditionActive, useConditionValues } from "../../../shared/forms/configurable-field/rules";
import { FieldConfigBoundary, useFieldConfig, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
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

const saleTypes = {
  RECOVERY: { scope: "SALEREC", title: "售出回收账号" },
  PICKUP: { scope: "SALETH", title: "售出提号账号" },
  CONSIGNMENT: { scope: "SALEDG", title: "售出代挂账号" },
} as const;
type SaleInventoryType = keyof typeof saleTypes;

// 台账点击时并行读取表单配置。类型只用于预读，实际表单仍以核验后的库存账号为准。
// GET 层复用在途请求，失败时由正式表单显示错误和重试入口。
export function preloadSaleFields(orderType: string) {
  const type = orderType === "DG" ? "CONSIGNMENT" : orderType === "TH" ? "PICKUP" : "RECOVERY";
  const { scope } = saleTypes[type];
  void Promise.allSettled([orderFormFieldsApi.list(scope, true), orderFormFieldsApi.listSectionLabels(scope)]);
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
}

// 每个账号和来源订单独立持有草稿。刷新同一账号时保留输入，换单时重新初始化。
function saleVariant(inventoryType: SaleInventoryType) {
  return function SaleVariant(props: InventorySaleModalProps) {
    const { account } = props;
    if (!account) return null;
    return <SaleForm key={`${account.id}:${account.source_order_id}`}
      {...props} account={account} inventoryType={inventoryType} />;
  };
}

export const RecoverySaleModal = saleVariant("RECOVERY");
export const PickupSaleModal = saleVariant("PICKUP");
export const ConsignmentSaleModal = saleVariant("CONSIGNMENT");

// 打开、关闭只更新售出弹窗，避免重绘整张库存或订单台账。
export function SaleModal({ openRef, onClose, onCreated }: {
  openRef: Ref<(account: Account) => void>;
  onClose?: () => void;
  onCreated: InventorySaleModalProps["onCreated"];
}) {
  const [account, setAccount] = useState<Account | null>(null);
  useImperativeHandle(openRef, () => setAccount, []);
  if (!account) return null;
  const type = account.inventory_type;
  const Modal = type === "CONSIGNMENT" ? ConsignmentSaleModal : type === "PICKUP" ? PickupSaleModal : RecoverySaleModal;
  return <Modal account={account} onCreated={onCreated} onClose={() => {
    setAccount(null);
    onClose?.();
  }} />;
}

function SaleForm(props: InventorySaleModalProps & { account: Account; inventoryType: SaleInventoryType }) {
  const { account, inventoryType } = props;
  const { title, scope: saleScope } = saleTypes[inventoryType];
  const buyerInfoTitle = inventoryType === "CONSIGNMENT" ? "委托方信息" : "买家信息";
  const mobile = useH5Viewport();
  const isConsignment = inventoryType === "CONSIGNMENT";
  const missingSource = account.source_order_id == null;
  const [form] = Form.useForm();
  const formName = useId();
  // 配置与资金账户、员工并行加载，不等弹窗内容挂载后再请求。
  const fields = useOrderFormConfig(saleScope);
  const { labels } = useOrderFormSectionLabels(saleScope);
  const {
    accountKey, session, employees, pools, lookupError, lookupLoading, loadLookups,
    phoneEdited, requestedMethod, setRequestedMethod, paymentMethod, saleAmount,
    downPayment, perPeriod, plan, markPlanEdits, finishPlanEdit, resolvePlan, planError,
  } = useSaleInitialization(form, account);
  const { submit, close, error, choice, submitting } = useSaleSubmission({
    account, isConsignment, onCreated: props.onCreated, onClose: props.onClose,
    accountKey, session, employees, resolvePlan,
  });
  const saleError = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mobile && error) saleError.current?.scrollIntoView?.({ block: "center", behavior: "instant" });
  }, [error, mobile]);

  return (
    <>
    <BusinessRegistrationModal
      h5FormCards
      title={title}
      desktopPresentation={{ icon: mobile ? <H5SaleCartIcon /> : <ShoppingCartOutlined aria-hidden />, hint: "售出前请核对账号与收款信息", addCancel: true }}
      fieldCount={21}
      open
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
        scope: saleScope,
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
          <FieldConfigBoundary scope={saleScope} state={fields} labels={labels}>
            {registrationForm}
          </FieldConfigBoundary>
        </>
      )}
    >
      <SaleCustomerNotice consignment={isConsignment} />
      <CustomerSection desktopCreate={!mobile} key={accountKey} createPermission="customer.create" title={buyerInfoTitle} customerOptional onPartyInteraction={choice.clear} />
      <DeliveryInfoSection standalone={mobile} showIntermediary employees={employees} sale active />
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
        finishPlanEdit={finishPlanEdit}
        plan={plan}
        pools={pools}
      />
      <CustomFieldSections testIdSuffix="inventory-sale" />
    </BusinessRegistrationModal>
    <ConfirmDialog open={requestedMethod !== null} title="切换付款方式？"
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
