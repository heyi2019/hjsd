import type { ReactNode } from "react";
import "./DataState.css";

type DataStateProps = {
  className?: string;
  loading: boolean;
  loadingContent: ReactNode;
  loadingLabel?: string;
  errorText?: string | null;
  onRetry?: () => void | Promise<unknown>;
  retryText?: string;
  /** 已有数据时传 null，刷新期间原内容由调用方保留。 */
  emptyText: ReactNode;
};

/** 读请求的状态提示。加载期间隐藏上次失败，失败时不展示空结果。 */
export function DataState({ className, loading, loadingContent, loadingLabel,
  errorText, onRetry, retryText = "重新加载", emptyText }: DataStateProps) {
  if (loading) return <div className={className} role="status" aria-live="polite"
    aria-busy="true" aria-label={loadingLabel}>{loadingContent}</div>;
  if (errorText) return <div className={className} role="alert">
    {errorText}
    {onRetry && <button type="button" className="ui-data-retry" onClick={() => onRetry()}>{retryText}</button>}
  </div>;
  return emptyText == null ? null : <div className={className} role="status">{emptyText}</div>;
}
