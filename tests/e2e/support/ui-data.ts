import panels from "../../fixtures/shared/ui/panels.json";
import business from "../../fixtures/shared/ui/business.json";
import contacts from "../../fixtures/shared/ui/customer.json";
import fields from "../../fixtures/shared/ui/formFields.json";
import options from "../../fixtures/shared/ui/options.json";
import workspace from "../../fixtures/shared/ui/workspace.json";

export const uiExample = "示例游戏";
const { customer, party } = contacts;
const lead = { id: 3, customer_id: customer.id, customer_display_name: customer.display_name,
  lead_no: "XQ0103", request_type: "FIND_ACCOUNT", status: "OPEN", target: "示例需求", created_at: "2026-10-17T10:00:00" };
export const uiContacts = { customer, party, lead };
function order(id: number) {
  const row = business.orders.items.find(x => x.id === id)!;
  return { id, number: row.order_no, account: row.account_game_account };
}
function contract(id: number) {
  return { ...order(id), contract: business.installments.items.find(x => x.order_id === id)!.inst_no };
}
export const uiOrders = { stock: order(11), listed: order(12), sold: order(13), due: contract(14), settled: contract(15) };
const hero = { id: 1, game_id: 1, name: uiExample, aliases: [], kind: "hero", is_active: true, revision: 1, hero_id: null };
const skin = { ...hero, id: 2, name: uiExample + "皮肤", kind: "skin", hero_id: 1 };
const page = (items: unknown[] = []) => ({ items, total: items.length, limit: 20, offset: 0 });
const responses: Record<string, unknown> = {
  ...workspace, ...business, ...panels,
  "audit-logs": page(), "audit-logs/actions": page(), "audit-logs/actors": page(), "audit-logs/entity-types": page(),
  cashflows: { ...page(), total_in: "0.00", total_out: "0.00", count_in: 0, count_out: 0 },
  "order-imports/history": page(), "wechat/sync-tasks": page(), "audit-logs/entity-ids": page(),
  health: { status: "ok", app_version: "1.7.9" },
  "option-sets": { items: options },
  "order-form-fields/device-layouts": {}, "order-form-fields/section-labels": {}, "order-form-fields/section-layouts": {},
  "list-columns": [], "notifications/inbox": { items: [], next_cursor: null }, "notifications/profit-details": [],
  customers: page([customer]), "customers/options": [customer], "customers/summary": { total_count: 1, month_count: 1, today_count: 1 },
  ["customers/" + customer.id]: customer,
  ["customers/" + customer.id + "/detail"]: { customer, overview: {}, business: [], orders: [], leads: [lead], installments: [], cashflows: [] },
  "counterparties/page": page([party]), "counterparties/options": [party], counterparties: [party],
  ["counterparties/" + party.id]: party,
  ["leads/" + lead.id]: lead,
  ["leads/" + lead.id + "/followups"]: [],
  "leads/page": page([lead]), "leads/summary": { total_count: 1, open_count: 1 },
  "payroll/projects": [{ id: 1, name: uiExample, kind: "BONUS", active: true }],
  "payroll/period": { start: "2026-11-16", end: "2026-12-15" },
  users: [workspace["auth/me"]], teams: [], roles: [],
};

export function uiResponse(path: string, query: URLSearchParams) {
  if (/^wechat\/customers\/\d+\/latest-followup$/.test(path)) return null;
  const keyword = query.get("keyword")?.trim().toLowerCase();
  if (keyword && path === "orders") {
    return page(business.orders.items.filter(row =>
      [row.order_no, row.account_game_account].some(value => value.toLowerCase().includes(keyword))));
  }
  if (keyword && path === "stocks/inventory/ledger") {
    const ledger = business["stocks/inventory/ledger"];
    const items = ledger.items.filter(({ account }) =>
      [account.source_order_no, account.game_account].some(value => value.toLowerCase().includes(keyword)));
    return { ...ledger, items, total: items.length, facet_total: items.length };
  }
  if (path === "reports/analysis") return query.has("limit") ? page() : [];
  if (path === "order-form-fields") return fields
    .map((field, id) => ({ id: id + 1, is_active: true, sort_order: id, options: [], ...field }))
    .filter(field => field.order_type_code === query.get("order_type_code"));
  if (path === "game-types/1/catalog/heroes") return [{ id: hero.id, name: hero.name }];
  if (path === "game-types/1/catalog") {
    const kind = query.get("kind");
    return kind ? { ...page(kind === "skin" ? [skin] : [hero]), counts: { hero: 1, skin: 1 }, heroes: [hero] } : [hero, skin];
  }
  if (path.startsWith("option-sets/")) return responses[path] ?? options.find(x => x.code === path.split("/")[1]);
  if (path === "orders/14") {
    const target = business.installments.items.find(row => row.order_id === 14)!;
    return { ...business["orders/14"], installment_cancel_target: target };
  }
  if (Object.hasOwn(responses, path)) return responses[path];
  const detail = /^orders\/(\d+)(?:\/ledger-row)?$/.exec(path);
  if (detail) return business.orders.items.find(x => x.id === Number(detail[1]));
  return undefined;
}
