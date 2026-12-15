import { H5AccountCard } from "@h5/business/shared/H5AccountCard";
import type { InventoryOrderRow } from "@/business/inventory/InventoryPanel/types";
import { OrderPartyLinks } from "@/business/shared/order_detail/OrderPartyLinks";
import { inventoryAgeLevel, type InventoryAgeLevels } from "@/shared/lib/inventoryAgeLevels";
import { MoneyText } from "@/shared/ui";

export function H5InventoryListRow({ row, visible, gameLabel, ageLevels, loading, onOpen }: {
  row: InventoryOrderRow;
  visible: ReadonlySet<string>;
  gameLabel: (value: string) => string;
  ageLevels: InventoryAgeLevels;
  loading: boolean;
  onOpen: () => void;
}) {
  const game = visible.has("account_game_type") && row.account_game_type ? gameLabel(row.account_game_type) : "";
  const account = visible.has("account_game_account") && row.account_game_account;
  const age = visible.has("inventory_age") ? row.account.inventory_age_days : null;
  const identifiers = [visible.has("stock_no") && row.stock_no, visible.has("order_no") && row.order_no].filter(Boolean).join(" · ");

  const footer = visible.has("customers") && (row.customers?.length || row.counterparties?.length)
    ? <span className="inventory-h5-row__customer"><OrderPartyLinks customers={row.customers} counterparties={row.counterparties} mobile /></span>
    : null;
  return <H5AccountCard className="inventory-h5-row" game={game} account={account}
    fallback="库存详情" loading={loading} onOpen={onOpen} footer={footer}>
    <span className="inventory-h5-row__age" data-age-level={inventoryAgeLevel(age, ageLevels) ?? undefined}>{age != null && `在手 ${age} 天`}</span>
    <span className="inventory-h5-row__ids">{identifiers}</span>
    {visible.has("cost_amount") && <span className="inventory-h5-row__cost"><span className="inventory-h5-row__cost-label">成本 </span><MoneyText value={row.cost_amount} /></span>}
  </H5AccountCard>;
}
