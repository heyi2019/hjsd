import { useEffect, useState } from "react";
import type { BusinessOrderType } from "@/shared/api/types/orders";
import { useSession } from "@/shared/state/session";
import { DEFAULT_BUSINESS_CENTER_TAB, type BusinessCenterEntryTab, type BusinessCenterTab } from "../businessCenter";
import type { InitialLedgerFilters } from "./ledger/query/useLedgerList";
import { useLedgerController } from "./ledger/useLedgerController";

export function useOrdersPageController(params: {
  active?: boolean;
  initialTab?: BusinessCenterEntryTab;
  initialMine?: boolean;
  initialLedgerFilters?: InitialLedgerFilters;
  initialAllocationOrderId?: number;
  initialAllocationNotificationId?: number;
} = {}) {
  const { active = true, initialTab, initialMine = false, initialLedgerFilters, initialAllocationOrderId, initialAllocationNotificationId } = params;
  const { can } = useSession();
  const allowedTabs = (["inventory", "ledger", "collections"] as const).filter(key =>
    can({ inventory: "inventory.read", ledger: "order.read", collections: "installment.read" }[key]));
  const preferred = initialTab ?? DEFAULT_BUSINESS_CENTER_TAB;
  const normalizedInitialTab = allowedTabs.includes(preferred) ? preferred : allowedTabs[0];
  const [requestedTab, setActiveTab] = useState<BusinessCenterTab>(normalizedInitialTab);
  const activeTab = allowedTabs.includes(requestedTab) ? requestedTab : normalizedInitialTab;
  useEffect(() => {
    setActiveTab(normalizedInitialTab);
  }, [normalizedInitialTab]);

  const [createType, setCreateType] = useState<BusinessOrderType | undefined>();
  const [inventoryRefreshKey, setInventoryRefreshKey] = useState(0);
  const { ledger, modals, feedback, actionRequest } = useLedgerController({
    active: active && activeTab === "ledger",
    initialMine,
    initialFilters: initialLedgerFilters,
    initialAllocationOrderId,
    initialAllocationNotificationId,
  });

  const changeCreateType = (value: Parameters<typeof setCreateType>[0]) => {
    actionRequest.invalidate();
    setCreateType(value);
  };
  return {
    feedback,
    activeTab,
    allowedTabs,
    inventoryRefreshKey,
    ledger,
    modals: { ...modals, activeTab, createType, setCreateType: changeCreateType, setInventoryRefreshKey },
    setActiveTab,
    setCreateType: changeCreateType,
  };
}

export type OrdersPageModalsController = ReturnType<typeof useOrdersPageController>["modals"];
