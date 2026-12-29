import { Suspense, type ReactNode } from "react";
import { PageLoading } from "../PageLoading";
import { ErrorBoundary } from "../ErrorBoundary";
import { FeatureModal } from "./FeatureModal";

export function ModalLoading({ title, onCancel, children }: {
  title: string;
  onCancel: () => void;
  children: ReactNode;
}) {
  const fallback = <PageLoading wrap={status =>
    <FeatureModal presentation="notice" open title={`正在打开${title}`} footer={null} onCancel={onCancel}>
      {status}
    </FeatureModal>
  } />;
  return <ErrorBoundary name={title}><Suspense fallback={fallback}>{children}</Suspense></ErrorBoundary>;
}
