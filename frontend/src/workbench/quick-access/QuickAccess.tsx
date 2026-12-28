import { ShortcutIcon } from "./ShortcutIcon";
import { lazyForm } from "../../shared/ui/LazyForm";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { AiAcquisitionPage, ArtworkPage, WeiboPublisherPage } from "./shortcutPages";
import { prefetchOnIntent } from "@/app/pagePrefetch";
import { useShortcutWarmup } from "./useShortcutWarmup";
import { useState } from "react";
import type { BusinessOrderType } from "../../shared/api/types/orders";
import type { BusinessCenterEntryTab } from "../../business/businessCenter";
import { shortcutGroups } from "../preferences/workbenchLayout";
import { useSession } from "../../shared/state/session";
import { EntryCard, EntryRow } from "../../shared/ui";

function opening({ onClose }: { onClose: () => void }) {
  return <FeatureModal presentation="notice" open title="正在打开表单…" footer={null} onCancel={onClose}>
    <div role="status" className="quick-opening">正在加载…</div>
  </FeatureModal>;
}

const AiFinderModal = lazyForm(() => import("../ai_finder/AiFinderModal")
  .then(({ AiFinderModal }) => AiFinderModal), opening);

const DepositQuickRegister = lazyForm(() => import("../../finance/deposits/DepositQuickRegister")
  .then(({ DepositQuickRegister }) => DepositQuickRegister), opening);

const StudioQuickRegister = lazyForm(() => import("../../finance/studio/StudioQuickRegister")
  .then(({ StudioQuickRegister }) => StudioQuickRegister), opening);

const CreateBusinessModal = lazyForm(() => import("../../business/shared/order-create/CreateBusinessModal")
  .then(({ CreateBusinessModal }) => CreateBusinessModal), opening);

const shortcuts = {
  HS: CreateBusinessModal, TH: CreateBusinessModal, DG: CreateBusinessModal,
  studio: StudioQuickRegister, deposit: DepositQuickRegister, finder: AiFinderModal,
  acquisition: AiAcquisitionPage, artwork: ArtworkPage, describe: ArtworkPage, weibo: WeiboPublisherPage,
};

export function QuickAccess({ warmupEnabled = true, onNavigate, onWorkbenchNavigate, onCreated, hidden = [], mobile = false }: {
  warmupEnabled?: boolean;
  hidden?: string[];
  mobile?: boolean;
  onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void;
  onCreated?: () => void | Promise<void>;
  onWorkbenchNavigate?: (path: string) => void;
}) {
  const { can, dataOwnerKey } = useSession();
  const groups = shortcutGroups(can, mobile)
    .map(group => ({ ...group, items: group.items.filter(item => !hidden.includes(item.id)) }))
    .filter(group => group.items.length);
  useShortcutWarmup(warmupEnabled ? groups.flatMap(group => group.items.map(item => item.id)).join(",") : "", dataOwnerKey, shortcuts);
  const [createOpen, setCreateOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [depositOpen, setDepositOpen] = useState(false);
  const [aiSearchOpen, setAiSearchOpen] = useState(false);
  const [createType, setCreateType] = useState<BusinessOrderType>("HS");
  const openCreate = (orderType: BusinessOrderType) => {
    setCreateType(orderType);
    setCreateOpen(true);
  };

  const actions = {
    sell: () => {
      prefetchOnIntent("business", can);
      onNavigate?.("business", "inventory");
    },
    HS: () => openCreate("HS"),
    TH: () => openCreate("TH"),
    DG: () => openCreate("DG"),
    studio: () => setStudioOpen(true),
    deposit: () => setDepositOpen(true),
    finder: () => setAiSearchOpen(true),
    acquisition: () => onWorkbenchNavigate?.("/workbench/acquisition"),
    artwork: () => onWorkbenchNavigate?.("/workbench/artwork"),
    describe: () => onWorkbenchNavigate?.("/workbench/artwork/describe"),
    weibo: () => onWorkbenchNavigate?.("/workbench/weibo"),
  };
  return (
    <>
      {!!groups.length && !mobile && <div className="workbench-dock" role="group" aria-label="快捷操作">
        {groups.flatMap(group => group.items.map(item => {
          return <button type="button" key={item.id} aria-label={item.label} title={item.label} onClick={actions[item.id]}>
            <ShortcutIcon id={item.id} />
            {item.id === "sell" ? group.label : item.label}
          </button>;
        }))}
      </div>}
      {!!groups.length && mobile && <EntryRow>
        {groups.map(group => (
          <section key={group.id} aria-labelledby={`workbench-${group.id}-title`}
            className={`workbench-entry-group workbench-entry-group--no-accent workbench-entry-group--${group.id}${group.id === "distribution" ? " workbench-entry-group--neutral" : ""}`}>
            <div className="workbench-entry-group__heading"><h3 id={`workbench-${group.id}-title`}>{group.label}</h3></div>
            <div className="workbench-entry-group__items">
              {group.items.map(item => <EntryCard key={item.id} title={item.label}
                icon={<ShortcutIcon id={item.id} mobile />}
                tone={item.id === "sell" ? "primary" : "plain"}
                eyebrow={item.id === "sell" ? "主推入口" : item.id === "HS" ? "高频业务" : undefined}
                onClick={actions[item.id]} />)}
            </div>
          </section>
        ))}
      </EntryRow>}
      {aiSearchOpen && <AiFinderModal open mobile={mobile} onClose={() => setAiSearchOpen(false)} />}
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
