/** 业务创建弹窗：所有入口都明确指定业务类型，账号信息只在订单快照或库存关联中出现。 */
import { FileAddOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Form } from "antd";
import { ParticipantChoice, useParticipantChoice } from "../../../shared/forms/ParticipantChoice";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import { useCallback, useRef, useState } from "react";
import { useOrderFormConfig, useOrderFormSectionLabels, FieldConfigContext, SectionLabelsContext, FieldConfigStatus } from "../../../shared/forms/configurable-field/context";
import { CustomFieldSection, CustomFieldSections, CustomFieldSectionsProvider } from "../../../shared/forms/configurable-field/custom-fields";
import { orderFormFieldsApi } from "../../../shared/api/orders-api/order-form-fields";
import { useScopedReference } from "../../../shared/reload/useScopedReference";
import type { SectionLayout } from "../../../shared/api/types/forms";
import type { BusinessOrderType } from "../../../shared/api/types/orders";
import { BusinessRegistrationModal, ErrorBanner, PermissionButton } from "../../../shared/ui";
import { RecoveryAccountSection } from "./recovery/RecoveryAccountSection";
import { EvidenceImagesField } from "../forms/EvidenceImagesField";
import { CustomerSection } from "../forms/CustomerSection";
import { RecoveryFeeSection } from "./recovery/RecoveryFeeSection";
import { ThOrderSection } from "./th/ThOrderSection";
import { DgOrderSection } from "./dg/DgOrderSection";
import "../forms/OrderRegistration.css";
import "./CreateBusinessModal.css";
import "@h5/business/shared/order-create/H5CreateBusinessModal.css";
import { useCreateBusinessLookups } from "./create/useCreateBusinessLookups";
import { useCreateDraftBaseline } from "./create/useCreateDraftBaseline";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { optionHasBehavior } from "@/shared/lib/options/optionSets";
import { useCreateFormDefaults } from "./create/useCreateFormDefaults";
import { useCreateOrderSubmit, type RepurchaseState, type ReviewState } from "./create/useCreateOrderSubmit";
import { CreateConfirmDialogs } from "./create/CreateConfirmDialogs";

const MODAL_TITLES: Record<string, string> = {
  HS: "新建回收订单",
  TH: "新建提号订单",
  DG: "新建代挂订单",
};

export function CreateBusinessModal(props: {
  open: boolean;
  onClose: () => void;
  /** 建单成功后的刷新回调（页面重新拉列表）。 */
  onCreated: () => void | Promise<void>;
  /** 必须从明确业务入口打开，订单类型不再通过通用兼容表单选择。 */
  initialOrderType: BusinessOrderType;
}) {
  const orderType = props.initialOrderType;
  const modalTitle = MODAL_TITLES[orderType];
  const isRecovery = orderType === "HS";
  const mobile = useH5Viewport();
  const isTh = orderType === "TH";
  const isDg = orderType === "DG";
  const {
    pools,
    gameTypes,
    employees,
    loadError,
    setLoadError,
    canRetryLookups,
    lookupLoading,
    retryLookups,
  } = useCreateBusinessLookups(props.open);
  const write = useAsyncAction();
  const submitting = write.pending;
  const session = useRequestSession(props.open ? orderType : null);
  const draft = useIdempotencyDraft();
  const choice = useParticipantChoice(props.open ? orderType : null);
  const repurchaseSession = useRef<number | null>(null);
  const [form] = Form.useForm();
  const submitErrorVisible = useRef(false);
  const [repurchasePrompt, setRepurchasePrompt] = useState<RepurchaseState | null>(null);
  const [review, setReview] = useState<ReviewState | null>(null);
  const [abandonConfirmOpen, setAbandonConfirmOpen] = useState(false);
  const baseline = useCreateDraftBaseline();
  const formId = "business-order-form";
  // 弹窗打开时按业务类型读取字段配置。
  const { config, ready: configReady, error: configError, retry: retryConfig } = useOrderFormConfig(orderType);
  const { labels } = useOrderFormSectionLabels(orderType);
  const { data: layouts } = useScopedReference<Record<string, SectionLayout> | undefined>(
    "formSections", props.open ? orderType : undefined, orderFormFieldsApi.listSectionLayouts, undefined,
  );
  const onDefaultsCleared = useCallback(() => {
    setReview(null);
    setRepurchasePrompt(null);
    setAbandonConfirmOpen(false);
  }, []);
  useCreateFormDefaults({
    open: props.open, orderType, form, config, configReady, gameTypes, pools,
    isRecovery, isTh, baseline, setLoadError, submitErrorVisible, onClosed: onDefaultsCleared,
  });

  const close = useCallback(() => {
    session.invalidate();
    setRepurchasePrompt(null);
    setAbandonConfirmOpen(false);
    props.onClose();
  }, [session, props.onClose]);
  const submit = useCreateOrderSubmit({
    form, config, configReady, choice, session, draft, write, orderType, isDg,
    modalTitle, setLoadError, setReview, setRepurchasePrompt,
    repurchaseSession, submitErrorVisible, close, onCreated: props.onCreated,
  });

  const requestClose = () => {
    if (write.isPending()) return;
    if (baseline.isDirty(form.getFieldsValue(true))) {
      setAbandonConfirmOpen(true);
    } else {
      close();
    }
  };

  // Keep the form instance connected while the modal is closed.  The controller
  // pre-creates this form so it can reset values and preload defaults; returning
  // null here left the instance unattached for one tick and rc-field-form logged
  // a misleading warning in development/tests.  The hidden form has no fields
  // and is replaced by the real modal form as soon as the modal opens.
  if (!props.open) return <Form form={form} className="orders-hidden-form" />;

  const desktopCreate = !mobile;
  return (
    <>
    <BusinessRegistrationModal
      h5FormCards
      title={modalTitle}
      desktopPresentation={{ icon: <FileAddOutlined aria-hidden />, hint: "创建前请核对订单信息", addCancel: true }}
      wrapClassName="order-create-modal order-registration-modal"
      fieldCount={21}
      open={props.open}
      onCancel={requestClose}
      cancelText="取消"
      cancelButtonProps={{ disabled: submitting }}
      footer={(
        <PermissionButton permission="order.create" type="primary" htmlType="submit" form={formId} loading={submitting} disabled={submitting || !configReady || choice.needsChoice}>
          {submitting ? "创建中…" : "创建订单"}
        </PermissionButton>
      )}
      ownDiscardCheck
      formProps={{
        scope: orderType,
        form,
        id: formId,
        disabled: submitting,
        onFinish: submit,
        ...(mobile && { scrollToFirstError: false }),
        onFinishFailed: ({ errorFields }) => {
          submitErrorVisible.current = true;
          setLoadError({ code: "FORM_VALIDATION", message: errorFields.length > 1 ? `请补齐必填项后再创建订单（${errorFields.length} 项需检查）` : "请补齐必填项后再创建订单" });
          if (errorFields.length) {
            // 先让错误分区展开再定位，避免按收起时的高度滚动到固定底栏下方。
            const token = session.current();
            requestAnimationFrame(() => {
              if (!session.isCurrent(token)) return;
              // 上传控件的 file input 不可见，定位到包含提示的整行。
              const row = document.getElementById(formId)?.querySelector(".ant-form-item-has-error:not(.ant-form-item-hidden)");
              row?.scrollIntoView?.({ block: "center" });
              if (!mobile) row?.querySelector<HTMLElement>('input:not([type="hidden"],[type="file"],:disabled),textarea:not(:disabled)')?.focus({ preventScroll: true });
            });
          }
        },
        onValuesChange: (changed) => {
          if (Object.keys(changed).some((key) => /^(dg_customer_|customer_|counterparty_|supplier_)/.test(key))) choice.clear();
          if ("game_account" in changed || "game_type" in changed) repurchaseSession.current = null;
          baseline.markChanged();
          if (submitErrorVisible.current) {
            submitErrorVisible.current = false;
            setLoadError(null);
          }
          const clear: Record<string, undefined> = {};
          if ("intermediary_type" in changed && !optionHasBehavior("INTERMEDIARY_TYPE", changed.intermediary_type, "COMPENSATION")) {
            clear.compensation_type = undefined;
          }
          if (Object.keys(clear).length) form.setFieldsValue(clear);
        },
        initialValues: {
          order_type: props.initialOrderType,
          ...(isRecovery
            ? { customer_role: "SELLER", counterparty_role: "PEER" }
            : {}),
        },
      }}
      renderContent={(registrationForm) => (
        <>
          <ErrorBanner error={loadError} onRetry={canRetryLookups ? () => void retryLookups() : undefined} retrying={lookupLoading} />
          <ParticipantChoice choice={choice} disabled={submitting} />
          {registrationForm}
        </>
      )}
    >
      <FieldConfigStatus scope={orderType} ready={configReady} error={configError} retry={retryConfig} />
      <FieldConfigContext.Provider value={config}>
        <CustomFieldSectionsProvider layouts={layouts}>
          <SectionLabelsContext.Provider value={labels}>
            {isRecovery ? <RecoveryAccountSection desktopCreate={desktopCreate} gameTypes={gameTypes} employees={employees} businessResponsibleLabel="回收操作人" showIntermediaryDelivery active={props.open} onDeliveryDefault={(name, value) => { baseline.addDefaults({ [name]: value }); }} accountExtras={<CustomFieldSection section="ACCOUNT_PRODUCT" testIdSuffix="account" />}>
              <RecoveryFeeSection headerSummary={desktopCreate} pools={pools} financeExtras={<CustomFieldSection section="FINANCE" testIdSuffix="finance" />} />
            </RecoveryAccountSection> : isTh ? <ThOrderSection desktopCreate={desktopCreate} pools={pools} gameTypes={gameTypes} employees={employees} onPartyInteraction={() => { baseline.markChanged(); choice.clear(); }} active={props.open} onDeliveryDefault={(name, value) => { baseline.addDefaults({ [name]: value }); }} /> : <DgOrderSection desktopCreate={desktopCreate} gameTypes={gameTypes} employees={employees} onPartyInteraction={() => { baseline.markChanged(); choice.clear(); }} />}
            {isRecovery ? <CustomerSection desktopCreate={desktopCreate} createPermission="order.create" onPartyInteraction={() => { baseline.markChanged(); choice.clear(); }} customerExtras={<CustomFieldSection section="PARTICIPANT" testIdSuffix="participant" />} /> : null}
            {config.business_proof_images?.is_active && !config.business_proof_images.is_custom &&
              <EvidenceImagesField key={orderType} name="business_proof_images" title="业务凭证" />}
            <CustomFieldSection section="EXTRA" testIdSuffix="extra" />
            <CustomFieldSections testIdSuffix="remaining" excludeSections={isDg
              ? ["ACCOUNT_PRODUCT", "BUSINESS", "DELIVER", "PARTICIPANT", "EXTRA"]
              : ["ACCOUNT_PRODUCT", "FINANCE", "PARTICIPANT", "EXTRA"]} />
          </SectionLabelsContext.Provider>
        </CustomFieldSectionsProvider>
      </FieldConfigContext.Provider>
    </BusinessRegistrationModal>
    {/* 确认框必须渲染在业务弹窗「外侧」（与它同级），不能作为其 children。
        嵌在 children 里时，主弹窗一旦 open=false，嵌套 Modal 的关闭渲染会被跳过：
        DOM 卡在可见状态，而 state 已是 false —— 之后点 X / 取消 都是幂等 setState，
        React 直接 bail out 不重渲染，表现为「弹窗看得见但怎么都关不掉」。 */}
    <CreateConfirmDialogs
      review={review} repurchasePrompt={repurchasePrompt} abandonConfirmOpen={abandonConfirmOpen}
      config={config} configReady={configReady} configError={configError} session={session} form={form}
      setReview={setReview} setRepurchasePrompt={setRepurchasePrompt} setAbandonConfirmOpen={setAbandonConfirmOpen}
      setLoadError={setLoadError} repurchaseSession={repurchaseSession} submitErrorVisible={submitErrorVisible}
      submit={submit} close={close}
    />
    </>
  );
}
