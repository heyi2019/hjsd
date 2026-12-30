import { preloadLedgerDetail } from "./LedgerOrderDetail";
import { startTransition } from "react";
import { ordersApi } from "@/shared/api/orders-api/orders";

// 在点击处理期间启动读取。弹窗接手同一请求，关闭或切单后不持有全局缓存。
function beginOrderDetail(orderId: number, mobile: boolean) {
  const heading = ordersApi.cachedOrderHeading?.(orderId);
  const request = Promise.resolve(ordersApi.executionDetail(orderId, { fresh: true, imagePreviews: true }));
  // 快速返回可能导致弹窗从未挂载。挂载时仍由弹窗处理原 Promise 的失败。
  void request.catch(() => undefined);
  const ledger = mobile ? Promise.resolve(ordersApi.ledgerRow(orderId)) : undefined;
  void ledger?.catch(() => undefined);
  return { orderId, heading, request, ledger };
}

export type OrderReportPreview =
  | { number: string; accountingDate: string }
  | { number: string; dateLabel: "出库日期" | "入库日期"; date: string };
export type OrderDetailRead = ReturnType<typeof beginOrderDetail> & { sourcePreview?: OrderReportPreview | { number: string; tradeDate: string } };

// 手机先让浏览器发出两次读取，再切换来源弹窗与详情。桌面不需要单独读取摘要。
export function openOrderDetail(orderId: number, show: (read: OrderDetailRead) => void, mobile = false) {
  const next = beginOrderDetail(orderId, mobile);
  // 手机的两次读取先占用连接，弹窗挂载后再下载分区代码。桌面只有一次读取。
  if (!mobile) void preloadLedgerDetail();
  if (mobile) startTransition(() => show(next));
  else show(next);
}
