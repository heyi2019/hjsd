/** 建单弹窗的表单默认值与关闭清空逻辑（拆分自 CreateBusinessModal）。 */
import { useEffect, type MutableRefObject } from "react";
import type { FormInstance } from "antd";
import type { FieldConfigMap } from "../../../../shared/forms/configurable-field/context";
import type { NormalizedError } from "../../../../shared/api/client";
import type { useCreateDraftBaseline } from "./useCreateDraftBaseline";

type Baseline = ReturnType<typeof useCreateDraftBaseline>;

export function useCreateFormDefaults({
  open, orderType, form, config, configReady, gameTypes, pools,
  isRecovery, isTh, baseline, setLoadError, submitErrorVisible,
  onClosed,
}: {
  open: boolean;
  orderType: string;
  form: FormInstance;
  config: FieldConfigMap;
  configReady: boolean;
  gameTypes: Array<{ value: string; is_default?: boolean }>;
  pools: Array<{ id: number; status: string; is_default?: boolean }>;
  isRecovery: boolean;
  isTh: boolean;
  baseline: Baseline;
  setLoadError: (error: NormalizedError | null) => void;
  submitErrorVisible: MutableRefObject<boolean>;
  onClosed: () => void;
}) {
  // 关闭弹窗即清空表单：antd Form 默认 preserve=true，destroyOnHidden 只销毁 DOM 不丢表单实例值，
  // 仅成功路径显式 resetFields；取消/点遮罩关闭会残留上次输入，故在 open 变 false 时统一 reset。
  useEffect(() => {
    if (!open) {
      onClosed();
      form.resetFields();
      setLoadError(null);
      submitErrorVisible.current = false;
      baseline.reset();
    }
  }, [open, form, setLoadError, baseline, submitErrorVisible, onClosed]);

  useEffect(() => {
    if (!open || !orderType) return;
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
  }, [open, orderType, form, config, configReady, gameTypes, pools, isRecovery, isTh, baseline]);
}
