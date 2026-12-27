import { activeEmployeeList } from "@/shared/lib/referenceOptions";
import { captureApiSession } from "../../shared/api/client";
import { ordersApi } from "../../shared/api/orders-api/orders";
import { employeesApi } from "../../shared/api/org.api";
import { profitAllocationApi } from "../../shared/api/profitAllocation.api";
import type { Order } from "../../shared/api/types/orders";
import { unconfiguredCompanyRate } from "./allocationResponse";

export async function loadAllocation(target: Order | number, refreshOrder: boolean) {
  const id = typeof target === "number" ? target : target.id;
  const [order, result, employees] = await Promise.all([
    typeof target === "number" || refreshOrder ? ordersApi.ledgerRow(id) : target,
    profitAllocationApi.allocations(id),
    employeesApi.list({ fresh: true }),
  ]);
  const missingRate = unconfiguredCompanyRate(result);
  if (order?.id !== id || missingRate === null) throw new Error("分润数据不完整，请刷新后重试");
  const employeeOptions = activeEmployeeList(employees).map(({ id, display_name }) => ({ value: id, label: display_name }));
  return { order, result, employeeOptions, missingRate };
}

// 路由只携带一次性标识，订单和员工数据不进入浏览器历史。
let pending: {
  key: number;
  orderId: number;
  current: () => boolean;
  request: ReturnType<typeof loadAllocation>;
} | undefined;
let sequence = 0;

export function prepareAllocation(orderId: number) {
  const key = ++sequence;
  const request = loadAllocation(orderId, true);
  pending = { key, orderId, current: captureApiSession(), request };
  // 导航中断也要处理拒绝，并释放未被目标页领取的数据。
  void request.catch(() => undefined);
  window.setTimeout(() => {
    if (pending?.key === key) pending = undefined;
  }, 5000);
  return key;
}

export function takeAllocation(orderId: number, key: unknown) {
  if (!pending || pending.key !== key || pending.orderId !== orderId) return;
  const entry = pending;
  pending = undefined;
  if (entry.current()) return entry.request;
}
