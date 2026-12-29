import { PageLoading } from "@/shared/ui/PageLoading";
import { Suspense, type ComponentProps } from "react";
import { preloadablePage } from "@/shared/reload/moduleRecovery";

// 详情代码按需下载，下载期间只在展开区显示加载提示，保留列表及筛选状态。
const Bound = preloadablePage(() => import("./OrderDetail").then(module => ({ default: module.OrderDetail })));
const Unbound = preloadablePage(() => import("./UnboundOrderDetail").then(module => ({ default: module.UnboundOrderDetail })));
const pending = <PageLoading message="正在加载订单详情…" />;

export const preloadLedgerDetail = Bound.preload;
export const preloadUnboundDetail = Unbound.preload;

export function OrderDetail(props: ComponentProps<typeof Bound>) {
  return <Suspense fallback={pending}><Bound {...props} /></Suspense>;
}

export function UnboundOrderDetail(props: ComponentProps<typeof Unbound>) {
  return <Suspense fallback={pending}><Unbound {...props} /></Suspense>;
}
