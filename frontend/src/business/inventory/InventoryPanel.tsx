import { useIdlePreload } from "@/shared/hooks/useIdlePreload";
/** 库存中心：页面壳只负责接入控制器与视图，业务动作按职责拆在 InventoryPanel 目录。 */
import type { BusinessCenterEntryTab } from "../businessCenter";
import type { ReactNode } from "react";
import { InventoryView } from "./InventoryPanel/InventoryView";
import { useInventoryController } from "./InventoryPanel/useInventoryController";

export function InventoryPanel({ refreshKey = 0, active = true, initialAgeGtDays, initialKeyword, onNavigate, createAction, warmPanels = [] }: {
  warmPanels?: readonly (() => Promise<unknown>)[];
  refreshKey?: number;
  active?: boolean;
  initialAgeGtDays?: number;
  initialKeyword?: string;
  createAction?: ReactNode;
  onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void;
}) {
  const controller = useInventoryController({ refreshKey, active, initialAgeGtDays, initialKeyword, onNavigate });
  useIdlePreload(active && !controller.list.listLoading, warmPanels);
  return <InventoryView {...controller} createAction={createAction} />;
}
