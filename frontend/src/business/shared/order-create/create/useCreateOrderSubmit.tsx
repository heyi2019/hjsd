/** 业务建单提交流程（拆分自 CreateBusinessModal）：表单校验、复核确认、幂等提交与错误分流。 */
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { appMessage } from "../../../../shared/ui/appFeedback";
import type { FormInstance } from "antd";
import dayjs from "dayjs";
import type { FieldConfigMap } from "../../../../shared/forms/configurable-field/context";
import { useParticipantChoice } from "../../../../shared/forms/ParticipantChoice";
import { useIdempotencyDraft } from "../../../../shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import { useAsyncAction } from "../../../../shared/hooks/useAsyncAction";
import { ordersApi } from "../../../../shared/api/orders-api/orders";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import type { BusinessOrderType } from "../../../../shared/api/types/orders";
import { buildCreateOrderPayload, splitFormExtra } from "./submit-helpers";

export type ReviewState = {
  lines: string[];
  token: number;
  config: FieldConfigMap;
  values: Record<string, unknown>;
};
export type RepurchaseState = {
  values: Record<string, unknown>;
  payload: Parameters<typeof ordersApi.create>[0];
  config: FieldConfigMap;
  gameAccount: string;
};

export function useCreateOrderSubmit({
  form, config, configReady, choice, session, draft, write, orderType, isTh, isDg,
  modalTitle, setLoadError, setReview, setRepurchasePrompt,
  repurchaseSession, submitErrorVisible, close, onCreated,
}: {
  form: FormInstance;
  config: FieldConfigMap;
  configReady: boolean;
  choice: ReturnType<typeof useParticipantChoice>;
  session: ReturnType<typeof useRequestSession>;
  draft: ReturnType<typeof useIdempotencyDraft>;
  write: ReturnType<typeof useAsyncAction>;
  orderType: BusinessOrderType;
  isTh: boolean;
  isDg: boolean;
  modalTitle: string;
  setLoadError: Dispatch<SetStateAction<NormalizedError | null>>;
  setReview: Dispatch<SetStateAction<ReviewState | null>>;
  setRepurchasePrompt: Dispatch<SetStateAction<RepurchaseState | null>>;
  repurchaseSession: MutableRefObject<number | null>;
  submitErrorVisible: MutableRefObject<boolean>;
  close: () => void;
  onCreated: () => void | Promise<void>;
}) {
  return useCallback(async (
    values: Record<string, unknown>,
    confirmedPayload?: Parameters<typeof ordersApi.create>[0],
    reviewed = false,
  ) => {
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
        const message = session.isCurrent(submittedSession) ? success : `${modalTitle}：${success}`;
        appMessage.success(created?.order_no ? {
          content: <>{message} · {created.order_no}　<a href={`#/business/ledger?keyword=${encodeURIComponent(created.order_no)}`}>查看订单</a></>,
          duration: 8,
        } : message);
        if (session.isCurrent(submittedSession)) {
          close();
          form.resetFields();
        }
        void Promise.resolve().then(() => onCreated())
          .catch(() => appMessage.warning("订单已创建，但刷新失败，请手动刷新"));
      } catch (error) {
        const normalized = normalizeError(error);
        if (!session.isCurrent(submittedSession)) {
          appMessage.error(`${modalTitle}：${normalized.message}`);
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
  }, [configReady, choice, isTh, isDg, submitErrorVisible, form, setLoadError, session, setReview, config, write, draft, orderType, repurchaseSession, close, onCreated, modalTitle, setRepurchasePrompt]);
}
