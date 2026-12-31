import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { useListFilterFocus } from "@/shared/ui/filters/ListFilterFocus";
import dayjs from "dayjs";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
/** 经营中心各报表共用的取数壳、激活态上下文、统计周期类型与说明块。
 * 从 ReportsPage.tsx 拆出：报表本身分文件，壳留在这里避免每个报表重复 try/catch。 */

import { ListFilterResetButton, type FilterFocusTarget } from "@/shared/ui/filters/ListFilterResetButton";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { normalizeError } from "../../shared/api/client";
import { useMountedRef } from "../../shared/hooks/useMountedRef";

import type { BusinessPeriodPickerProps } from "@/shared/ui/BusinessPeriodPicker";

/** 报表视图共用的统计周期筛选：提升到父级，使各带区间筛选的报表在 Tab 切换（非挂载）后仍保留筛选条件。 */
export type ReportRange = { params: { from?: string; to?: string }; picker: ReactElement<BusinessPeriodPickerProps> | null; toolbarAction?: ReactNode; showAll?: () => void };

export function reportMonthPeriod(month: string, range: ReportRange["params"]) {
  const first = month + "-01";
  const last = dayjs(first).endOf("month").format("YYYY-MM-DD");
  return { from: range.from && range.from > first ? range.from : first,
    to: range.to && range.to < last ? range.to : last };
}

/** 报表无结果时提供直接扩展时间范围的操作；全时段本身没有更宽的日期范围。 */
export function ReportEmpty({ message, range, clearPerson, clearTeam, personFocus, teamFocus, compact }: {
  message: string;
  compact?: boolean;
  range: ReportRange;
  clearPerson?: () => void;
  clearTeam?: () => void;
  personFocus?: FilterFocusTarget;
  teamFocus?: FilterFocusTarget;
}) {
  const focus = useListFilterFocus();
  return <div>
    {compact ? <H5PeriodTrendEmpty>{message}</H5PeriodTrendEmpty> : <div>{message}</div>}
    {(range.params.from || range.params.to) && range.showAll &&
      <div><ListFilterResetButton label="查看全部时间" onReset={range.showAll} focusTarget={focus?.allPeriods} /></div>}
    {clearPerson && <div><ListFilterResetButton label="清空人员筛选" onReset={clearPerson} focusTarget={personFocus} /></div>}
    {clearTeam && <div><ListFilterResetButton label="清空团队筛选" onReset={clearTeam} focusTarget={teamFocus} /></div>}
  </div>;
}

/** 经营中心是否处于激活态：透传给 useReport，使 keep-alive 隐藏期间写入的数据在切回时自动重拉。 */
export const ReportsActiveContext = createContext(true);

/** 所有报表共用的取数/错误态壳：避免每个报表各写一遍 try/catch。 */
export function useReport<T>(load: () => Promise<T>, deps: readonly unknown[], validate?: (data: T) => boolean, enabled = true, peek?: () => T | undefined) {
  const pageActive = useContext(ReportsActiveContext) && enabled;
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

  // 命中同一查询的新鲜缓存时，首帧直接展示；正常请求仍负责校验和错误处理。
  const cached = pageActive && data === null && !error ? peek?.() : undefined;
  const preview = cached != null && validate?.(cached) ? cached : null;
  return {
    data: pageActive ? data ?? preview : null,
    previewing: preview !== null,
    loading: pageActive && preview === null && (loading || (data === null && !error)),
    error: pageActive ? error : null,
    reload,
  };
}

/** 区间选择已提升到父级（reportRange），各报表通过 range 属性复用父级统计周期。 */
