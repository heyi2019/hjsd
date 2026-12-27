import { useMemo } from "react";
import { navigation } from "./navigation";
import type { BusinessCenterEntryTab } from "../business/businessCenter";
import type { InitialLedgerFilters } from "../business/orders/ledger/query/useLedgerList";

/** 将当前 URL 解析为页面所需的深链参数。 */
export function useAppRoute(pathname: string, search: string) {
  // 路由化：落点由 URL 唯一决定（深链 / 刷新 / 前进后退可用），不再用 useState 记忆。
  const segments = pathname.split("/").filter(Boolean);
  const rawActive = segments[0] ?? "workbench";
  const active = navigation.some((e) => e.key === rawActive) ? rawActive : "workbench";
  const customerFocusParams = active === "customers" ? new URLSearchParams(search) : null;
  const parsedCustomerFocusId = Number(customerFocusParams?.get("customer_id"));
  const parsedCounterpartyFocusId = Number(customerFocusParams?.get("counterparty_id"));
  const focusCustomerId = Number.isInteger(parsedCustomerFocusId) && parsedCustomerFocusId > 0 ? parsedCustomerFocusId : undefined;
  const focusCounterpartyId = Number.isInteger(parsedCounterpartyFocusId) && parsedCounterpartyFocusId > 0 ? parsedCounterpartyFocusId : undefined;
  // keep-alive 下传给页面槽位的对象 props 必须引用稳定，否则 memo 化形同虚设。
  // 依赖只取原始值（active / search），不用每次新建的 URLSearchParams 对象。
  const customerOrderFilter = useMemo(() => {
    if (active !== "customers") return undefined;
    const params = new URLSearchParams(search);
    return params.get("mine_orders") === "true"
      ? { from: params.get("trade_date_from") || undefined, to: params.get("trade_date_to") || undefined }
      : undefined;
  }, [active, search]);
  const rawBizTab = (segments[1] as BusinessCenterEntryTab | undefined) ?? undefined;
  const query = new URLSearchParams(search);
  // 总量卡片显式清空列表筛选，普通菜单未指定筛选时仍沿用页面状态。
  const filterDefault = query.get("filters") === "all" ? "" : undefined;
  const businessMine = active === "business" && query.get("mine") === "true";
  const initialLedgerFilters = useMemo<InitialLedgerFilters | undefined>(() => {
    if (active !== "business" || rawBizTab !== "ledger") return undefined;
    const params = new URLSearchParams(search);
    return {
      status: params.get("status") || undefined,
      keyword: params.get("keyword") || filterDefault,
      tradeDateFrom: params.get("trade_date_from") || undefined,
      tradeDateTo: params.get("trade_date_to") || undefined,
    };
  }, [active, rawBizTab, search, filterDefault]);
  const parsedAllocationOrderId = Number(query.get("allocation_order_id"));
  const initialAllocationOrderId = active === "business" && rawBizTab === "ledger"
    && Number.isInteger(parsedAllocationOrderId) && parsedAllocationOrderId > 0
    ? parsedAllocationOrderId
    : undefined;
  const parsedAllocationNotificationId = Number(query.get("notification_id"));
  const initialAllocationNotificationId = initialAllocationOrderId && Number.isInteger(parsedAllocationNotificationId) && parsedAllocationNotificationId > 0
    ? parsedAllocationNotificationId
    : undefined;
  const parsedInventoryAgeGtDays = Number(query.get("age_gt_days"));
  const initialInventoryAgeGtDays = active === "business" && rawBizTab === "inventory"
    && Number.isInteger(parsedInventoryAgeGtDays) && parsedInventoryAgeGtDays > 0
    ? parsedInventoryAgeGtDays
    : undefined;
  // 库存深链：审计「处理」列跳库存时带账号编号关键词，直达筛选结果。
  const initialInventoryKeyword = active === "business" && rawBizTab === "inventory"
    ? query.get("keyword") || filterDefault
    : undefined;
  const initialInstallmentStatus = active === "business" && rawBizTab === "collections"
    ? query.get("status") || filterDefault
    : undefined;
  // 资金中心深链：审计「处理」列跳转带 tab 与流水搜索关键词，直达资金明细。
  const rawFundsTab = active === "funds" ? query.get("tab") : null;
  const initialFundsTab: "cashflows" | "deposits" | "reconciliations" | undefined =
    rawFundsTab === "cashflows" || rawFundsTab === "deposits" || rawFundsTab === "reconciliations" ? rawFundsTab : undefined;
  const initialCashflowKeyword = active === "funds" ? query.get("keyword") || undefined : undefined;
  const reportTab = active === "operations" ? query.get("tab") : null;
  const initialReportFrom = active === "operations" ? query.get("from") || undefined : undefined;
  const initialReportTo = active === "operations" ? query.get("to") || undefined : undefined;
  const initialReportTab: "commission" | "my-earnings" | undefined = reportTab === "commission" || reportTab === "my-earnings" ? reportTab : undefined;
  // 业务中心只保留作业页；未指定子页时默认进入库存中心。
  const businessTab = active === "business" ? (rawBizTab ?? "inventory") : undefined;
  return {
    active, businessTab, businessMine, initialLedgerFilters, initialAllocationOrderId,
    initialAllocationNotificationId, initialInventoryAgeGtDays, initialInventoryKeyword, initialInstallmentStatus,
    initialReportTab, initialReportFrom, initialReportTo, initialReportAll: active === "operations" && query.get("period") === "all",
    initialFundsTab, initialCashflowKeyword,
    focusCustomerId, focusCounterpartyId, customerOrderFilter,
  };
}
