import { useCallback, useEffect, useRef, useState } from "react";

/** 筛选变化时立即按第一页查询，保留用户选择的每页条数。 */
export function useFilterPagination(filterKey: string, defaultSize = 10) {
  const [paging, setPaging] = useState({ filterKey, page: 1, pageSize: defaultSize });
  const manualSize = useRef(false);
  useEffect(() => {
    if (!manualSize.current) setPaging((current) => current.pageSize === defaultSize ? current : { ...current, page: 1, pageSize: defaultSize });
  }, [defaultSize]);
  const page = paging.filterKey === filterKey ? paging.page : 1;
  useEffect(() => {
    setPaging((current) => current.filterKey === filterKey ? current : { ...current, filterKey, page: 1 });
  }, [filterKey]);
  const onPageChange = useCallback((nextPage: number, pageSize: number) => {
    manualSize.current = true;
    setPaging((current) => ({ filterKey, page: pageSize === current.pageSize ? nextPage : 1, pageSize }));
  }, [filterKey]);
  return { page, pageSize: paging.pageSize, onPageChange, setPaging };
}
