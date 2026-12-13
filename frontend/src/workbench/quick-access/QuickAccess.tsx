import { lazyForm } from "../../shared/ui/LazyForm";
import { useState } from "react";
import type { BusinessOrderType } from "../../shared/api/types/orders";
import type { BusinessCenterEntryTab } from "../../business/businessCenter";
import { canSellInventory } from "../../business/shared/inventory/inventory-logic";
import { useSession } from "../../shared/state/session";
import { EntryCard, EntryRow, PermissionGate } from "../../shared/ui";
import { AiFinderModal } from "./AiFinderModal";

const DepositQuickRegister = lazyForm(() => import("../../finance/deposits/DepositQuickRegister")
  .then(({ DepositQuickRegister }) => DepositQuickRegister));

const StudioQuickRegister = lazyForm(() => import("../../finance/studio/StudioQuickRegister")
  .then(({ StudioQuickRegister }) => StudioQuickRegister));

const CreateBusinessModal = lazyForm(() => import("../../business/shared/order-create/CreateBusinessModal")
  .then(({ CreateBusinessModal }) => CreateBusinessModal));

export function QuickAccess({ onNavigate, onWorkbenchNavigate, onCreated }: {
  onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void;
  onCreated?: () => void | Promise<void>;
  onWorkbenchNavigate?: (path: string) => void;
}) {
  const { can } = useSession();
  const viewInventoryOnly = !canSellInventory(can);
  const [createOpen, setCreateOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [depositOpen, setDepositOpen] = useState(false);
  const [aiSearchOpen, setAiSearchOpen] = useState(false);
  const [createType, setCreateType] = useState<BusinessOrderType>("HS");
  const openCreate = (orderType: BusinessOrderType) => {
    setCreateType(orderType);
    setCreateOpen(true);
  };

  return (
    <>
      <EntryRow>
        <PermissionGate permission="order.create">
          <section className="workbench-entry-group workbench-entry-group--no-accent workbench-entry-group--sell" aria-labelledby="workbench-sell-title">
            <div className="workbench-entry-group__heading"><h3 id="workbench-sell-title">{viewInventoryOnly ? "库存" : "售出"}</h3></div>
            <div className="workbench-entry-group__items">
              <EntryCard tone="primary" eyebrow="主推入口" title={viewInventoryOnly ? "查看库存账号" : "售出库存账号"} onClick={() => onNavigate?.("business", "inventory")} />
            </div>
          </section>
          <section className="workbench-entry-group workbench-entry-group--no-accent workbench-entry-group--self-owned" aria-labelledby="workbench-self-owned-title">
            <div className="workbench-entry-group__heading"><h3 id="workbench-self-owned-title">自营</h3></div>
            <div className="workbench-entry-group__items">
              <EntryCard eyebrow="高频业务" title="自营·回收" onClick={() => openCreate("HS")} />
            </div>
          </section>
          <section className="workbench-entry-group workbench-entry-group--no-accent workbench-entry-group--neutral workbench-entry-group--distribution" aria-labelledby="workbench-distribution-title">
            <div className="workbench-entry-group__heading"><h3 id="workbench-distribution-title">分销</h3></div>
            <div className="workbench-entry-group__items">
              <EntryCard title="提号" onClick={() => openCreate("TH")} />
              <EntryCard title="代挂" onClick={() => openCreate("DG")} />
            </div>
          </section>
        </PermissionGate>
        <PermissionGate permission="deposit.post">
          <section className="workbench-entry-group workbench-entry-group--no-accent workbench-entry-group--studio" aria-labelledby="workbench-studio-title">
            <div className="workbench-entry-group__heading"><h3 id="workbench-studio-title">工作室</h3></div>
            <div className="workbench-entry-group__items"><EntryCard title="工作室收支" onClick={() => setStudioOpen(true)} /><EntryCard title="押金" onClick={() => setDepositOpen(true)} /></div>
          </section>
        </PermissionGate>
        {(can("order.create") || can("wechat.read") || can("artwork.use")) && <section className="workbench-entry-group workbench-entry-group--no-accent workbench-entry-group--tools" aria-labelledby="workbench-tools-title">
            <div className="workbench-entry-group__heading"><h3 id="workbench-tools-title">工具</h3></div>
            <div className="workbench-entry-group__items"><PermissionGate permission="order.create"><EntryCard title="AI 找号" onClick={() => setAiSearchOpen(true)} /></PermissionGate><PermissionGate permission="wechat.read"><EntryCard title="AI获客分析" onClick={() => onWorkbenchNavigate?.("/workbench/acquisition")} /></PermissionGate>
              <PermissionGate permission="artwork.use"><EntryCard title="AI作图" onClick={() => onWorkbenchNavigate?.("/workbench/artwork")} /></PermissionGate>
              <PermissionGate permission="artwork.use"><EntryCard title="AI描述" onClick={() => onWorkbenchNavigate?.("/workbench/artwork/describe")} /></PermissionGate>
            </div>
          </section>}
      </EntryRow>
      {aiSearchOpen && <AiFinderModal open onClose={() => setAiSearchOpen(false)} />}
      {depositOpen && <DepositQuickRegister onClose={() => setDepositOpen(false)} onCreated={onCreated} />}
      {studioOpen && <StudioQuickRegister onClose={() => setStudioOpen(false)} onCreated={onCreated} />}
      {createOpen ? (
        <CreateBusinessModal
          open
          onClose={() => setCreateOpen(false)}
          onCreated={() => onCreated?.()}
          initialOrderType={createType}
        />
      ) : null}
    </>
  );
}
