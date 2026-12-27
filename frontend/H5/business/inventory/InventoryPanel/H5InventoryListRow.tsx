import type { ReactNode } from "react";
import { H5AccountCard } from "@h5/business/shared/H5AccountCard";
import type { InventoryOrderRow } from "@/business/inventory/InventoryPanel/types";
import { OrderPartyLinks } from "@/business/shared/order_detail/OrderPartyLinks";
import { inventoryAgeLevel, type InventoryAgeLevels } from "@/shared/lib/inventory/inventoryAgeLevels";
import { StatusTag } from "@/shared/ui/StatusTag";
import { H5CardAmount } from "@h5/shared/ui/H5CardList";
import { INVENTORY_AGE_COLOR } from "@/business/shared/inventory/inventory-logic";

export function H5InventoryListRow({ row, icon, visible, gameLabel, ageLevels, loading, actions, onOpen }: {
  row: InventoryOrderRow;
  icon?: string | null;
  visible: ReadonlySet<string>;
  gameLabel: (value: string) => string;
  ageLevels: InventoryAgeLevels;
  loading: boolean;
  actions?: ReactNode;
  onOpen?: () => void;
}) {
  const game = visible.has("account_game_type") && (row.account_game_type_label || (row.account_game_type && gameLabel(row.account_game_type)));
  const account = visible.has("account_game_account") && row.account_game_account;
  const age = visible.has("inventory_age") ? row.account.inventory_age_days : null;
  const showCost = visible.has("cost_amount");
  const level = row.account.inventory_age_level;
  const tone = level ? INVENTORY_AGE_COLOR[level] : inventoryAgeLevel(age, ageLevels);
  const identifiers = [visible.has("stock_no") && row.stock_no, visible.has("order_no") && row.order_no].filter(Boolean).join("·");

  const footer = visible.has("customers") && (row.customers?.length || row.counterparties?.length)
    ? <span className="inventory-h5-row__customer"><OrderPartyLinks customers={row.customers} counterparties={row.counterparties} mobile /></span>
    : null;
  return <H5AccountCard className="inventory-h5-row" game={game} icon={icon} account={account}
    fallback="库存详情" loading={loading} onOpen={onOpen} footer={footer}
    status={(age != null || showCost || actions) && <>
      {age != null && <StatusTag status="IN_STOCK" label={`在手 ${age} 天`} color={tone === "yellow" ? "orange" : tone ?? "default"} />}
      {showCost && <H5CardAmount label="成本" value={row.cost_amount} />}
      {!onOpen && actions}
    </>}>
    {identifiers && <span className="h5-card-meta h5-card-meta--compact">
      <span className="h5-card-number">{identifiers}</span>
    </span>}
  </H5AccountCard>;
}
