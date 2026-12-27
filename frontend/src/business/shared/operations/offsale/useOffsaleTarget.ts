import { useState } from "react";
import type { Account } from "@/shared/api/types/accounts";
import type { LatestRequest } from "@/shared/hooks/useLatestRequest";
import { appMessage } from "@/shared/ui/appFeedback";
import { consignmentListings, type ConsignmentListing } from "../consignment/consignment-logic";
import { postSystemOffsale, type SystemOffsaleInput } from "./system-offsale";

type Target = { account: Account; records: ConsignmentListing[]; orderId: number };

export function useOffsaleTarget(request: LatestRequest) {
  const [target, setTarget] = useState<Target | null>(null);

  function prepare(account: Account, orders: Parameters<typeof consignmentListings>[0], orderId: number) {
    const records = consignmentListings(orders);
    if (!records.length && account.inventory_type !== "CONSIGNMENT") {
      appMessage.warning("当前账号没有仍在平台上的寄售记录");
      return;
    }
    setTarget({ account, records, orderId });
  }

  function close() {
    request.invalidate();
    setTarget(null);
  }

  return { target, prepare, close };
}

// 出库成功后单独处理刷新失败，避免把已完成的写入提示为可重试。
export async function submitSystemOffsale(target: Target | null, payload: SystemOffsaleInput, refresh: (target: Target) => Promise<void>) {
  if (!target || target.account.inventory_type !== "CONSIGNMENT") throw new Error("当前账号没有可出库的来源订单");
  await postSystemOffsale(target.account.source_order_id ?? target.orderId, payload);
  appMessage.success("寄售记录已下架，账号已出库");
  void Promise.resolve().then(() => refresh(target))
    .catch(() => appMessage.warning("已出库，但刷新失败，请手动刷新"));
}
