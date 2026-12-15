import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
/** 经营中心各报表共用的取数壳、激活态上下文、统计周期类型与说明块。
 * 从 ReportsPage.tsx 拆出：报表本身分文件，壳留在这里避免每个报表重复 try/catch。 */

import { Button } from "antd";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { normalizeError } from "../../shared/api/client";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import type { BusinessPeriodPickerProps } from "@/shared/ui/BusinessPeriodPicker";

/** 报表视图共用的统计周期筛选：提升到父级，使各带区间筛选的报表在 Tab 切换（非挂载）后仍保留筛选条件。 */
export type ReportRange = { params: { from?: string; to?: string }; picker: ReactElement<BusinessPeriodPickerProps> | null; toolbarAction?: ReactNode; showAll?: () => void };

/** 报表无结果时提供直接扩展时间范围的操作；全时段本身没有更宽的日期范围。 */
export function ReportEmpty({ message, range, clearPerson, clearTeam }: {
  message: string; range: ReportRange; clearPerson?: () => void; clearTeam?: () => void;
}) {
  const canShowAll = Boolean((range.params.from || range.params.to) && range.showAll);
  return <div>
    <div>{message}</div>
    {canShowAll ? <div><Button type="link" onClick={range.showAll}>查看全部时间</Button></div> : null}
    {clearPerson && <div><Button type="link" onClick={clearPerson}>清空人员筛选</Button></div>}
    {clearTeam && <div><Button type="link" onClick={clearTeam}>清空团队筛选</Button></div>}
  </div>;
}

/** 经营中心是否处于激活态：透传给 useReport，使 keep-alive 隐藏期间写入的数据在切回时自动重拉。 */
export const ReportsActiveContext = createContext(true);

export function useReportPageLimit(count: number | undefined, page: number, pageSize: number, onPageChange: (page: number, size: number) => void) {
  useEffect(() => {
    if (count === undefined) return;
    const lastPage = Math.max(1, Math.ceil(count / pageSize));
    if (page > lastPage) onPageChange(lastPage, pageSize);
  }, [count, page, pageSize, onPageChange]);
}

/** 所有报表共用的取数/错误态壳：避免每个报表各写一遍 try/catch。 */
export function useReport<T>(load: () => Promise<T>, deps: readonly unknown[], validate?: (data: T) => boolean) {
  const pageActive = useContext(ReportsActiveContext);
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const requestRef = useRecoverableQuery(pageActive);
  const mounted = useMountedRef();
  const activeRef = useRef(pageActive);
  const loadRef = useRef(load);
  loadRef.current = load;
  useLayoutEffect(() => { activeRef.current = pageActive; }, [pageActive]);

  const reload = useCallback(() => {
    if (!mounted.current || !activeRef.current) return;
    const request = requestRef.start();
    setLoading(true);
    setError(null);
    setData(null);
    loadRef.current()
      .then((value) => {
        if (!requestRef.isCurrent(request)) return;
        if (value == null || value === "") throw new Error("报表响应为空，请重新加载");
        if (validate && !validate(value)) throw new Error("报表数据不完整，请重新加载");
        setData(value);
      })
      .catch((err) => {
        if (!requestRef.isCurrent(request)) return;
        requestRef.onFailure(request, err, reload);
        setError(normalizeError(err));
      })
      .finally(() => { if (requestRef.isCurrent(request)) setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    if (pageActive) reload();
    else {
      setData(null);
      setError(null);
      setLoading(false);
    }
    return () => { requestRef.invalidate(); };
  }, [pageActive, reload]);

  return {
    data: pageActive ? data : null,
    loading: pageActive && (loading || (data === null && !error)),
    error: pageActive ? error : null,
    reload,
  };
}

/** 区间选择已提升到父级（reportRange），各报表通过 range 属性复用父级统计周期。 */
