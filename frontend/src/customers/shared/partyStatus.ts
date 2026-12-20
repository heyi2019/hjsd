import type { Counterparty, Customer } from "@/shared/api/types/customers";

/** 详情菜单和桌面行操作使用同一套状态权限与确认提示。 */
export function partyStatusConfirmation(party: Customer | Counterparty) {
  const customer = "customer_no" in party;
  const block = party.status === "ACTIVE";
  const subject = customer ? "客户" : "合作方";
  const description = customer
    ? "拉黑后不可作为新订单参与方；历史订单、分期与需求保留。"
    : "拉黑后不可作为新订单对手方；有历史参与关系的仅可拉黑，不可删除。";
  return {
    permission: customer ? "customer.update" : "counterparty.manage",
    title: block ? `拉黑该${subject}` : "解除拉黑",
    description: block ? description : `解除后可重新作为新订单${customer ? "参与方" : "对手方"}。`,
    details: [
      { label: customer ? "客户编号" : "合作方编号", value: customer ? party.customer_no : party.counterparty_no },
      { label: "名称", value: party.display_name },
    ],
    okText: block ? "确认拉黑" : "确认解除拉黑",
    danger: block,
  } as const;
}
