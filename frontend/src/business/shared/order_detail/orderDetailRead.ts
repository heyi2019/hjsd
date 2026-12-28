import { ordersApi } from "@/shared/api/orders-api/orders";

// 在点击处理期间启动读取。弹窗接手同一请求，关闭或切单后不持有全局缓存。
export function beginOrderDetail(orderId: number) {
  const heading = ordersApi.cachedOrderHeading?.(orderId);
  const request = Promise.resolve(ordersApi.executionDetail(orderId, { fresh: true, imagePreviews: true }));
  // 快速返回可能导致弹窗从未挂载。挂载时仍由弹窗处理原 Promise 的失败。
  void request.catch(() => undefined);
  return { orderId, heading, request };
}

export type OrderDetailRead = ReturnType<typeof beginOrderDetail>;
