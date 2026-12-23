import { H5ListSkeleton } from "./H5ListSkeleton";
import type { ComponentProps, ReactNode } from "react";
import type { NormalizedError } from "@/shared/api/client";
import { DataState } from "@/shared/ui/DataState";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { H5DrilldownPage } from "./H5Navigation";
import "./H5DetailPage.css";

type DetailContentProps = {
  loading: boolean;
  loadingLabel: string;
  error?: NormalizedError | null;
  onRetry?: () => void;
  emptyText?: string;
  children?: ReactNode;
};

/** 当前记录可用时保持正文挂载。页面负责核对记录身份、刷新和重试范围。 */
export function H5DetailContent({ loading, loadingLabel, error, onRetry, emptyText, children }: DetailContentProps) {
  const ready = children != null && children !== false;
  return <>
    {!loading && error && <ErrorBanner error={error} onRetry={onRetry} />}
    {ready ? children : <DataState className="h5-detail-state" loading={loading} loadingLabel={loadingLabel}
      loadingContent={<H5ListSkeleton rows={1} />} emptyText={error ? null : emptyText} />}
  </>;
}

type DetailPageProps = Omit<ComponentProps<typeof H5DrilldownPage>, "children"> &
  Omit<DetailContentProps, "loadingLabel">;

/** 顶栏和返回入口始终可用，正文直接落在原有 section 下，保留各页的字段和滚动布局。 */
export function H5DetailPage({ loading, error, onRetry, emptyText, children, ...page }: DetailPageProps) {
  return <H5DrilldownPage {...page}>
    <H5DetailContent loadingLabel={`正在加载${page.title}`} loading={loading} error={error}
      onRetry={onRetry} emptyText={emptyText}>
      {children}
    </H5DetailContent>
  </H5DrilldownPage>;
}
