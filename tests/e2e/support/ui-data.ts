import panels from "../../fixtures/shared/ui/panels.json";
import business from "../../fixtures/shared/ui/business.json";
import contacts from "../../fixtures/shared/ui/customer.json";
import fields from "../../fixtures/shared/ui/formFields.json";
import options from "../../fixtures/shared/ui/options.json";
import workspace from "../../fixtures/shared/ui/workspace.json";

const uiExample = "示例游戏";
const { customer, party } = contacts;
const lead = { id: 3, customer_id: customer.id, customer_display_name: customer.display_name,
  lead_no: "XQ0103", request_type: "FIND_ACCOUNT", status: "OPEN", target: "示例需求", created_at: "2026-10-17T10:00:00" };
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
  "notifications/revision": { revision: "ui-fixture-1" },
  "list-columns": [], "notifications/todo-counts": { sale: 0, contract: 0, funds: 0 }, "notifications/inbox": { items: [], next_cursor: null }, "notifications/profit-details": [],
  "reconciliations/proof-checks": { items: [], total: 0 },
  "reconciliations/proof-checks/count": { total: 0 },
  customers: page([customer]), "customers/options": [customer], "customers/summary": { total_count: 1, month_count: 1, today_count: 1 },
  ["customers/" + customer.id]: customer,
  ["customers/" + customer.id + "/detail"]: { customer, overview: {}, business: [], orders: [], leads: [lead], installments: [], cashflows: [] },
  "counterparties/page": page([party]), "counterparties/options": [party], counterparties: [party],
  ["counterparties/" + party.id]: party,
  ["leads/" + lead.id]: lead,
  ["leads/" + lead.id + "/followups"]: [],
  "leads/page": page([lead]), "leads/summary": { total_count: 1, open_count: 1 },
  "payroll/projects": [{ id: 1, name: uiExample, kind: "BONUS", active: true }],
  "payroll/period": { start: "2026-11-16", end: "2026-12-15",
    salary: panels["payroll/periods/2026-11-16"], projects: [{ id: 1, name: uiExample, kind: "BONUS", active: true }] },
  "reports/payroll-expenses": {items:[],people:[],total:{gross:"0.00",deduction:"0.00",net:"0.00"}},
  "ai-configuration": {provider:"deepseek",model:"deepseek-flash",has_api_key:false},
  "ai-search-configuration": {website_url:""},
  "artwork-settings/devices": [],
  "artwork-settings/configuration": {revision:0,mode:"CLOUD",providers:{},models:[]},
  "artwork-settings/model-selection": {revision:"1",values:{acquisition:"",artwork:"",description:"",finder:""},choices:[],default_model:"未配置"},
  "artwork/description-training": page(), "artwork/samples": page(),
  "wechat/recognition-settings": {enabled:false},
  "profit-allocation/rules": [], "profit-allocation/start-date": {start_date:null}, sequences: [],
  users: [workspace["auth/me"]], teams: [], roles: [],
};

function formFields(scope: string | null) {
  return fields
    .map((field, id) => ({ id: id + 1, is_active: true, sort_order: id, options: [], ...field }))
    .filter(field => field.order_type_code === scope);
}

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
  if (/^ai-training\/(finder|artwork|description|acquisition)$/.test(path)) return {
    items:[],stats:{total:0,pending:0,approved:0,withdrawn:0,adopted:0,corrected:0,evaluated:0,accurate:0,
      accuracy:null,adoption_rate:null,correction_rate:null},
  };
  if (path === "reports/analysis") return query.has("limit") ? page() : [];
  if (path === "order-form-fields") return formFields(query.get("order_type_code"));
  if (path === "order-form-fields/shortcuts") {
    return Object.fromEntries(query.getAll("scopes").map(scope => [scope, { fields: formFields(scope), labels: {} }]));
  }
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
