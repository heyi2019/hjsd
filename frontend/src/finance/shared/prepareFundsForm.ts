import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";

// 预热、点击和挂载时按同一 GET 键复用，失败时由表单按原流程重试。
export function prepareFundsForm(scope: "FUNDTRANSFER" | "FUNDRECON") {
  void Promise.allSettled([
    orderFormFieldsApi.list(scope, true),
    orderFormFieldsApi.listSectionLabels(scope),
    orderFormFieldsApi.deviceLayouts(scope),
  ]);
}
