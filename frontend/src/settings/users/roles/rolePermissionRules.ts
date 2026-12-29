import type { ManagedRole } from "@/shared/api/roles.api";
import { USER_ROLE_LABEL } from "@/shared/lib/labels";
import { missingDependencies } from "../shared/permissionDependencies";

export const fixedRole = (code: string) => code === "ADMIN" || code === "CUSTOM_SUPER_ADMIN";
export const roleName = (role: ManagedRole) => role.system && role.name === role.code ? USER_ROLE_LABEL[role.code] ?? role.name : role.name;

export const sensitive = (code: string) =>
  /^(payroll|finance|studio|cashflow|deposit|reconciliation|wechat|customer\.contact|order\.password|user|role|pool|investment|rebate)\./.test(code);

export function roleWarnings(permissions: string[], selected: Set<string>) {
  const warnings: string[] = [];
  if (permissions.some(code => code.startsWith("lead.") && code !== "lead.read") && !selected.has("lead.read")) warnings.push("在需求池办理还需要查看客户需求池。");
  if (permissions.some(code => ["counterparty.create", "counterparty.update", "counterparty.merge", "order.link.counterparty", "deposit.link"].includes(code)) && !selected.has("counterparty.read")) warnings.push("选择或维护合作方还需要查看合作方权限。");
  if (selected.has("order.link.customer") && !selected.has("customer.read")) warnings.push("补关联订单客户还需要查看客户权限。");
  if (selected.has("notification.profit") && !selected.has("notification.read")) warnings.push("查看分润通知还需要查看消息权限。");
  if (selected.has("order.import") && !selected.has("order.create")) warnings.push("导入订单还需要新建订单权限。");
  if ((selected.has("order.import.edit") || selected.has("order.import.revert")) && !selected.has("order.import")) warnings.push("修改导入行或撤回导入还需要导入订单权限。");
  if (selected.has("user.manage")) warnings.push("授权建号仅可选择本人权限以内的普通角色，新账号限本人范围，不分配团队和资金账户。");
  if (selected.has("role.manage")) warnings.push("委派管理只允许维护未分配的自定义角色，不能修改本人角色或转授组织管理权限。");
  if (selected.has("user.status")) warnings.push("授权启停须具备全部数据范围，仅可管理授权范围内的其他普通用户。");
  if (selected.has("team.create") || selected.has("team.status")) {
    warnings.push("已加入工作室的普通成员只能查看本人所在工作室，无法新增或启停团队。已有工作室时请由管理员办理。");
  }
  if (selected.has("user.update")) warnings.push("授权编辑仅可修改管理范围内其他非管理员的姓名。");
  if (selected.has("user.reset-password")) warnings.push("重置密码须具备全部数据范围，仅可操作权限、团队和资金账户均不超过本人的其他非管理员。");
  if (selected.has("order.allocation.manage") && !selected.has("order.allocation.read")) warnings.push("编辑订单分润还需要查看订单分润权限。");
  if (selected.has("order.allocation.read") && !selected.has("order.read")) warnings.push("查看订单分润还需要查看订单台账权限。");
  if (selected.has("inventory.sale") && !selected.has("order.sale")) warnings.push("从库存售出还需要售出及再售权限。");
  if (selected.has("order.sale") && !selected.has("order.event.post") && !selected.has("finance.order.event.post")) warnings.push("售出涉及资金过账，还需要登记订单事件或过账订单资金事件权限。");
  if (selected.has("order.cancel") && !selected.has("order.event.post")) warnings.push("普通订单取消及退款还需要登记订单事件权限，过账订单资金事件仅支持买号和售出。");
  if (selected.has("installment.cancel") && !selected.has("order.event.post") && !selected.has("finance.order.event.post")) {
    warnings.push("分期取消与退款还需勾选「登记订单事件」或「过账订单资金事件」。");
  }
  if (selected.has("order.event.post") && !selected.has("finance.detail.read")) {
    warnings.push("如需在订单资金明细中回看本人上传的凭证，还需勾选「查看订单资金明细」。该权限也会开放范围内的其他资金明细。");
  }
  if (selected.has("inventory.cancel") && !selected.has("order.event.post")) warnings.push("库存退款涉及资金过账，需要登记订单事件权限。");
  if (permissions.includes("artwork.value.manage") && !permissions.includes("artwork.use")) warnings.push("维护皮肤价值还需要使用 AI作图权限。");
  if (permissions.some((permission) => ["customer.create", "customer.update", "customer.contact.write", "customer.merge"].includes(permission)) && !permissions.includes("customer.read")) warnings.push("在客户档案页面操作还需要查看客户权限。");
  if (permissions.includes("counterparty.manage") && !permissions.includes("counterparty.read")) warnings.push("在合作方页面操作还需要查看合作方权限。");
  if ((permissions.includes("wechat.manage") || permissions.includes("wechat.followup") || permissions.includes("wechat.export")) && !permissions.includes("wechat.read")) warnings.push("添加跟进、管理或导出微信聊天还需要查看微信聊天权限。");
  if (permissions.includes("customer.export") && !permissions.includes("customer.read")) warnings.push("导出客户还需要查看客户权限。");
  if (selected.has("report.read") && !selected.has("finance.read")) warnings.push("经营金额报表还需查看资金权限，分润对账可单独查看。");
  if (permissions.includes("report.export") && !permissions.includes("report.read")) warnings.push("导出经营报表还需要查看报表权限。");
  if (selected.has("installment.export") && !selected.has("installment.read")) warnings.push("导出分期还需要查看分期与回款权限。");
  if (selected.has("cashflow.export") && !selected.has("cashflow.read") && !selected.has("cashflow.read.studio")) warnings.push("导出资金流水需要至少一类资金流水查看权限。");
  if (selected.has("payroll.read.all") && !selected.has("payroll.read")) warnings.push("查看全员工资还需要查看本人工资权限。");
  if (permissions.some(code => ["payroll.manage", "payroll.confirm", "payroll.pay"].includes(code)) && !selected.has("payroll.read.all")) warnings.push("管理工资、确认结算和发放还需要查看全员工资权限。");
  if (permissions.some((permission) => permission === "payroll.manage" || permission === "payroll.confirm" || permission === "payroll.pay") && !permissions.includes("payroll.read")) warnings.push("在工资页面操作还需要查看工资权限。");
  if (selected.has("finance.transfer") && !selected.has("finance.overview.read")) warnings.push("在资金总览划转还需要查看资金总览权限。");
  if ((selected.has("policy.manage") || selected.has("policy.start-date")) && !selected.has("policy.read")) warnings.push("进入分润规则页面还需要查看分润规则权限。");
  const blockers = missingDependencies(selected);
  if (selected.has("wechat.read")) warnings.push(selected.has("wechat.read.all")
    ? "可查看全部微信会话，导出仍需单独授权。" : selected.has("wechat.read.team")
    ? "仅查看本人和所在有效团队的微信会话。" : "仅查看本人微信会话。");
  return { warnings, blockers };
}
