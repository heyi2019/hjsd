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
  editingRevision?: string;
  form: FormInstance;
  needsOptions: boolean;
  managedOptionField: boolean;
  load: (scope: string) => Promise<void>;
  onSaved: () => void;
  setError: Dispatch<SetStateAction<NormalizedError | null>>;
};

/** 单个字段草稿的保存、防重与作用域切换保护。 */
export function useOrderFormFieldSave({ scope, editingId, editingRevision, form, needsOptions, managedOptionField, load, onSaved, setError }: FieldSaveOptions) {
  const session = useRequestSession(`${scope}:${editingId ?? "new"}`);
  const write = useAsyncAction();
  const addPreset = async (field_key: string, label: string) => {
    const token = session.current();
    await write.run(async () => {
      try {
        await orderFormFieldsApi.create({
          order_type_code: scope, field_key, field_type: "TEXT", label, required: false,
          section: field_key === "proof_images" && ["HS", "TH"].includes(scope)
            ? "FINANCE" : scope === "INSTDELIVER" ? "DELIVER" : "EXTRA",
        });
        if (!session.isCurrent(token)) return;
        setError(null);
        appMessage.success("已添加" + label + "，可在字段列表中设为必填");
        await load(scope);
      } catch (cause) {
        if (session.isCurrent(token)) setError(normalizeError(cause));
      }
    });
  };
  const submit = async (submitted: Record<string, unknown>) => {
    const token = session.current();
    await write.run(async () => {
      try {
        const values = { ...form.getFieldsValue(true), ...submitted };
        const condField = (values.cond_field as string | undefined) ?? undefined;
        const op = ((values.cond_op as string | undefined) ?? "eq") as "eq" | "ne" | "filled";
        const secondOp = (values.second_op ?? "filled") as "eq" | "ne" | "filled";
        const second = values.second_field ? {
          field: String(values.second_field), op: secondOp,
          values: secondOp === "filled" ? null : (values.second_values as string[] ?? []),
        } : undefined;
        const requiredWhen = condField
          ? { field: condField, op, ...(second ? { second, join: (values.condition_join ?? "all") as "all" | "any" } : {}), ...(values.hide_when_unmet ? { hide_when_unmet: true } : {}),
              ...(values.readonly_when_unmet ? { readonly_when_unmet: true } : {}), values: op === "filled" ? null : ((values.cond_values as string[] | undefined) ?? []) }
          : null;
        const required = condField ? false : Boolean(values.required);
        const rawOptions = needsOptions ? normalizeOptionItems(values.options, true) : [];
        if (needsOptions && !managedOptionField && rawOptions.length === 0) {
          throw new Error("选择型字段至少需要一个选项");
        }
        // 动态主数据字段的空选项表示不修改配置。
        const options = needsOptions && rawOptions.length ? rawOptions : undefined;
        const hint = String(values.input_hint ?? "").trim() || undefined;
        const confirm_on_create = values.confirm_on_create === true || undefined;
        const column_span = typeof values.column_span === "number" ? values.column_span : undefined;
        const max_length = values.field_type === "TEXT" && typeof values.max_length === "number" ? values.max_length : undefined;
        const copy_from = values.field_type === "TEXT" && values.copy_from ? String(values.copy_from) : undefined;
        const minimum = values.field_type === "NUMBER" && typeof values.minimum === "number" ? values.minimum : undefined;
        const maximum = values.field_type === "NUMBER" && typeof values.maximum === "number" ? values.maximum : undefined;
        if (minimum !== undefined && maximum !== undefined && minimum > maximum) throw new Error("最小值不能大于最大值");
        const common = {
          ...(["HS", "TH", "DG"].includes(scope) && ["confirm_on_create", "column_span", "input_hint", "minimum", "maximum", "max_length", "copy_from"].some((key) => values[key] !== undefined || form.isFieldTouched(key)) ? {
            input_rules: column_span || hint || minimum !== undefined || maximum !== undefined || max_length || copy_from || confirm_on_create ? { confirm_on_create, column_span, hint, minimum, maximum, max_length, copy_from } : null,
          } : {}),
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
          await orderFormFieldsApi.update(editingId, common, editingRevision);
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
  return { submit, addPreset, saving: write.pending, invalidate: session.invalidate };
}
