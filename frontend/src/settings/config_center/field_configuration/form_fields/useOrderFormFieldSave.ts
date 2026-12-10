import type { FormInstance } from "antd";
import type { Dispatch, SetStateAction } from "react";
import { orderFormFieldsApi } from "../../../../shared/api/orders-api/order-form-fields";
import type { OrderFormField } from "../../../../shared/api/types/forms";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useAsyncAction } from "../../../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { normalizeOptionItems } from "./OrderFormFieldsPanel.fragments";

type FieldSaveOptions = {
  scope: string;
  editingId: number | null;
  form: FormInstance;
  needsOptions: boolean;
  managedOptionField: boolean;
  load: (scope: string) => Promise<void>;
  onSaved: () => void;
  setError: Dispatch<SetStateAction<NormalizedError | null>>;
};

/** 单个字段草稿的保存、防重与作用域切换保护。 */
export function useOrderFormFieldSave({ scope, editingId, form, needsOptions, managedOptionField, load, onSaved, setError }: FieldSaveOptions) {
  const session = useRequestSession(`${scope}:${editingId ?? "new"}`);
  const write = useAsyncAction();
  const submit = async (submitted: Record<string, unknown>) => {
    const token = session.current();
    await write.run(async () => {
      try {
        const values = { ...form.getFieldsValue(true), ...submitted };
        const condField = (values.cond_field as string | undefined) ?? undefined;
        const op = ((values.cond_op as string | undefined) ?? "eq") as "eq" | "ne" | "filled";
        const requiredWhen = condField
          ? { field: condField, op, values: op === "filled" ? null : ((values.cond_values as string[] | undefined) ?? []) }
          : null;
        const required = condField ? false : Boolean(values.required);
        const rawOptions = needsOptions ? normalizeOptionItems(values.options, true) : [];
        if (needsOptions && !managedOptionField && rawOptions.length === 0) {
          throw new Error("选择型字段至少需要一个选项");
        }
        // 动态主数据字段的空选项表示不修改配置。
        const options = needsOptions && rawOptions.length ? rawOptions : undefined;
        const common = {
          label: values.label as string,
          options,
          required,
          required_when: requiredWhen,
          sort_order: Number(values.sort_order ?? 0),
          section: values.section as OrderFormField["section"],
          flow_direction: values.flow_direction as OrderFormField["flow_direction"],
          override_allowed: values.override_allowed as boolean | undefined,
        };
        if (editingId === null) {
          await orderFormFieldsApi.create({
            order_type_code: scope,
            field_key: values.field_key as string,
            field_type: (values.field_type as string) ?? "TEXT",
            ...common,
          });
        } else {
          await orderFormFieldsApi.update(editingId, common);
        }
        const successMessage = editingId === null ? "字段已创建" : "字段已更新";
        if (!session.isCurrent(token)) {
          appMessage.success(`原表单：${successMessage}`);
          await load(scope);
          return;
        }
        appMessage.success(successMessage);
        setError(null);
        onSaved();
        await load(scope);
      } catch (cause) {
        const error = normalizeError(cause);
        if (session.isCurrent(token)) setError(error);
        else appMessage.error(`原表单字段保存失败：${error.message}`);
      }
    });
  };
  return { submit, saving: write.pending, invalidate: session.invalidate };
}
