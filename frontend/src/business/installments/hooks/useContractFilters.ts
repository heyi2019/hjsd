import { useBusinessSearch } from "@/business/shared/businessSearch";
import { useEffect, useState } from "react";
import type { Dayjs } from "dayjs";

export function useContractFilters(initialStatus: string | undefined, contractType: string, active: boolean) {
  const [dateRange, setDateRange] = useState<[Dayjs, Dayjs] | null>(null);
  const { keyword, setKeyword, shared, exactContract } = useBusinessSearch();
  const instNo = exactContract ? keyword : undefined;
  const [searchText, setSearchText] = useState(keyword);
  useEffect(() => {
    if (shared) setSearchText(keyword);
  }, [keyword, shared]);
  const [status, setStatus] = useState(initialStatus);
  const [appliedStatus, setAppliedStatus] = useState(initialStatus);
  const [appliedInstNo, setAppliedInstNo] = useState(instNo);
  useEffect(() => {
    if (appliedStatus === initialStatus && appliedInstNo === instNo) return;
    setAppliedInstNo(instNo);
    // 用户从精确定位改为普通搜索时，只取消合约号精确匹配。
    if (appliedStatus === initialStatus && instNo === undefined) return;
    setStatus(initialStatus);
    if (initialStatus !== undefined) {
      setDateRange(null);
      if (!shared) {
        setSearchText("");
        setKeyword("");
      }
    }
    setAppliedStatus(initialStatus);
  }, [initialStatus, instNo, appliedStatus, appliedInstNo]);
  function clearFilters() {
    setStatus(undefined);
    setDateRange(null);
    setSearchText("");
    setKeyword("");
  }
  const query = {
    // 消息深链使用 filters=all 和合约号，兼容历史提号、代挂合约。
    contractType: initialStatus === "" && keyword ? undefined : contractType,
    // 工作台切入逾期合约时，等入口状态与日期同时就绪再查列表和合计。
    active: active && appliedStatus === initialStatus && appliedInstNo === instNo,
    status,
    keyword: exactContract ? undefined : keyword,
    instNo,
    dateRange: dateRange ? [dateRange[0].format("YYYY-MM-DD"), dateRange[1].format("YYYY-MM-DD")] as [string, string] : null,
  };
  return { query, dateRange, setDateRange, status, setStatus, keyword, setKeyword, searchText, setSearchText, clearFilters };
}
