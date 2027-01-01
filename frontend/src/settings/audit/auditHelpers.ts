/** 审计面板的静态选项与纯函数（拆分自 AuditPanel，保持展示与跳转口径单一来源）。 */
import {
  auditConfigName, HISTORICAL_ACTION_LABELS, isActiveAuditEntityType,
} from "./auditLabels";
import { AUDIT_ACTION_LABEL, ENTITY_TYPE_LABEL } from "../../shared/lib/labels";
import { configurableLabel } from "@/shared/lib/options/optionSets";
import { CONFIG_CENTER_GROUP_ORDER, CONFIG_ENTITY_TYPE_LABEL, CONFIG_GROUP_LABEL, SETTINGS_ITEMS } from "../configCatalog";
import type { AuditLogRow } from "../../shared/api/types/ops";

// 旧对象仍用于历史行归类，筛选菜单和查询只使用在用的配置关联。
export const AUDIT_CONFIG_ITEMS = SETTINGS_ITEMS.map((item) => ({
  ...item, entityTypes: item.entityTypes.filter(isActiveAuditEntityType),
})).filter((item) => item.entityTypes.length || item.optionSetCodes?.length || item.optionFieldScopes?.length);

export const CONFIG_ITEM_OPTIONS = [
  ...[...CONFIG_CENTER_GROUP_ORDER, "ORG", "OPS", "GOV"].map((group) => ({
    label: CONFIG_GROUP_LABEL[group as keyof typeof CONFIG_GROUP_LABEL],
    options: AUDIT_CONFIG_ITEMS.filter((item) => item.group === group)
      .map((item) => ({ value: item.key, label: auditConfigName(item.label) })),
  })).filter((group) => group.options.length),
  { label: "其他", options: [{ value: "__all_option_sets__", label: CONFIG_ENTITY_TYPE_LABEL.option_set }] },
];

export const ENTITY_TYPE_VALUES = Object.keys({ ...ENTITY_TYPE_LABEL, ...CONFIG_ENTITY_TYPE_LABEL });

const STATUS_ACTION_FILTER_LABEL: Record<string, string> = {
  POOL_DISABLE: "启用或停用资金账户",
  GAME_TYPE_DISABLE: "启用或停用游戏类型",
  ORDER_TYPE_DISABLE: "启用或停用业务类型",
  GAME_TYPE_DEFAULT: "设置或取消默认游戏类型",
};

export function actionFilterLabel(value: string): string {
  const code = value.toUpperCase();
  if (STATUS_ACTION_FILTER_LABEL[code]) return STATUS_ACTION_FILTER_LABEL[code];
  const configured = configurableLabel("AUDIT_ACTION", value, AUDIT_ACTION_LABEL);
  // 历史词典里有把编码原样当作名称的条目。
  const label = configured === value ? HISTORICAL_ACTION_LABELS.get(code) ?? AUDIT_ACTION_LABEL[code] ?? value : configured;
  if (label === "删除" && code === "ACCOUNT_DELETE") return "删除账号";
  if (label === "删除" && code === "ORDER_DELETE") return "删除订单";
  if (label === "取消" && code === "ORDER_CANCEL") return "取消订单";
  return label;
}

/**
 * 审计「处理」落点：跳到对应业务页，用页面内已有的正规操作处理。
 * 审计记录本身只读（BAS-05-03），此处只生成导航链接，绝不改数据。
 * 取消类操作在系统里没有反向回退（终态），唯一合规路径是重新建单入库，
 * 故文案用「重新入库」而非「撤销」，避免误解为回退历史。
 * 无明确业务落点的类型返回 null，显示为「—」。
 */
export function recoveryTarget(row: AuditLogRow): { href: string; label: string } | null {
  const entityType = row.entity_type ?? "";
  const id = (row.entity_id ?? "").trim();
  if (!id) return null;
  if (["inventory_cancel", "sale_cancel"].includes(entityType)) {
    return { href: "/#/workbench", label: "重新入库" };
  }
  const orderNo = id.split("-")[0];
  if (["order", "order_event", "order_participant"].includes(entityType)) {
    return { href: `/#/business/ledger?keyword=${encodeURIComponent(orderNo)}`, label: "去处理" };
  }
  if (entityType === "account") {
    return { href: `/#/business/inventory?keyword=${encodeURIComponent(id)}`, label: "去处理" };
  }
  if (entityType === "transfer") {
    return { href: `/#/funds?tab=cashflows&keyword=${encodeURIComponent(id)}`, label: "去处理" };
  }
  if (["cashflow", "rebate_record"].includes(entityType)) {
    // 直达资金明细并预填订单号/流水号搜索，免去手动切 tab、找流水。
    return { href: `/#/funds?tab=cashflows&keyword=${encodeURIComponent(orderNo)}`, label: "去处理" };
  }
  // 后端资金账户审计写 "Pool"（类名），历史数据/选项另有小写 "pool"，两种都要能跳。
  if (entityType === "pool" || entityType === "Pool") {
    return { href: "/#/funds", label: "去处理" };
  }
  if (entityType === "deposit") {
    return { href: `/#/funds?tab=deposits&record_id=${encodeURIComponent(id)}`, label: "去处理" };
  }
  if (entityType === "reconciliation") {
    return { href: `/#/funds?tab=reconciliations&record_id=${encodeURIComponent(id)}`, label: "去处理" };
  }
  if (entityType === "lead") {
    return { href: `/#/customers/leads/by-number/${encodeURIComponent(id)}`, label: "去处理" };
  }
  if (entityType === "counterparty") {
    return { href: `/#/customers/counterparties/by-number/${encodeURIComponent(id)}`, label: "去处理" };
  }
  if (entityType === "customer") {
    return { href: "/#/customers", label: "去处理" };
  }
  return null;
}

export function auditActionLabel(row: AuditLogRow): string {
  const action = row.action?.toUpperCase() ?? "";
  const after = row.after && typeof row.after === "object" ? row.after as Record<string, unknown> : {};
  if (action === "PROFIT_ALLOCATION_SET") {
    if (after.change_kind === "EDIT") return "修改分润";
    if (after.change_kind === "CANCEL") return "取消分润";
    if (after.change_kind === "RESCALE") return "规则自动重算";
    if (after.change_kind === "SET") return "设置分润";
  }
  if (action === "POOL_DISABLE") {
    if (after.status === "ACTIVE") return "启用资金账户";
    if (after.status === "DISABLED") return "停用资金账户";
    return "变更资金账户状态";
  }
  if (action === "GAME_TYPE_DISABLE" || action === "ORDER_TYPE_DISABLE") {
    const name = action === "GAME_TYPE_DISABLE" ? "游戏类型" : "业务类型";
    if (after.is_active === true) return `启用${name}`;
    if (after.is_active === false) return `停用${name}`;
    return `变更${name}状态`;
  }
  if (action === "GAME_TYPE_DEFAULT") {
    if (after.is_default === true) return "设置默认游戏类型";
    if (after.is_default === false) return "取消默认游戏类型";
    return "变更游戏类型默认状态";
  }
  return actionFilterLabel(row.action ?? "");
}
