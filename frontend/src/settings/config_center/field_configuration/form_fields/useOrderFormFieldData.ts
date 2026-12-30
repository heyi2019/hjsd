import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMountedRef } from "@/shared/hooks/useMountedRef";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import type { OrderFormField } from "@/shared/api/types/forms";
import { normalizeError } from "@/shared/api/client";

export function useOrderFormFieldData(initialScope = "HS") {
  const [activeType, setActiveType] = useState(initialScope);
  const [rows, setRows] = useState<OrderFormField[]>([]);
  const [rowsLoading, setRowsLoading] = useState(true);
  const [rowsError, setRowsError] = useState<{ message: string; code?: string } | null>(null);
  const rowsReadyRef = useRef(false);
  const rowsReady = !rowsLoading && !rowsError;
  const [sectionFilter, setSectionFilter] = useState<string>("ALL");
  const [activeFilter, setActiveFilter] = useState<string>("ALL");
  const mountedRef = useMountedRef();
  const activeTypeRef = useRef(activeType);
  activeTypeRef.current = activeType;
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [query, setQuery] = useState("");
  const keyword = query.trim().toLowerCase();
  const filtered = Boolean(keyword) || sectionFilter !== "ALL" || activeFilter !== "ALL";
  const resetFilters = () => {
    setQuery("");
    setSectionFilter("ALL");
    setActiveFilter("ALL");
  };
  const matches = useCallback((row: OrderFormField) =>
      (!keyword || row.label.toLowerCase().includes(keyword) || row.field_key.toLowerCase().includes(keyword)) &&
      (sectionFilter === "ALL" || (row.section ?? "EXTRA") === sectionFilter) &&
      (activeFilter === "ALL" || (activeFilter === "ACTIVE" ? row.is_active : !row.is_active)),
    [keyword, sectionFilter, activeFilter]);
  // 缓存仅用于首帧展示。编辑和保存仍等当前类型的请求完成。
  const preview = rowsLoading && !rowsError ? orderFormFieldsApi.peekList(activeType) : undefined;
  const displayed = preview ?? rows;
  const visibleRows = useMemo(() => filtered ? displayed.filter(matches) : displayed, [displayed, filtered, matches]);
  // 切换业务类型会重新触发 load / loadSectionLabels；各自用独立请求序号丢弃过期
  // 响应，避免旧类型的数据后到覆盖新类型的字段与板块标题。
  const loadSeqRef = useLatestRequest();
  const load = useCallback(async (code: string) => {
    if (!mountedRef.current || activeTypeRef.current !== code) return;
    const seq = loadSeqRef.start();
    rowsReadyRef.current = false;
    setRowsLoading(true);
    try {
      const rows = await orderFormFieldsApi.list(code, true);
      if (!loadSeqRef.isCurrent(seq) || activeTypeRef.current !== code) return;
      if (!Array.isArray(rows)) throw new Error("字段配置数据不完整，请重新加载");
      setRows(rows);
      setRowsError(null);
      setError(null);
      rowsReadyRef.current = true;
    } catch (err) {
      if (loadSeqRef.isCurrent(seq) && activeTypeRef.current === code) setRowsError(normalizeError(err));
    } finally {
      if (mountedRef.current && loadSeqRef.isCurrent(seq) && activeTypeRef.current === code) setRowsLoading(false);
    }
  }, [mountedRef, loadSeqRef]);

  useEffect(() => {
    void load(activeType);
  }, [activeType, load]);

  const switchScope = (code: string) => {
    activeTypeRef.current = code;
    rowsReadyRef.current = false;
    setRows([]);
    setRowsLoading(true);
    setRowsError(null);
    setError(null);
    setActiveType(code);
    resetFilters();
  };

  return { matches, query, setQuery, filtered, resetFilters, activeType, activeTypeRef, mountedRef, rows, setRows, visibleRows, hasPreview: preview !== undefined, rowsLoading, rowsReady,
    rowsReadyRef, rowsError, error, setError, load, switchScope, sectionFilter, setSectionFilter,
    activeFilter, setActiveFilter };
}

export type FieldData = ReturnType<typeof useOrderFormFieldData>;
