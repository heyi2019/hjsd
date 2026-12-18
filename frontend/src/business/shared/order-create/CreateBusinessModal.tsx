import { appMessage } from "../../../shared/ui/appFeedback";
/** 业务创建弹窗：所有入口都明确指定业务类型，账号信息只在订单快照或库存关联中出现。 */
import { FileAddOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Form } from "antd";
import dayjs from "dayjs";
import { ParticipantChoice, useParticipantChoice } from "../../../shared/forms/ParticipantChoice";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import { useEffect, useRef, useState } from "react";
import { useOrderFormConfig, useOrderFormSectionLabels, FieldConfigContext, SectionLabelsContext, FieldConfigStatus, type FieldConfigMap } from "../../../shared/forms/configurable-field/context";
import { CustomFieldSection, CustomFieldSections, CustomFieldSectionsProvider } from "../../../shared/forms/configurable-field/custom-fields";
import { orderFormFieldsApi } from "../../../shared/api/orders-api/order-form-fields";
import { useScopedReference } from "../../../shared/reload/useScopedReference";
import type { SectionLayout } from "../../../shared/api/types/forms";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { normalizeError } from "../../../shared/api/client";
import type { BusinessOrderType } from "../../../shared/api/types/orders";
import { BusinessRegistrationModal, ConfirmDialog, ErrorBanner, PermissionButton } from "../../../shared/ui";
import { H5FormCardsContext } from "../../../shared/ui/modals/BusinessRegistrationForm";
import { RecoveryAccountSection } from "./recovery/RecoveryAccountSection";
import { EvidenceImagesField } from "../forms/EvidenceImagesField";
import { CustomerSection } from "../forms/CustomerSection";
import { RecoveryFeeSection } from "./recovery/RecoveryFeeSection";
import { ThOrderSection } from "./th/ThOrderSection";
import { DgOrderSection } from "./dg/DgOrderSection";
import "../forms/OrderRegistration.css";
import "./CreateBusinessModal.css";
import "@h5/business/shared/order-create/H5CreateBusinessModal.css";
import { buildCreateOrderPayload, splitFormExtra } from "./create/submit-helpers";
import { useCreateBusinessLookups } from "./create/useCreateBusinessLookups";
import { useCreateDraftBaseline } from "./create/useCreateDraftBaseline";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { optionHasBehavior } from "../../../shared/lib/optionSets";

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
  const recoveryCards = useH5Viewport(isRecovery);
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
  const [repurchasePrompt, setRepurchasePrompt] = useState<{ values: Record<string, unknown>; payload: Parameters<typeof ordersApi.create>[0]; config: FieldConfigMap; gameAccount: string } | null>(null);
  const [review, setReview] = useState<{ lines: string[]; token: number; config: FieldConfigMap; values: Record<string, unknown> } | null>(null);
  const [abandonConfirmOpen, setAbandonConfirmOpen] = useState(false);
  const baseline = useCreateDraftBaseline();
  const formId = "business-order-form";
  // 弹窗打开时按业务类型读取字段配置。
  const { config, ready: configReady, error: configError, retry: retryConfig } = useOrderFormConfig(orderType);
  const { labels } = useOrderFormSectionLabels(orderType);
  const { data: layouts } = useScopedReference<Record<string, SectionLayout> | undefined>(
    "formSections", props.open ? orderType : undefined, orderFormFieldsApi.listSectionLayouts, undefined,
  );
  // 关闭弹窗即清空表单：antd Form 默认 preserve=true，destroyOnHidden 只销毁 DOM 不丢表单实例值，
  // 仅成功路径显式 resetFields；取消/点遮罩关闭会残留上次输入，故在 open 变 false 时统一 reset。
  useEffect(() => {
    if (!props.open) {
      setReview(null);
      form.resetFields();
      setLoadError(null);
      setRepurchasePrompt(null);
      setAbandonConfirmOpen(false);
      submitErrorVisible.current = false;
      baseline.reset();
    }
  }, [props.open, form, setLoadError]);

  useEffect(() => {
    if (!props.open || !orderType) return;
    const firstInitialization = !baseline.formInitialized.current;
    const defaults: Record<string, unknown> = firstInitialization ? { order_type: orderType } : {};
    if (firstInitialization && isRecovery) {
      defaults.customer_role = "SELLER";
      defaults.counterparty_role = "PEER";
    }
    if (configReady) {
      const extra: Record<string, string | string[]> = {};
      for (const field of Object.values(config)) {
        if (!field.is_active || !field.is_custom || !["SELECT", "MULTI_SELECT"].includes(field.field_type)) continue;
        const path = ["form_extra", field.field_key];
        const option = field.options?.find((item) => item.is_default && !item.disabled);
        if (!option || form.isFieldTouched(path) || form.getFieldValue(path) != null) continue;
        extra[field.field_key] = field.field_type === "MULTI_SELECT" ? [option.value] : option.value;
      }
      if (Object.keys(extra).length) defaults.form_extra = extra;
    }
    const defaultGameType = gameTypes.find((item) => item.is_default)?.value;
    const gameTypeField = "game_type";
    if (defaultGameType && form.getFieldValue(gameTypeField) == null) {
      defaults[gameTypeField] = defaultGameType;
    }
    if (!baseline.poolInitialized.current && pools.length) {
      baseline.poolInitialized.current = true;
      const defaultPool = pools.find((pool) => pool.status === "ACTIVE" && pool.is_default);
      if ((isRecovery || isTh) && defaultPool && !form.isFieldTouched("payment_pool_id") && form.getFieldValue("payment_pool_id") == null) defaults.payment_pool_id = defaultPool.id;
    }
    form.setFieldsValue(defaults);
    if (firstInitialization) {
      // 只在打开时建立基线；异步选项返回不能把用户的输入视作初始值。
      baseline.initialize(form.getFieldsValue(true));
    } else if (defaults.form_extra || defaults[gameTypeField] !== undefined || defaults.payment_pool_id !== undefined) {
      baseline.addDefaults(defaults);
    }
  }, [form, configReady, config, gameTypes, pools, isRecovery, isTh, orderType, props.open]);

  const submit = async (values: Record<string, unknown>, confirmedPayload?: Parameters<typeof ordersApi.create>[0], reviewed = false) => {
    if (!configReady || choice.needsChoice) return;
    const prefix = isTh ? "supplier_" : isDg ? "dg_customer_" : "customer_";
    const nicknameField = `${prefix}nickname`;
    const contactFields = isDg
      ? ["dg_customer_contact", "dg_customer_phone", "dg_customer_wechat", "dg_customer_qq"]
      : [`${prefix}contact_name`, `${prefix}phone`, `${prefix}wechat`, `${prefix}qq`];
    if (!String(!isTh ? (values.customer_mode === "new" ? (values.customer_input as { display_name?: string } | undefined)?.display_name : values.customer_selected_name) : values[nicknameField] ?? "").trim() && contactFields.some((key) => String(values[key] ?? "").trim())) {
      const message = `已填写联系方式，请补充${isTh ? "供货方" : "客户"}昵称`;
      submitErrorVisible.current = true;
      form.setFields([{ name: nicknameField, errors: [message] }]);
      setLoadError({ code: "FORM_VALIDATION", message });
      return;
    }
    const submittedSession = session.current();
    if (!reviewed && !confirmedPayload) {
      const { orderFormExtra, accountExtraValues } = splitFormExtra(values, config);
      const extra = { ...orderFormExtra, ...accountExtraValues };
      const lines = Object.values(config).filter(field => field.is_custom && field.is_active
        && field.input_rules?.confirm_on_create && Object.prototype.hasOwnProperty.call(extra, field.field_key)).map(field => {
        const value = extra[field.field_key];
        const display = (item: unknown) => field.options?.find(option => option.value === item)?.label ?? String(item);
        return field.label + "：" + (Array.isArray(value) ? value.map(display).join("、") : display(value));
      });
      if (lines.length) {
        setReview({ lines, token: submittedSession, values, config });
        return;
      }
    }
    await write.run(async () => {
      if (submitErrorVisible.current) {
        submitErrorVisible.current = false;
        setLoadError(null);
      }
      let payload = confirmedPayload;
      try {
        // 判重已后移到后端（POST /orders）：未售出重复由后端返回 INVENTORY_ACCOUNT_IN_STOCK
        // 并在 game_account 字段上提示；已售出重复返回 REPURCHASE_CONFIRM_REQUIRED，
        // 由确认弹窗决定是否按复购回流继续。前端不再拉库存台账自行比对。
        const { key, startedAt } = draft.get(submittedSession);
        if (!payload) {
          payload = buildCreateOrderPayload(values, config, orderType, dayjs(startedAt).format("YYYY-MM-DD"));
        }
        if (repurchaseSession.current === submittedSession) payload.confirm_repurchase = true;
        const participant = payload.customer_input ?? payload.counterparty_input;
        if (participant && choice.decision) participant.resolution = choice.decision;
        const created = await ordersApi.create(payload, key);
        const success = isDg ? "代挂订单已创建，获客信息已保存" : "订单已创建";
        const message = session.isCurrent(submittedSession) ? success : `${MODAL_TITLES[orderType]}：${success}`;
        appMessage.success(created?.order_no ? {
          content: <>{message} · {created.order_no}　<a href={`#/business/ledger?keyword=${encodeURIComponent(created.order_no)}`}>查看订单</a></>,
          duration: 8,
        } : message);
        if (session.isCurrent(submittedSession)) {
          close();
          form.resetFields();
        }
        void Promise.resolve().then(() => props.onCreated())
          .catch(() => appMessage.warning("订单已创建，但刷新失败，请手动刷新"));
      } catch (error) {
        const normalized = normalizeError(error);
        if (!session.isCurrent(submittedSession)) {
          appMessage.error(`${MODAL_TITLES[orderType]}：${normalized.message}`);
          return;
        }
        if (choice.handleError(normalized, payload?.customer_input ?? payload?.counterparty_input)) {
          setLoadError(null);
          return;
        }
        if (normalized.code === "INVENTORY_ACCOUNT_IN_STOCK") {
          // 未售出重复属硬阻止：字段标红 + 页面级提示，不提供复购确认入口。
          submitErrorVisible.current = true;
          form.setFields([{ name: "game_account", errors: [normalized.message] }]);
          setLoadError(normalized);
          return;
        }
        if (normalized.code === "REPURCHASE_CONFIRM_REQUIRED") {
          submitErrorVisible.current = true;
          form.setFields([{ name: "game_account", errors: [normalized.message] }]);
          if (payload) setRepurchasePrompt({ values, payload, config, gameAccount: String(values.game_account ?? "").trim() });
          return;
        }
        submitErrorVisible.current = true;
        setLoadError(normalized);
      }
    });
  };

  const close = () => {
    session.invalidate();
    setRepurchasePrompt(null);
    setAbandonConfirmOpen(false);
    props.onClose();
  };

  const requestClose = () => {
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

  return (
    <>
    <BusinessRegistrationModal
      h5Card h5Create
      title={modalTitle}
      desktopPresentation={{ icon: <FileAddOutlined aria-hidden />, hint: "创建前请核对订单信息", addCancel: true }}
      wrapClassName={`order-create-modal order-registration-modal${recoveryCards ? " h5-recovery-cards" : ""}`}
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
        ...(recoveryCards && { scrollToFirstError: false }),
        onFinishFailed: ({ errorFields }) => {
          submitErrorVisible.current = true;
          setLoadError({ code: "FORM_VALIDATION", message: "请补齐必填项后再创建订单" });
          if (recoveryCards && errorFields.length) {
            // 先让错误分区展开再定位，避免按收起时的高度滚动到固定底栏下方。
            const token = session.current();
            requestAnimationFrame(() => {
              if (!session.isCurrent(token)) return;
              // 上传控件的 file input 不可见，定位到包含提示的整行。
              const row = document.getElementById(formId)?.querySelector(".ant-form-item-has-error:not(.ant-form-item-hidden)");
              row?.scrollIntoView?.({ block: "center" });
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
          <H5FormCardsContext.Provider value={recoveryCards}>{registrationForm}</H5FormCardsContext.Provider>
        </>
      )}
    >
      <FieldConfigStatus scope={orderType} ready={configReady} error={configError} retry={retryConfig} />
      <FieldConfigContext.Provider value={config}>
        <CustomFieldSectionsProvider layouts={layouts}>
          <SectionLabelsContext.Provider value={labels}>
            {isRecovery ? <RecoveryAccountSection gameTypes={gameTypes} employees={employees} businessResponsibleLabel="回收操作人" showIntermediaryDelivery active={props.open} onDeliveryDefault={(name, value) => { baseline.addDefaults({ [name]: value }); }} accountExtras={<CustomFieldSection section="ACCOUNT_PRODUCT" testIdSuffix="account" />}>
              <RecoveryFeeSection pools={pools} financeExtras={<CustomFieldSection section="FINANCE" testIdSuffix="finance" />} />
            </RecoveryAccountSection> : isTh ? <ThOrderSection pools={pools} gameTypes={gameTypes} employees={employees} onPartyInteraction={() => { baseline.markChanged(); choice.clear(); }} active={props.open} onDeliveryDefault={(name, value) => { baseline.addDefaults({ [name]: value }); }} /> : <DgOrderSection gameTypes={gameTypes} employees={employees} onPartyInteraction={() => { baseline.markChanged(); choice.clear(); }} />}
            {isRecovery ? <CustomerSection createPermission="order.create" onPartyInteraction={() => { baseline.markChanged(); choice.clear(); }} customerExtras={<CustomFieldSection section="PARTICIPANT" testIdSuffix="participant" />} /> : null}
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
    <ConfirmDialog
      open={Boolean(review && session.isCurrent(review.token))}
      title="请复核建单信息"
      description={review?.lines.map((line, index) => <div key={index}>{line}</div>)}
      okText="确认建单"
      cancelText="返回修改"
      onCancel={() => setReview(null)}
      onConfirm={async () => {
        setReview(null);
        if (!review || !session.isCurrent(review.token)) return;
        if (!configReady || review.config !== config) {
          setLoadError({ code: "FORM_VALIDATION", message: "字段配置已更新，请检查后重新提交" });
          return;
        }
        await submit(review.values, undefined, true);
      }}
    />
    <ConfirmDialog
      open={Boolean(repurchasePrompt)}
      title="检测到重复游戏账号"
      description={<><div>{`历史账号「${repurchasePrompt?.gameAccount ?? ""}」已售出，可作为复购回流重新入库。请确认是否继续建单。`}</div>{!configReady ? <div>{configError ? "字段配置加载失败，请返回后重试。" : "字段配置正在加载，请稍后确认。"}</div> : null}</>}
      okText="是，继续建单"
      cancelText="否，返回修改"
      onConfirm={async () => {
        const prompt = repurchasePrompt;
        if (!prompt || !configReady) return;
        form.setFields([{ name: "game_account", errors: [] }]);
        const sortedConfig = (value: FieldConfigMap) => Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
        if (JSON.stringify(sortedConfig(config)) !== JSON.stringify(sortedConfig(prompt.config))) {
          setRepurchasePrompt(null);
          submitErrorVisible.current = true;
          setLoadError({ code: "FORM_VALIDATION", message: "字段配置已更新，请检查后重新提交" });
          return;
        }
        setLoadError(null);
        setRepurchasePrompt(null);
        repurchaseSession.current = session.current();
        await submit(prompt.values, { ...prompt.payload, confirm_repurchase: true });
      }}
      onCancel={() => setRepurchasePrompt(null)}
    />
    <ConfirmDialog
      open={abandonConfirmOpen}
      title="放弃未保存的建单内容？"
      description="选择「放弃」将关闭表单，本次填写的内容不会保存。"
      okText="放弃"
      cancelText="继续编辑"
      danger
      onConfirm={async () => { setAbandonConfirmOpen(false); close(); }}
      onCancel={() => setAbandonConfirmOpen(false)}
    />
    </>
  );
}
