const PERMISSION_GROUPS: { name: string; codes: readonly string[] }[] = [
  { name: "AI作图", codes: ["artwork.use", "artwork.value.manage", "artwork.configure", "artwork.usage.read"] },
  { name: "业务中心", codes: ["order.read", "inventory.read", "installment.read", "order.export", "inventory.export", "inventory.sale", "inventory.cancel", "installment.cancel", "installment.recover", "installment.default", "installment.waive", "installment.extend", "installment.pay", "installment.settle", "order.link.customer", "order.link.counterparty", "order.create", "order.update", "order.password.read", "order.event.post", "order.sale", "order.cancel", "order.allocation.read", "order.allocation.manage", "installment.export"] },
  { name: "客户中心", codes: ["lead.read", "wechat.read.team", "wechat.read.all", "counterparty.create", "counterparty.update", "counterparty.merge", "lead.create", "lead.update", "lead.close", "lead.convert", "wechat.read", "wechat.manage", "wechat.followup", "wechat.export", "customer.read", "customer.export", "customer.create", "customer.update", "customer.contact.read", "customer.contact.write", "customer.contact.export", "customer.merge", "counterparty.read", "counterparty.manage"] },
  { name: "资金中心", codes: ["deposit.post.studio", "deposit.update.studio", "deposit.release.studio", "deposit.loss.studio", "deposit.link.studio", "finance.overview.read", "cashflow.read", "cashflow.read.studio", "deposit.read", "deposit.read.studio", "rebate.read", "studio.read", "reconciliation.read", "finance.detail.read", "finance.center", "deposit.link",
    "finance.read", "cashflow.export", "finance.order.event.post", "finance.transfer",
    "studio.invest", "studio.withdraw", "studio.create", "studio.update", "studio.delete",
    "deposit.post", "deposit.update", "deposit.release", "deposit.loss",
    "reconciliation.create", "reconciliation.resolve", "reconciliation.calibrate", "reconciliation.correct",
    "payroll.read", "payroll.read.all", "payroll.manage", "payroll.confirm", "payroll.pay",
  ] },
  { name: "工作台", codes: ["weibo.collect", "weibo.edit", "weibo.publish", "weibo.settings", "notification.read", "notification.profit", "ai-finder.use", "weibo.use"] },
  { name: "个人与版本", codes: ["account.self", "release.read"] },
  { name: "经营中心", codes: ["report.pnl.read", "report.pnl.export", "report.profit.read", "report.profit.export", "report.performance.read", "report.performance.export", "report.read", "report.export", "investment.read"] },
  { name: "设置", codes: ["option-set.ai", "option-set.customer", "option-set.studio", "option-set.reminders", "role.create", "role.status", "role.delete", "user.manage", "user.status", "role.manage", "team.create", "team.status", "policy.read", "policy.start-date", "schedule.manage", "dictionary.update", "list-column.create", "list-column.source", "order.import", "order.import.edit", "order.import.revert", "user.update", "user.reset-password", "policy.manage", "field-definition.manage", "audit.read", "pool.manage", "order-type.manage", "option-set.manage"] },
];

/** 角色授权和个人权限展示使用同一归类，未分类的权限仍归入设置。 */
export function groupPermissions<T extends string>(codes: readonly T[]) {
  return PERMISSION_GROUPS.map(({ name }) => ({
    name,
    codes: codes.filter(code => (PERMISSION_GROUPS.find(group => group.codes.includes(code))?.name ?? "设置") === name),
  }));
}
