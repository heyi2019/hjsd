import { useCallback, useEffect, useRef } from "react";

type ListRefreshOptions = {
  active: boolean;
  resetKey: string;
  page: number;
  setPage: (page: number) => void;
  loadList: () => Promise<void>;
  listRequest: { invalidate: () => void };
} & (
  | { loadSummary: () => Promise<void>; summaryRequest: { invalidate: () => void } }
  | { loadSummary?: never; summaryRequest?: never }
);

export function useCustomerListRefresh({
  active, resetKey, page, setPage, loadList, loadSummary, listRequest, summaryRequest,
}: ListRefreshOptions) {
  const latestLoad = useRef<() => Promise<void>>(async () => {});
  latestLoad.current = async () => {
    if (!active) return;
    // 合作方列表自带统计，客户和线索另有独立汇总请求。
    if (loadSummary) await Promise.all([loadList(), loadSummary()]);
    else await loadList();
  };
  // 写操作完成时刷新当前筛选，而不是操作开始时的旧闭包。
  const load = useCallback(() => latestLoad.current(), []);

  const previousResetKey = useRef(resetKey);
  useEffect(() => {
    if (!active) return;
    if (previousResetKey.current !== resetKey) {
      previousResetKey.current = resetKey;
      if (page !== 1) {
        setPage(1);
        return;
      }
    }
    void loadList();
    return listRequest.invalidate;
  }, [active, loadList, page, resetKey, listRequest, setPage]);
  useEffect(() => {
    if (!active || !loadSummary) return;
    void loadSummary();
    return summaryRequest.invalidate;
  }, [active, loadSummary, summaryRequest]);

  return load;
}
