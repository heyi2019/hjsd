import type { FormScope, ListScopeConfig } from "@/shared/api/types/forms";
import { INSTALLMENT_OPERATION_LABEL, USER_ROLE_LABEL } from "@/shared/lib/labels";

// 仅限制动作筛选。历史行仍用完整字典，不能因数据库存在旧记录而重新开放选项。
export const HISTORICAL_ACTION_LABELS = new Map([
  ["CONTACT_READ", "查看联系人"],
  ["IMPORT_COMMIT", "确认导入批次"],
  ["IMPORT_LAND", "导入落库"],
  ["IMPORT_MAP", "映射导入行"],
  ["IMPORT_MARK_UNLINKED", "标记单边划转"],
  ["IMPORT_REJECT", "驳回导入批次"],
  ["IMPORT_ROLLBACK", "回滚导入批次"],
  ["IMPORT_SKIP", "跳过导入行"],
  ["ORDER_LINK_CREATE", "新建订单关联"],
  ["ORDER_LINK_DELETE", "删除订单关联"],
  ["QUALITY_ISSUE_CLOSE", "关闭质量工单"],
  ["QUALITY_ISSUE_CREATE", "新建质量工单"],
  ["QUALITY_ISSUE_UPDATE", "更新质量工单"],
  ["WECHAT_BIND", "绑定微信"],
  ["WECHAT_UNBIND", "解绑微信"],
]);

const INACTIVE_AUDIT_ACTIONS = new Set([
  ...HISTORICAL_ACTION_LABELS.keys(),
  "INSTALLMENT_PAYMENT_PENDING",
  "INSTALLMENT_PAYMENT_LINK",
  "INSTALLMENT_PAYMENT_PENDING_CANCEL",
  "INSTALLMENT_CANCEL_PENDING",
  "INSTALLMENT_CANCEL_PENDING_DISCARD",

  "PAYROLL_ADJUSTMENT", "PAYROLL_ADJUSTMENT_DELETE", "PAYROLL_PAYMENT_VOID",
  "WECHAT_ATTACHMENT_UPLOAD",
  "ACCOUNT_DELETE", "ORDER_DELETE", "EVENT_CREATE",
  "DEPOSIT_DELETE", "DEPOSIT_CANCEL",
  "REBATE_DELETE", "REBATE_SETTLE", "REBATE_REVERSE", "REBATE_VOID", "REBATE_RETURN",
  "CASHFLOW_REVERSE", "FIELD_DEFINITION_CHANGE", "EXCEPTION_APPROVE",
  "ROUTE_UPDATE", "DEV_NOTE_NORMALIZE", "DEV_LABEL_NORMALIZE", "IMPORT_CORRECTION",
]);

export function isActiveAuditAction(action: string) {
  return !INACTIVE_AUDIT_ACTIONS.has(action.toUpperCase());
}

// 固定词典和历史记录合并后统一过滤，记录本身仍使用原类型对应的中文名。
const INACTIVE_AUDIT_ENTITY_TYPES = new Set([
  "ai_finder_glossary", "migration", "rebate",
  "payroll_adjustment", "OrderTypePool", "dictionary_migration", "company_profit_settings",
]);

export function isActiveAuditEntityType(value: string) {
  return Boolean(value) && value !== "Seed" && !INACTIVE_AUDIT_ENTITY_TYPES.has(value);
}

export function isSelectableAuditEntityType(value: string) {
  // 系统初始化不提供筛选，资金账户用 pool 同时查询两种大小写。
  return value !== "Pool" && isActiveAuditEntityType(value);
}

const AUDIT_OBJECT_NAMES = new Map([
  ["openai_network:OPENAI_NETWORK", "开放人工智能平台网络配置"],
  ["wechat_collector_settings:WECHAT_COLLECTOR_SESSION", "微信助手登录设置"],
  ["wechat_recognition_settings:WECHAT_RECOGNITION_SETTINGS", "微信识别设置"],
  ["wechat_batch_settings:WECHAT_BATCH_ANALYSIS_SETTINGS", "微信自动分析设置"],
  ["wechat_lead_rules:WECHAT_LEAD_RULES", "微信获客规则"],
  ["option_set:WECHAT_FOLLOWUP_STATUS", "微信跟进状态"],
  ["Seed:M0", "初始数据"],
  ["ai_finder_glossary:AI_FINDER_GLOSSARY", "找号词库"],
  ["ai_configuration:AI_DEEPSEEK_CONFIGURATION", "深度求索配置"],
  ["ai_model_selection:AI_MODEL_SELECTION", "模型选择"],
  ["ai_search_configuration:AI_SEARCH_WEBSITE", "找号网站"],
  ["dictionary_migration:CONSIGNMENT_CODE_MIGRATION_V1", "寄售编码迁移第一版"],
  ["dictionary_migration:DICTIONARY_CODE_MIGRATION_V1", "字典编码迁移第一版"],
  ["ai_finder_training_release:honor_of_kings_20261215", "王者荣耀 · 2026-12-15"],
  ["Pool:order", "资金账户排序"],
  ["pool:order", "资金账户排序"],
  ["GameTypeOption:order", "游戏类型排序"],
  ["OrderTypeDef:order", "业务类型排序"],
  ["wechat_sync_task_list:list", "列表"],
  ["profit_allocation_rule:start_date", "分润起算日期"],
  ["list_export:CASHFLOW", "资金流水"],
  ["list_export:CUSTOMER", "客户列表"],
  ["list_export:INVENTORY", "库存台账"],
  ["list_export:INSTALLMENT", "分期合约"],
  ["list_export:LEDGER", "订单台账"],
  ["list_column_config:AUDIT_LOG", "审计记录"],
  ["list_column_config:COUNTERPARTY", "合作方"],
  ["list_column_config:CUSTOMER", "客户"],
  ["list_column_config:DEPOSITS", "押金"],
  ["list_column_config:INSTALLMENT", "分期合约"],
  ["list_column_config:INVENTORY", "库存台账"],
  ["list_column_config:LEAD", "需求"],
  ["list_column_config:LEDGER", "订单台账"],
  ["list_column_config:REBATE_DETAIL", "返点明细"],
  ["list_column_config:RECONCILIATIONS", "对账"],
  ["option_set:BUSINESS_OVERVIEW_REMINDERS", "业务提醒"],
  ["option_set:BUSINESS_PERIOD", "当期设置"],
  ["option_set:BUSINESS_DICTIONARY_TEXT", "业务字典"],
  ["option_set:WORKBENCH_DAY_SCHEDULE", "欢迎语与背景"],
  ["option_set:SYSTEM_BRANDING", "系统名称与 Logo"],
  ["option_set:COMPENSATION_TYPE", "赔付类型"],
  ["option_set:COUNTERPARTY_TYPE", "合作方类型"],
  ["option_set:INTERMEDIARY_PLATFORM", "中介平台"],
  ["option_set:CUSTOMER_SOURCE", "客户来源"],
  ["option_set:CUSTOM_FIELD_DICTIONARIES", "自定义字段词典"],
  ["option_set:INTERMEDIARY_TYPE", "中介类型"],
  ["option_set:LEAD_TYPE", "需求类型"],
  ["option_set:POOL_TYPE", "历史资金账户用途类型"],
  ["option_set:STUDIO_EXPENSE_ITEM", "工作室支出科目"],
  ["option_set:STUDIO_INCOME_ITEM", "工作室收入科目"],
  ["option_set:SUPPLIER_SOURCE", "供应商来源"],
  ["order_form_field:DG.business_proof_images", "代挂业务凭证"],
  ["order_form_field:HS.business_proof_images", "回收业务凭证"],
  ["order_form_field:TH.business_proof_images", "提号业务凭证"],
]);

const SYSTEM_ACTORS = new Map([
  ["release", "发布程序"],
  ["system", "系统"],
  ["local-sync", "本地同步"],
  ["migration", "数据迁移"],
  ["artwork-executor", "作图执行器"],
  ["cloud", "云端"],
  ["codex", "编程助手"],
  ["codex-local", "本地编程助手"],
  ["codex_catalog_import", "编程助手资料导入"],
  ["dev-data-cleanup", "开发数据清理"],
  ["dev-data-maintenance", "开发数据维护"],
  ["dev-h5-fixture", "移动端测试数据"],
  ["dev-maintenance", "开发维护"],
  ["dev-name-normalization", "名称规范化"],
  ["local-dictionary-migration", "本地字典迁移"],
]);

export function auditActorName(name: string) {
  return SYSTEM_ACTORS.get(name) ?? name;
}

export function auditActorOption(username: string, name: string) {
  return SYSTEM_ACTORS.get(name) ?? (name === username || username === "admin" ? name : `${name} · ${username}`);
}

const TRAINING_NAMES = new Map([
  ["AI_TRAINING_FINDER", "找号训练样本"],
  ["AI_TRAINING_ACQUISITION", "获客训练样本"],
  ["AI_TRAINING_ARTWORK", "作图训练样本"],
  ["AI_TRAINING_DESCRIPTION", "描述训练样本"],
]);

const DEVICES = new Map([["h5", "手机端"], ["pc", "电脑端"]]);

/** 列表和中文检索共用同一份名称。表单、报表的可用范围来自已加载的注册表。 */
export function auditObjectNames(forms: readonly FormScope[], lists: readonly ListScopeConfig[]) {
  const names = new Map(AUDIT_OBJECT_NAMES);
  for (const [code, label] of Object.entries(USER_ROLE_LABEL)) names.set("role:" + code, label);
  for (const { code, label } of forms) {
    names.set("order_form_section_label:" + code, label);
    for (const [device, name] of DEVICES) {
      names.set(`order_form_layout:${code}.${device}`, `${label} · ${name}`);
    }
  }
  for (const { code, label, columns } of lists) {
    if (!label) continue;
    const name = auditConfigName(label);
    names.set("list_column_config:" + code, name);
    for (const column of columns ?? []) {
      if (column.custom) names.set(`list_column_config:${code}.${column.key}`, `${name} · ${column.label}`);
    }
    if (code.startsWith("RPT_")) {
      const report = code.replace(/^RPT_(ANALYSIS_)?/, "").toLowerCase().replace(/_/g, "-");
      names.set("report_export:" + report, name.replace(/^报表·/, ""));
    }
  }
  return names;
}

function snapshotText(snapshot: unknown, key: string) {
  const value = (snapshot as Record<string, unknown> | null)?.[key];
  return typeof value === "string" ? value.trim() : "";
}

export function auditObjectName(names: ReadonlyMap<string, string>, type: string, id: string, label: string, after?: unknown, before?: unknown, displayPeriod?: number | null) {
  if (!id) return "-";
  if (type === "release_acknowledgement") {
    const match = /^(\d+):(pc|h5):(.+)$/.exec(id);
    if (match) return `${DEVICES.get(match[2])} ${match[3]} · 用户 #${match[1]}`;
  }
  if (type === "installment_operation_operators") {
    const [contract, action, period, reference] = id.split(":");
    const operation = INSTALLMENT_OPERATION_LABEL[action];
    if (operation) {
      const prefix = period === "history" || (action === "PAY" && !reference) ? "历史"
        : period === "0" ? "第1期（首付）"
        : displayPeriod != null ? `第${displayPeriod}期` : period ? `余款计划第${period}笔` : "";
      return [contract, prefix + operation, reference].filter(Boolean).join(" · ");
    }
  }
  if (type === "GameCatalogEntry" && /^learn-\d+$/.test(id)) return "资料学习 #" + id.slice(6);
  if (type === "role") {
    const name = snapshotText(after, "name") || snapshotText(before, "name");
    if (name && name !== id) return name;
  }
  if (type === "order_form_field" || type === "list_column_config") {
    const field = snapshotText(after, "label") || snapshotText(before, "label");
    const scope = id.split(".")[0];
    const name = names.get((type === "order_form_field" ? "order_form_section_label:" : "list_column_config:") + scope);
    if (field && id.includes(".")) return name ? `${name} · ${field}` : field;
  }
  const fixed = names.get(`${type}:${id}`);
  if (fixed) return fixed;
  if (/^[1-9]\d*$/.test(id)) return `${label} #${id}`;
  const custom = type === "option_set" && id.startsWith("CUSTOM_");
  const uuid = custom ? id.slice(7) : id;
  if (!/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(uuid)) return id;
  const code = snapshotText(after, "code") || snapshotText(before, "code");
  const name = custom ? "自定义词典" : type === "ai_training_sample" ? TRAINING_NAMES.get(code) : undefined;
  return `${name ?? label} · ${uuid.slice(0, 8)}`;
}

/** 将端别还原为编号中的片段，避免为每一张表单单独请求一次。 */
export function auditObjectQuery(type: string, query: string) {
  if (query && (type === "release_acknowledgement" || type === "order_form_layout")) {
    for (const [code, name] of DEVICES) {
      if (name.includes(query) && query !== "端") return type === "order_form_layout" ? "." + code : `:${code}:`;
    }
    if (query === "端") return "";
  }
  return query;
}

// 中文名称只用于匹配。候选编号必须由服务端按当前用户的可见记录返回。
export function auditObjectSearchCodes(names: ReadonlyMap<string, string>, type: string, keyword: string) {
  const prefix = type + ":";
  const query = keyword.trim();
  if (!query) return [];
  return Array.from(names)
    .filter(([key, label]) => key.startsWith(prefix) && label.includes(query))
    .map(([key]) => key.slice(prefix.length));
}

export function auditConfigName(label: string) {
  return label.replace(/^AI\s*/, "人工智能");
}

export function auditReason(value: string | null) {
  const route = /^(DG|HS|TH)\/(GROSS|PROFIT|PRINCIPAL)\/\* -> (HJ_PROFIT|HJ_INVEST)$/.exec(value ?? "");
  if (!route) return value || "-";
  const business = route[1] === "DG" ? "代挂" : route[1] === "HS" ? "回收" : "提号";
  const amount = route[2] === "GROSS" ? "总额" : route[2] === "PROFIT" ? "利润" : "本金";
  return `${business} · ${amount} · 全部 → ${route[3] === "HJ_PROFIT" ? "利润账户" : "投资账户"}`;
}


const ENTRY_SOURCE_LABEL: Record<string, string> = {
  ORDER_DETAIL: "订单详情",
  ORDER_CASHFLOW: "订单收支",
  STUDIO_IMPORT: "工作室收支导入",
  PAYROLL: "工资发放",
  FINANCE: "资金中心",
};

/** 仅展示审计中已记录的资金字段，不用当前流水覆盖历史快照。 */
export function auditFundFields(before: unknown, after: unknown) {
  const old = (before ?? {}) as Record<string, unknown>;
  const next = (after ?? {}) as Record<string, unknown>;
  if (!next.flow_no && !old.flow_no && !next.flow_nos && !next.pool_id && !old.pool_id) return [];
  const fields = [
    ["order_no", "订单号"], ["order_id", "订单记录编号"], ["inst_no", "分期编号"],
    ["operator_user_ids", "操作人编号"], ["flow_operator_user_ids", "流水操作人编号"],
    ["event_no", "事件编号"], ["flow_no", "流水号"], ["flow_nos", "关联流水"],
    ["pool_id", "资金账户编号"], ["direction", "收支"], ["amount", "金额"],
    ["refund_amount", "退款金额"], ["paid_total", "累计收款"], ["occurred_at", "业务时间"],
    ["occurred_on", "业务日期"], ["created_at", "创建时间"], ["entry_source", "来源"],
  ];
  return fields.flatMap(([key, label]) => {
    const display = (value: unknown) => {
      if (Array.isArray(value)) return value.join("、") || "无";
      if (key === "entry_source" && typeof value === "string") return ENTRY_SOURCE_LABEL[value] ?? value;
      if (key === "direction" && value === "IN") return "收入";
      if (key === "direction" && value === "OUT") return "支出";
      return String(value).replace(/^(\d{4}-\d{2}-\d{2})T/, "$1 ");
    };
    const start = old[key], end = next[key];
    if (start == null && end == null) return [];
    const value = start != null && end != null && String(start) !== String(end)
      ? `${display(start)} → ${display(end)}` : display(end ?? start);
    return [{ key, label, value }];
  });
}
