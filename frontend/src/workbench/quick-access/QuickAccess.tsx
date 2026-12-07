import { lazy, Suspense, useState } from "react";
import { Modal } from "antd";
import type { BusinessOrderType } from "../../shared/api/types/orders";
import type { BusinessCenterEntryTab } from "../../business/businessCenter";
import { canSellInventory } from "../../business/shared/inventory/inventory-logic";
import { useSession } from "../../shared/state/session";
import { EntryCard, EntryRow, PermissionGate } from "../../shared/ui";

const DepositQuickRegister = lazy(() => import("../../finance/deposits/DepositQuickRegister")
  .then(({ DepositQuickRegister }) => ({ default: DepositQuickRegister })));

const StudioQuickRegister = lazy(() => import("../../finance/studio/StudioQuickRegister")
  .then(({ StudioQuickRegister }) => ({ default: StudioQuickRegister })));

const CreateBusinessModal = lazy(() => import("../../business/shared/order-create/CreateBusinessModal")
  .then(({ CreateBusinessModal }) => ({ default: CreateBusinessModal })));

export function QuickAccess({ onNavigate, onCreated }: {
  onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void;
  onCreated?: () => void | Promise<void>;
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
        <PermissionGate permission="order.create">
          <section className="workbench-entry-group workbench-entry-group--no-accent workbench-entry-group--tools" aria-labelledby="workbench-tools-title">
            <div className="workbench-entry-group__heading"><h3 id="workbench-tools-title">工具</h3></div>
            <div className="workbench-entry-group__items"><EntryCard title="AI 找号" onClick={() => setAiSearchOpen(true)} /></div>
          </section>
        </PermissionGate>
      </EntryRow>
      <Modal title="AI 找号" open={aiSearchOpen} onCancel={() => setAiSearchOpen(false)} footer={null}>
        <p>AI 找号功能尚未接入，敬请期待。</p>
      </Modal>
      {depositOpen && <Suspense fallback={<div role="status">正在打开登记表单…</div>}><DepositQuickRegister onClose={() => setDepositOpen(false)} onCreated={onCreated} /></Suspense>}
      {studioOpen && <Suspense fallback={<div role="status">正在打开登记表单…</div>}><StudioQuickRegister onClose={() => setStudioOpen(false)} onCreated={onCreated} /></Suspense>}
      {createOpen ? (
        <Suspense fallback={<div role="status">正在打开建单表单…</div>}>
          <CreateBusinessModal
            open
            onClose={() => setCreateOpen(false)}
            onCreated={() => onCreated?.()}
            initialOrderType={createType}
          />
        </Suspense>
      ) : null}
    </>
  );
}
