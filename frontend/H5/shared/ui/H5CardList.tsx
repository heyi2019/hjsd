import { RightOutlined } from "@ant-design/icons";
import { H5Pagination } from "./H5Pagination";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { MoneyText } from "@/shared/ui/MoneyText";
import { H5EmptyState } from "./H5EmptyState";
import { H5ListSkeleton } from "./H5ListSkeleton";
import { DataState } from "@/shared/ui/DataState";
import { H5PullToRefresh } from "./H5PullToRefresh";
import "./H5CardList.css";

export type H5CardListProps<T> = {
  rows: T[];
  loading: boolean;
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number, size: number) => void;
  onReload?: () => void | Promise<unknown>;
};

/** 自定义摘要行和详情入口归业务页。刷新时保留旧行，失败时不同时展示空状态。 */
export function H5CardList<T>({ rows, loading, page, pageSize, total, onPageChange, onReload,
  label, className, emptyText, errorText, children }: H5CardListProps<T> & {
  label?: string;
  className?: string;
  emptyText: ReactNode;
  errorText?: string;
  children: (row: T, index: number) => ReactNode;
}) {
  const list = useRef<HTMLElement>(null);
  const paging = useRef<{ page: number; rows: T[]; waiting?: boolean }>();
  useLayoutEffect(() => {
    const target = paging.current;
    if (!target) return;
    if (page !== target.page) {
      paging.current = undefined;
      return;
    }
    if (loading) {
      target.waiting = true;
      return;
    }
    // 有些列表先更新页码再启动读取。若读取结束仍是旧行，不能把定位留给下次刷新。
    if (!target.waiting && !errorText && target.rows === rows) return;
    paging.current = undefined;
    if (errorText || !rows.length || target.rows === rows) return;
    // 只处理用户主动翻页。保留刷新、详情返回以及首行仍可见时的位置。
    if (!list.current) return;
    const inset = Number.parseFloat(getComputedStyle(list.current).scrollMarginBlockStart) || 0;
    if (list.current.getBoundingClientRect().top < inset) {
      list.current.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, [page, rows, loading, errorText]);
  return <>
    <H5PullToRefresh onRefresh={onReload} disabled={loading}>
      <section ref={list} className={className ? `h5-card-list ${className}` : "h5-card-list"} aria-label={label} aria-busy={loading}>
        {(!errorText || loading) && rows.map(children)}
        <DataState className={loading ? undefined : "h5-card-list__notice"} loading={loading && rows.length === 0}
          loadingLabel="正在加载" loadingContent={<H5ListSkeleton rows={Math.min(pageSize, 5)} />}
          errorText={loading ? null : errorText} onRetry={onReload}
          emptyText={rows.length || emptyText == null ? null : <H5EmptyState>{emptyText}</H5EmptyState>} />
      </section>
    </H5PullToRefresh>
    {!errorText && total > 0 && <H5Pagination aria-label={label ? label + "分页" : "列表分页"} current={page}
      pageSize={pageSize} total={total} showSizeChanger disabled={loading} onChange={(next, size) => {
        if (next !== page) paging.current = { page: next, rows };
        onPageChange(next, size);
      }} />}
  </>;
}

/** 单状态按记录居中，主次状态分别对齐标题和摘要。 */
export function H5CardButton({ className, loading, onOpen, heading, status, secondaryStatus, linkedLabel, children }: {
  className: string;
  loading: boolean;
  onOpen?: () => void;
  heading?: ReactNode;
  status?: ReactNode;
  secondaryStatus?: ReactNode;
  /** 摘要中有独立链接时，主按钮与摘要并列，避免在按钮内嵌套链接。 */
  linkedLabel?: string;
  children: ReactNode;
}) {
  const summaryId = useId();
  const Block = linkedLabel ? "div" : "span";
  const summary = <>
    {heading && <Block className="h5-card-button__heading">{heading}</Block>}
    {status && <Block className="h5-card-button__status">{status}</Block>}
    <Block className="h5-card-button__fields">{children}</Block>
    {secondaryStatus && <Block className="h5-card-button__secondary">{secondaryStatus}</Block>}
    {onOpen && <RightOutlined className="h5-card-button__arrow" aria-hidden />}
  </>;
  if (!onOpen) return <div className={`h5-card-button h5-card-button--static ${className}`}>{summary}</div>;
  if (linkedLabel) return <div className={`h5-card-button h5-card-button--linked ${className}`}>
    <button type="button" className="h5-card-trigger" disabled={loading} onClick={onOpen}
      aria-label={linkedLabel} aria-describedby={summaryId} />
    <div className="h5-card-button__summary" id={summaryId}>{summary}</div>
  </div>;
  return <button type="button" className={`h5-card-trigger h5-card-button ${className}`} disabled={loading} onClick={onOpen}>
    {summary}
  </button>;
}

/** 标签与金额作为一个换行单元，缺值保留占位，零值保留币种和小数。 */
export function H5CardAmount({ label, value, className = "" }: {
  label: string;
  value: string | null | undefined;
  className?: string;
}) {
  return <span className={`h5-card-amount ${className}`}><span>{label}</span> <MoneyText value={value} yuan emptyText="—" /></span>;
}
