import { useCallback, useEffect, useState } from "react";

/** 筛选变化时立即按第一页查询，保留用户选择的每页条数。 */
export function useFilterPagination(filterKey: string) {
  const [paging, setPaging] = useState({ filterKey, page: 1, pageSize: 10 });
  const page = paging.filterKey === filterKey ? paging.page : 1;
  useEffect(() => {
    setPaging((current) => current.filterKey === filterKey ? current : { ...current, filterKey, page: 1 });
  }, [filterKey]);
  const onPageChange = useCallback((nextPage: number, pageSize: number) => {
    setPaging((current) => ({ filterKey, page: pageSize === current.pageSize ? nextPage : 1, pageSize }));
  }, [filterKey]);
  return { page, pageSize: paging.pageSize, onPageChange, setPaging };
}
