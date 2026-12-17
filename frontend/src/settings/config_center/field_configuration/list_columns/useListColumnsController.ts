/** 列表列配置面板的状态与交互逻辑（抽取自 ListColumnsPanel，保持行为逐字等价）。 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listColumnsApi } from "../../../../shared/api/orders-api/list-columns";
import type { ListColumnConfig, ListCustomFieldOption, ListScopeConfig, ListViewSettings } from "../../../../shared/api/types/forms";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { updateListColumnScope } from "../../../../shared/lib/listColumns";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { distinguishFieldLabels } from "../../shared/fieldOptionLabels";

export function useListColumnsController(mobile: boolean) {
  const [scopes, setScopes] = useState<ListScopeConfig[]>([]);
  const [activeScope, setActiveScope] = useState<string>("");
  const current = scopes.find((item) => item.code === activeScope);
  const rows = current?.columns ?? [];
  const revision = current?.revision;
  const [mutationError, setMutationError] = useState<NormalizedError | null>(null);
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);
  // 新增自定义列弹窗状态
  const [addOpen, setAddOpen] = useState(false);
  const [bindingColumn, setBindingColumn] = useState<ListColumnConfig | null>(null);
  const [fieldOptions, setFieldOptions] = useState<ListCustomFieldOption[]>([]);
  const [addError, setAddError] = useState<NormalizedError | null>(null);
  const [fieldError, setFieldError] = useState<NormalizedError | null>(null);
  const [fieldsLoading, setFieldsLoading] = useState(false);
  const addSession = useRequestSession(`${addOpen}:${activeScope}`);
  const [selectedField, setSelectedField] = useState<string | undefined>();
  const [customLabel, setCustomLabel] = useState("");
  /** 批量操作勾选：所有列（含身份列）均可勾选切换显示，与单行隐藏按钮同口径。 */
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  /** 拖拽排序：记录拖起行的列键，drop 到目标行时重排并整表提交。 */
  const dragKeyRef = useRef<string | null>(null);

  const applyScopes = useCallback((items: ListScopeConfig[], preferred?: string) => {
    setScopes(items);
    const target = items.some((item) => item.code === preferred) ? preferred! : items[0]?.code ?? "";
    setActiveScope(target);
  }, []);

  const setScopeRows = useCallback((code: string, columns: ListColumnConfig[]) => {
    setScopes((items) => items.map((item) => item.code === code ? { ...item, columns } : item));
  }, []);

  /** 仅更新响应所属的列表，并通知已挂载列表重排。 */
  const applySaved = useCallback((saved: ListScopeConfig) => {
    setScopes((items) => items.map((item) => (item.code === saved.code ? saved : item)));
    updateListColumnScope(saved);
  }, []);

  const load = useCallback(async () => {
    const items = await listColumnsApi.all();
    return mobile ? items.filter((item) => !item.desktop_only) : items;
  }, [mobile]);
  const { data: loadedScopes, loading, error: loadError, reload } = useSettingsResource(load);
  const error = mutationError ?? loadError;

  // 只在加载结果变化时重建快照；切换列表不应重新应用旧的服务端数据。
  const activeScopeRef = useRef(activeScope);
  activeScopeRef.current = activeScope;
  useEffect(() => {
    if (loadedScopes) applyScopes(loadedScopes, activeScopeRef.current || undefined);
  }, [applyScopes, loadedScopes]);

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

  const reloadPanel = useCallback(async () => {
    setMutationError(null);
    await reload();
  }, [reload]);

  const switchScope = (code: string) => {
    setAddOpen(false);
    setActiveScope(code);
    setSelectedRowKeys([]);
  };

  const saveScope = async (
    write: (scope: string) => Promise<ListScopeConfig>,
    successText: string,
    optimisticRows?: ListColumnConfig[],
  ) => {
    if (saveInFlight.current) return false;
    const scope = activeScope;
    const previous = rows;
    saveInFlight.current = true;
    setSaving(true);
    if (optimisticRows) setScopeRows(scope, optimisticRows);
    try {
      const saved = await write(scope);
      if (saved?.code !== scope || !Array.isArray(saved.columns)) {
        throw new Error("返回的列表配置与当前操作不符，请重新加载");
      }
      applySaved(saved);
      appMessage.success(successText);
      return true;
    } catch (err) {
      if (optimisticRows) setScopeRows(scope, previous);
      throw err;
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };

  /** 提交整表：顺序即数组顺序，sort_order 由后端按位置归一。 */
  const persist = async (next: ListColumnConfig[], successText: string) => {
    try {
      return await saveScope(
        (scope) => listColumnsApi.save(scope, next.map((column, index) => ({
          key: column.key,
          is_visible: column.is_visible,
          sort_order: index * 10,
          fixed: column.fixed ?? null,
        })), revision),
        successText,
        next,
      );
    } catch (err) {
      appMessage.error(normalizeError(err).message);
      return false;
    }
  };

  const toggle = (key: string, visible: boolean) =>
    persist(
      rows.map((column) => (column.key === key ? { ...column, is_visible: visible } : column)),
      visible ? "已设为显示" : "已隐藏该列",
    );

  const setFixed = (key: string, fixed: string) =>
    persist(
      rows.map((column) =>
        column.key === key
          ? { ...column, fixed: fixed === "none" ? null : (fixed as "left" | "right") }
          : column,
      ),
      fixed === "none" ? "已取消固定" : "已固定该列",
    );

  const moveTo = (from: number, target: number) => {
    if (from < 0 || target < 0 || from >= rows.length || target >= rows.length || from === target) return;
    const next = [...rows];
    const [moved] = next.splice(from, 1);
    next.splice(target, 0, moved);
    void persist(next, "顺序已更新");
  };

  const move = (index: number, offset: number) => moveTo(index, index + offset);

  const startDrag = (key: string) => { dragKeyRef.current = key; };
  const endDrag = () => { dragKeyRef.current = null; };
  const dropOn = (key: string) => {
    const from = dragKeyRef.current;
    endDrag();
    if (!from || from === key) return;
    const fromIndex = rows.findIndex((column) => column.key === from);
    const toIndex = rows.findIndex((column) => column.key === key);
    moveTo(fromIndex, toIndex);
  };

  /** 批量显示：一次整表提交，避免十几列逐列点。 */
  const showAll = () => {
    if (rows.every((column) => column.is_visible)) {
      appMessage.info("当前已是全部显示");
      return;
    }
    void persist(
      rows.map((column) => ({ ...column, is_visible: true })),
      "已显示全部列",
    );
  };

  /** 批量显示/隐藏所选列：一次整表提交；所有列（含身份列）均可批量切换，与单行操作同口径。 */
  const batchSetVisible = (visible: boolean) => {
    const targets = new Set(selectedRowKeys.map(String));
    if (!targets.size) return;
    void persist(
      rows.map((column) => (targets.has(column.key) ? { ...column, is_visible: visible } : column)),
      visible ? "已显示所选列" : "已隐藏所选列",
    ).then((saved) => {
      // 保存期间可能已切换列表，只清除本次提交的选择。
      if (saved) setSelectedRowKeys((current) => current === selectedRowKeys ? [] : current);
    });
  };

  /** 恢复默认：清空该列表显示配置，回到注册表顺序与全列可见（自定义列定义保留）。 */
  const saveView = async (view: ListViewSettings) => {
    setMutationError(null);
    try {
      return await saveScope((scope) => listColumnsApi.saveView(scope, view, revision), "列表偏好已保存");
    } catch (err) {
      if (activeScopeRef.current === activeScope) setMutationError(normalizeError(err));
      return false;
    }
  };

  const resetAll = async () => {
    await saveScope((scope) => listColumnsApi.reset(scope, revision), "已恢复默认列配置");
  };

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

  const submitAdd = async () => {
    if (!selectedField) {
      appMessage.info("请先选择一个字段");
      return;
    }
    const token = addSession.current();
    const selected = fieldOptions.find((item) => JSON.stringify([item.scope, item.field_key]) === selectedField);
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

  const removeCustom = async (key: string) => {
    try {
      await saveScope((scope) => listColumnsApi.removeCustom(scope, key, revision), "自定义列已删除");
    } catch (err) {
      appMessage.error(normalizeError(err).message);
    }
  };

  /** 候选字段按来源分组：表单作用域 + 「数据中已有值」（无字段定义的历史数据键）。 */
  const groupedFieldOptions = useMemo(() => {
    const eligible = fieldOptions.filter((item) => !bindingColumn || (
      item.field_key === bindingColumn.source_key && (!bindingColumn.field_type || item.field_type === bindingColumn.field_type)
    ));
    const choices = distinguishFieldLabels(eligible.map((item) => {
      const name = item.label.trim() || item.field_key;
      const origin = [item.source_label, `${item.row_count ?? 0} 行`].filter(Boolean).join(" ");
      return {
        value: JSON.stringify([item.scope, item.field_key]),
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
    return [...groups.values()];
  }, [fieldOptions, bindingColumn]);
  const selectedOptionLabel = fieldOptions.find((item) => JSON.stringify([item.scope, item.field_key]) === selectedField)?.label;


  return {
    scopes, activeScope, rows, error, loadError, saving, addOpen, addError, fieldError, fieldsLoading, selectedField, customLabel, bindingColumn,
    selectedRowKeys, setSelectedRowKeys, loading, startDrag, endDrag, dropOn,
    setAddOpen, setSelectedField, setCustomLabel,
    reloadPanel, switchScope, toggle, setFixed, move, showAll,
    batchSetVisible, saveView, resetAll, openAdd, submitAdd, removeCustom, loadFields,
    groupedFieldOptions, selectedOptionLabel,
  };
}
