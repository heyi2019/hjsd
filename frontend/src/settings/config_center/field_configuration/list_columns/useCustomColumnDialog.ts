import { useCallback, useEffect, useMemo, useState } from "react";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import type { ListColumnConfig, ListCustomFieldOption, ListScopeConfig } from "@/shared/api/types/forms";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { appMessage } from "@/shared/ui/appFeedback";
import { distinguishFieldLabels } from "../../shared/fieldOptionLabels";

type SaveColumn = (write: (scope: string) => Promise<ListScopeConfig>, message: string) => Promise<boolean>;

export function useCustomColumnDialog(activeScope: string, revision: string | undefined, saveScope: SaveColumn) {
  const [addOpen, setAddOpen] = useState(false);
  const [bindingColumn, setBindingColumn] = useState<ListColumnConfig | null>(null);
  const [fieldOptions, setFieldOptions] = useState<ListCustomFieldOption[]>([]);
  const [addError, setAddError] = useState<NormalizedError | null>(null);
  const [fieldError, setFieldError] = useState<NormalizedError | null>(null);
  const [fieldsLoading, setFieldsLoading] = useState(false);
  const addSession = useRequestSession(`${addOpen}:${activeScope}`);
  const [selectedField, setSelectedField] = useState<string | undefined>();
  const [customLabel, setCustomLabel] = useState("");

  const loadFields = useCallback(() => {
    const token = addSession.start();
    setFieldsLoading(true);
    setFieldError(null);
    void listColumnsApi.customFields().then((items) => {
      if (addSession.isCurrent(token)) setFieldOptions(items);
    }).catch((err) => {
      if (addSession.isCurrent(token)) setFieldError(normalizeError(err));
    }).finally(() => {
      if (addSession.isCurrent(token)) setFieldsLoading(false);
    });
  }, [addSession]);

  useEffect(() => {
    if (addOpen) loadFields();
  }, [addOpen, loadFields]);

  /** 打开新增弹窗时才拉候选字段（全部启用中的表单自定义字段）。 */
  const openAdd = (column?: ListColumnConfig) => {
    setBindingColumn(column ?? null);
    setAddOpen(true);
    setSelectedField(undefined);
    setCustomLabel("");
    setFieldOptions([]);
    setAddError(null);
    setFieldError(null);
  };

  /** 候选字段按来源分组：表单作用域 + 「数据中已有值」（无字段定义的历史数据键）。 */
  const { groupedFieldOptions, fieldsByValue } = useMemo(() => {
    const eligible = fieldOptions.filter((item) => !bindingColumn || (
      item.field_key === bindingColumn.source_key && (!bindingColumn.field_type || item.field_type === bindingColumn.field_type)
    ));
    const fieldsByValue = new Map<string, ListCustomFieldOption>();
    const choices = distinguishFieldLabels(eligible.map((item) => {
      const value = JSON.stringify([item.scope, item.field_key]);
      if (!fieldsByValue.has(value)) fieldsByValue.set(value, item);
      const name = item.label.trim() || item.field_key;
      const origin = [item.source_label, `${item.row_count ?? 0} 行`].filter(Boolean).join(" ");
      return {
        value,
        fieldKey: item.field_key,
        label: item.data_only ? `${name}（${origin}）` : name,
        context: item.scope_label,
        groupKey: item.scope,
        groupLabel: item.data_only ? "数据中已有值（按原值展示）" : item.scope_label,
      };
    }));
    const groups = new Map<string, { label: string; options: Array<{ value: string; label: string }> }>();
    for (const { value, label, groupKey, groupLabel } of choices) {
      const group = groups.get(groupKey) ?? { label: groupLabel, options: [] };
      group.options.push({ value, label });
      groups.set(groupKey, group);
    }
    return { groupedFieldOptions: [...groups.values()], fieldsByValue };
  }, [fieldOptions, bindingColumn]);
  const selected = selectedField ? fieldsByValue.get(selectedField) : undefined;

  const submitAdd = async () => {
    if (!selectedField) {
      appMessage.info("请先选择一个字段");
      return;
    }
    const token = addSession.current();
    if (!selected) {
      setAddError({ message: "字段来源已变化，请重新选择" });
      return;
    }
    setAddError(null);
    try {
      const saved = await saveScope(
        (scope) => bindingColumn
          ? listColumnsApi.bindSource(scope, bindingColumn.key, selected.scope, revision)
          : listColumnsApi.addCustom(scope, selected.field_key, selected.scope, customLabel, revision),
        bindingColumn ? "字段来源已指定" : "自定义列已新增",
      );
      if (saved && addSession.isCurrent(token)) setAddOpen(false);
    } catch (err) {
      if (addSession.isCurrent(token)) setAddError(normalizeError(err));
    }
  };

  return {
    addOpen, addError, fieldError, fieldsLoading, selectedField, customLabel, bindingColumn,
    setAddOpen, setSelectedField, setCustomLabel, openAdd, submitAdd, loadFields,
    groupedFieldOptions, selectedOptionLabel: selected?.label,
  };
}
