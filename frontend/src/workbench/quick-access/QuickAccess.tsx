import { ShoppingCartOutlined, SyncOutlined, IdcardOutlined, ShopOutlined, WalletOutlined,
  SafetyCertificateOutlined, SearchOutlined, TeamOutlined, PictureOutlined, FileTextOutlined } from "@ant-design/icons";
import { lazyForm } from "../../shared/ui/LazyForm";
import { useState } from "react";
import type { BusinessOrderType } from "../../shared/api/types/orders";
import type { BusinessCenterEntryTab } from "../../business/businessCenter";
import { shortcutGroups } from "../preferences/workbenchLayout";
import { useSession } from "../../shared/state/session";
import { EntryCard, EntryRow } from "../../shared/ui";
import { AiFinderModal } from "./AiFinderModal";

const shortcutIcons = {
  sell: ShoppingCartOutlined, HS: SyncOutlined, TH: IdcardOutlined, DG: ShopOutlined,
  studio: WalletOutlined, deposit: SafetyCertificateOutlined, finder: SearchOutlined,
  acquisition: TeamOutlined, artwork: PictureOutlined, describe: FileTextOutlined,
};

const DepositQuickRegister = lazyForm(() => import("../../finance/deposits/DepositQuickRegister")
  .then(({ DepositQuickRegister }) => DepositQuickRegister));

const StudioQuickRegister = lazyForm(() => import("../../finance/studio/StudioQuickRegister")
  .then(({ StudioQuickRegister }) => StudioQuickRegister));

const CreateBusinessModal = lazyForm(() => import("../../business/shared/order-create/CreateBusinessModal")
  .then(({ CreateBusinessModal }) => CreateBusinessModal));

export function QuickAccess({ onNavigate, onWorkbenchNavigate, onCreated, hidden = [], mobile = false }: {
  hidden?: string[];
  mobile?: boolean;
  onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void;
  onCreated?: () => void | Promise<void>;
  onWorkbenchNavigate?: (path: string) => void;
}) {
  const { can } = useSession();
  const groups = shortcutGroups(can, mobile)
    .map(group => ({ ...group, items: group.items.filter(item => !hidden.includes(item.id)) }))
    .filter(group => group.items.length);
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
    sell: () => onNavigate?.("business", "inventory"),
    HS: () => openCreate("HS"),
    TH: () => openCreate("TH"),
    DG: () => openCreate("DG"),
    studio: () => setStudioOpen(true),
    deposit: () => setDepositOpen(true),
    finder: () => setAiSearchOpen(true),
    acquisition: () => onWorkbenchNavigate?.("/workbench/acquisition"),
    artwork: () => onWorkbenchNavigate?.("/workbench/artwork"),
    describe: () => onWorkbenchNavigate?.("/workbench/artwork/describe"),
  };
  return (
    <>
      {!!groups.length && !mobile && <div className="workbench-dock">
        {groups.flatMap(group => group.items.map(item => {
          const Icon = shortcutIcons[item.id];
          return <button type="button" key={item.id} aria-label={item.label} title={item.label} onClick={actions[item.id]}>
            <Icon className={`dock-icon dock-icon--${item.id}`} aria-hidden />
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
                tone={item.id === "sell" ? "primary" : "plain"}
                eyebrow={item.id === "sell" ? "主推入口" : item.id === "HS" ? "高频业务" : undefined}
                onClick={actions[item.id]} />)}
            </div>
          </section>
        ))}
      </EntryRow>}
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
