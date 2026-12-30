import { useSettingsPagePreview } from "../shared/useSettingsListPreview";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorMessage } from "../../shared/api/client";
import { orderImportApi, type ImportHistory, type ImportHistoryFilters } from "../../shared/api/orderImport.api";
import { useFilterPagination } from "../../shared/hooks/useFilterPagination";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { assertPageResponse } from "@/shared/lib/lists/pageResponse";

/** 导入后回到最新批次，撤回后保留当前页。翻页与写入后刷新共用同一请求序列。 */
export function useOrderImportHistory(enabled: boolean, defaultSize: number) {
  const [filters, setFilters] = useState<ImportHistoryFilters>({});
  const filterKey = JSON.stringify(filters);
  const { page, pageSize, onPageChange, setPaging } = useFilterPagination(filterKey, defaultSize);
  const [history, setHistory] = useState<ImportHistory[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyError, setHistoryError] = useState("");
  const [historyUnavailable, setHistoryUnavailable] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(enabled);
  const { preview, remember } = useSettingsPagePreview<ImportHistory>(
    "imports", JSON.stringify([filterKey, page, pageSize]), enabled && historyLoading,
  );
  const request = useLatestRequest();
  const mounted = useMountedRef();
  const current = useRef({ enabled, page, pageSize, filters, filterKey });
  useLayoutEffect(() => {
    current.current = { enabled, page, pageSize, filters, filterKey };
    return request.invalidate;
  }, [enabled, page, pageSize, filters, filterKey, request]);

  const refreshHistory = useCallback(async (firstPage = false) => {
    const { enabled, page, pageSize, filters, filterKey } = current.current;
    if (!mounted.current || !enabled) return;
    const token = request.start();
    setHistoryLoading(true);
    if (firstPage && page !== 1) {
      setPaging({ filterKey, page: 1, pageSize });
      return;
    }
    try {
      const offset = (page - 1) * pageSize;
      const data = await orderImportApi.history({ ...filters, limit: pageSize, offset });
      if (!request.isCurrent(token)) return;
      const invalid = "导入记录数据不完整，请重新加载";
      assertPageResponse(data, invalid);
      if (data.limit !== pageSize || data.offset !== offset) throw new Error(invalid);
      const lastPage = Math.max(1, Math.ceil(data.total / pageSize));
      if (page > lastPage) {
        setPaging({ filterKey, page: lastPage, pageSize });
        return;
      }
      remember(JSON.stringify([filterKey, page, pageSize]), data.items, data.total);
      setHistory(data.items);
      setHistoryTotal(data.total);
      setHistoryError("");
      setHistoryUnavailable(false);
    } catch (cause) {
      if (!request.isCurrent(token)) return;
      setHistory([]);
      setHistoryTotal(0);
      setHistoryUnavailable(true);
      setHistoryError(errorMessage(cause));
    } finally {
      if (request.isCurrent(token)) setHistoryLoading(false);
    }
  }, [mounted, request, setPaging, remember]);

  useEffect(() => { if (enabled) void refreshHistory(); }, [enabled, page, pageSize, filters, refreshHistory]);

  function changeHistoryPage(nextPage: number, nextSize: number) {
    // 只翻页仍跟随后台偏好，主动选择每页条数才覆盖本次查看的默认值。
    if (nextSize === pageSize) setPaging((state) => ({ ...state, page: nextPage }));
    else onPageChange(nextPage, nextSize);
  }

  return {
    filters, setFilters, history: preview?.items ?? history, historyTotal: preview?.total ?? historyTotal,
    retainHistory: !!preview, historyPage: page, historyPageSize: pageSize, changeHistoryPage,
    historyError, setHistoryError, historyLoading, historyUnavailable, refreshHistory,
  };
}
