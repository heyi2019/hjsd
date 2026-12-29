import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listColumnsApi } from "../../../../shared/api/orders-api/list-columns";
import type { ListColumnConfig, ListScopeConfig, ListViewSettings } from "../../../../shared/api/types/forms";
import { normalizeError } from "../../../../shared/api/client";
import { updateListColumnScope } from "@/shared/lib/lists/listColumns";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { columnPositions } from "./columnPositions";
import { useCustomColumnDialog } from "./useCustomColumnDialog";

export function useListColumnsController(mobile: boolean) {
  const [scopes, setScopes] = useState<ListScopeConfig[]>([]);
  const [activeScope, setActiveScope] = useState<string>("");
  const current = useMemo(() => scopes.find((item) => item.code === activeScope), [scopes, activeScope]);
  const rows = useMemo(() => current?.columns ?? [], [current?.columns]);
  const positions = useMemo(() => columnPositions(rows), [rows]);
  const revision = current?.revision;
  const [saving, setSaving] = useState(false);
  const [writeError, setWriteError] = useState<ReturnType<typeof normalizeError> | null>(null);
  const saveInFlight = useRef(false);
  /** 批量操作勾选：所有列（含身份列）均可勾选切换显示，与单行隐藏按钮同口径。 */
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [query, setQuery] = useState("");
  const [visibility, setVisibility] = useState("all");
  const term = query.trim().toLowerCase();
  const filtered = Boolean(term) || visibility !== "all";
  const matches = useMemo(() => !filtered ? rows : rows.filter(row =>
    (visibility === "all" || row.is_visible === (visibility === "visible")) &&
    (!term || [row.label, row.key, row.source_key].some(value => value?.toLowerCase().includes(term)))),
  [filtered, rows, term, visibility]);
  const filter = (text: string, status: string) => {
    endDrag();
    setSelectedRowKeys([]);
    setQuery(text);
    setVisibility(status);
  };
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

  // 只在加载结果变化时重建快照；切换列表不应重新应用旧的服务端数据。
  const activeScopeRef = useRef(activeScope);
  activeScopeRef.current = activeScope;
  useLayoutEffect(() => {
    if (loadedScopes) applyScopes(loadedScopes, activeScopeRef.current || undefined);
  }, [applyScopes, loadedScopes]);

  useLayoutEffect(() => {
    if (saving) return;
    const available = new Set(matches.map(row => row.key));
    setSelectedRowKeys(keys => keys.every(key => available.has(String(key))) ? keys : keys.filter(key => available.has(String(key))));
  }, [matches, saving]);

  const saveScope = async (
    write: (scope: string) => Promise<ListScopeConfig>,
    successText: string,
    optimisticRows?: ListColumnConfig[],
  ) => {
    if (saveInFlight.current) return false;
    const scope = activeScope;
    const previous = rows;
    saveInFlight.current = true;
    setWriteError(null);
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
      if (activeScopeRef.current === activeScope) setWriteError(normalizeError(err));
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
    if (filtered || from < 0 || target < 0 || from >= rows.length || target >= rows.length || from === target) return;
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
    const fromIndex = positions.get(from) ?? -1;
    const toIndex = positions.get(key) ?? -1;
    moveTo(fromIndex, toIndex);
  };

  /** 批量显示：一次整表提交，避免十几列逐列点。 */
  const showAll = () => {
    if (matches.every((column) => column.is_visible)) {
      appMessage.info(filtered ? "匹配列均已显示" : "当前已是全部显示");
      return;
    }
    const targets = new Set(matches.map(row => row.key));
    void persist(
      rows.map(column => targets.has(column.key) ? { ...column, is_visible: true } : column),
      filtered ? "已显示匹配列" : "已显示全部列",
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

  const custom = useCustomColumnDialog(activeScope, revision, saveScope);
  const switchScope = (code: string) => {
    custom.setAddOpen(false);
    filter("", "all");
    setWriteError(null);
    setActiveScope(code);
  };

  const saveView = (view: ListViewSettings) =>
    saveScope((scope) => listColumnsApi.saveView(scope, view, revision), "列表偏好已保存");

  /** 恢复默认：清空该列表显示配置，回到注册表顺序与全列可见（自定义列定义保留）。 */
  const resetAll = async () => {
    await saveScope((scope) => listColumnsApi.reset(scope, revision), "已恢复默认列配置");
  };

  const removeCustom = async (key: string) => {
    try {
      await saveScope((scope) => listColumnsApi.removeCustom(scope, key, revision), "自定义列已删除");
    } catch (err) {
      if (activeScopeRef.current === activeScope) setWriteError(normalizeError(err));
      appMessage.error(normalizeError(err).message);
    }
  };

  return {
    matches, filtered, query, visibility, filter, writeError,
    scopes, activeScope, currentScope: current, rows, positions, loadError, saving, custom,
    selectedRowKeys, setSelectedRowKeys, loading, startDrag, endDrag, dropOn,
    reloadPanel: reload, switchScope, toggle, setFixed, move, showAll,
    batchSetVisible, saveView, resetAll, openAdd: custom.openAdd, removeCustom,
  };
}
