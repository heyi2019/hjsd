import { useCallback, useEffect, useRef } from "react";

type ListRefreshOptions = {
  active: boolean;
  resetKey: string;
  page: number;
  setPage: (page: number) => void;
  loadList: () => Promise<void>;
  loadSummary: () => Promise<void>;
  listRequest: { invalidate: () => void };
  summaryRequest: { invalidate: () => void };
};

export function useCustomerListRefresh({
  active, resetKey, page, setPage, loadList, loadSummary, listRequest, summaryRequest,
}: ListRefreshOptions) {
  const latestLoad = useRef<() => Promise<void>>(async () => {});
  latestLoad.current = async () => {
    if (active) await Promise.all([loadList(), loadSummary()]);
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
    if (!active) return;
    void loadSummary();
    return summaryRequest.invalidate;
  }, [active, loadSummary, summaryRequest]);

  return load;
}
