import { useImperativeHandle, useState, type Ref } from "react";
import type { Account } from "@/shared/api/types/accounts";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { lazyForm } from "@/shared/ui/LazyForm";
import { saleTypes } from "./saleTypes";

const SaleDialog = lazyForm(() => import("./SaleModal").then(module => module.SaleDialog));
export const preloadSaleDialog = SaleDialog.preload;

// 台账点击时并行读取表单配置。类型只用于预读，实际表单仍以核验后的库存账号为准。
// GET 层复用在途请求，失败时由正式表单显示错误和重试入口。
export function preloadSaleFields(orderType: string) {
  void SaleDialog.preload();
  const type = orderType === "DG" ? "CONSIGNMENT" : orderType === "TH" ? "PICKUP" : "RECOVERY";
  const { scope } = saleTypes[type];
  void Promise.allSettled([orderFormFieldsApi.list(scope, true), orderFormFieldsApi.listSectionLabels(scope)]);
}

// 打开、关闭只更新售出弹窗，避免重绘整张库存或订单台账。
export function SaleEntry({ openRef, onClose, onCreated }: {
  openRef: Ref<(account: Account) => void>;
  onClose?: () => void;
  onCreated: (account: Account) => void | Promise<void>;
}) {
  const [account, setAccount] = useState<Account | null>(null);
  useImperativeHandle(openRef, () => setAccount, []);
  if (!account) return null;
  return <SaleDialog account={account} onCreated={onCreated} onClose={() => {
    setAccount(null);
    onClose?.();
  }} />;
}
