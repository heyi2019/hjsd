import { RightOutlined } from "@ant-design/icons";
import { H5Pagination } from "./H5Pagination";
import type { ReactNode } from "react";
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
  return <>
    <H5PullToRefresh onRefresh={onReload} disabled={loading}>
      <section className={className ? `h5-card-list ${className}` : "h5-card-list"} aria-label={label} aria-busy={loading}>
        {!errorText && rows.map(children)}
        <DataState className={loading ? undefined : "h5-card-list__notice"} loading={loading}
          loadingLabel="正在加载" loadingContent={<H5ListSkeleton rows={Math.min(pageSize, 5)} />}
          errorText={errorText} onRetry={onReload} emptyText={rows.length ? null : emptyText} />
      </section>
    </H5PullToRefresh>
    {!errorText && total > 0 && <H5Pagination aria-label={label ? label + "分页" : "列表分页"} current={page}
      pageSize={pageSize} total={total} showSizeChanger disabled={loading} onChange={onPageChange} />}
  </>;
}

/** 链接和行操作放在主按钮外，点击时不会同时打开详情。 */
export function H5CardButton({ className, loading, onOpen, children }: {
  className: string;
  loading: boolean;
  onOpen: () => void;
  children: ReactNode;
}) {
  return <button type="button" className={`h5-card-trigger h5-card-button ${className}`} disabled={loading} onClick={onOpen}>
    {children}
    <H5CardArrow />
  </button>;
}

export function H5CardArrow() {
  return <RightOutlined className="h5-card-button__arrow" aria-hidden />;
}
