import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import { useLayoutEffect, useRef, useState } from "react";
import type { FormInstance } from "antd";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { normalizeError } from "@/shared/api/client";
import type { AccountExecutionEvent } from "@/shared/api/types/account-execution";
import { editableConsignmentListings, type ConsignmentListing } from "./consignment-logic";

export type ListedPlatform = ConsignmentListing & { operator: string; event?: AccountExecutionEvent };

export function useConsignmentListings(actionKey: string, open: boolean, orderId: number | null, form: FormInstance, initialDetail?: AccountExecutionDetail) {
  const [listed, setListed] = useState<ListedPlatform[]>([]);
  const [listingReady, setListingReady] = useState(false);
  const listingKey = useRef<string | null>(null);
  const [listingLoading, setListingLoading] = useState(false);
  const [listingError, setListingError] = useState<{ message: string; code?: string } | null>(null);
  const requestGeneration = useLatestRequest();
  const [sourceOrderId, setSourceOrderId] = useState(orderId);

  const applyDetail = (orderId: number, detail: AccountExecutionDetail) => {
    const sourceOrder = detail.orders.find((order) => order.order_id === orderId);
    setSourceOrderId(sourceOrder?.order_id ?? null);
    const current = detail.account.status === "VOID" || !sourceOrder ? [] : editableConsignmentListings(sourceOrder);
    setListed(current);
    if (current.some((item) => item.platform === form.getFieldValue("platform_ids"))) form.setFieldValue("platform_ids", undefined);
    listingKey.current = actionKey;
    const canList = sourceOrder?.status === "ACTIVE" && !["SOLD", "VOID"].includes(detail.account.status);
    setListingReady(canList);
    setListingError(canList ? null : { message: "当前订单没有可寄售的在库账号，不能新增上架" });
  };

  const reloadListed = async (orderId: number): Promise<void> => {
    const generation = requestGeneration.start();
    setListingLoading(true);
    try {
      const detail = await ordersApi.executionDetail(orderId, { fresh: true, imagePreviews: true });
      if (requestGeneration.isCurrent(generation)) applyDetail(orderId, detail);
    } catch (cause) {
      if (requestGeneration.isCurrent(generation)) setListingError(normalizeError(cause));
    } finally {
      if (requestGeneration.isCurrent(generation)) setListingLoading(false);
    }
  };

  useLayoutEffect(() => {
    listingKey.current = null;
    setListingLoading(false);
    setListingError(null);
    setListed([]);
    setListingReady(false);
    setSourceOrderId(orderId);
    if (open && orderId != null) {
      // 订单入口已在本次点击时强制刷新，后续编辑和下架仍需重新读取。
      if (initialDetail) applyDetail(orderId, initialDetail);
      else void reloadListed(orderId);
    }
    return requestGeneration.invalidate;
  }, [actionKey, form, initialDetail, open, orderId, requestGeneration]);

  return { listed, listingReady: listingReady && listingKey.current === actionKey,
    sourceOrderId, listingError, listingLoading, reloadListed };
}
