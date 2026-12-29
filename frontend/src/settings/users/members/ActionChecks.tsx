import { PERMISSION_LABEL } from "@/shared/lib/labels";
import type { Permission } from "@/shared/state/session";

type Check = { name: string; required: Permission[]; any?: Permission[]; pools?: number };
const posting: Permission[] = ["order.event.post", "finance.order.event.post"];
const checks: Check[] = [
  { name: "导出订单", required: ["order.read", "order.export"] },
  { name: "回看订单资金明细", required: ["order.read", "finance.detail.read"] },
  { name: "库存售出", required: ["inventory.read", "inventory.sale", "order.sale"], any: posting },
  { name: "分期取消并退款", required: ["installment.read", "installment.cancel"], any: posting, pools: 1 },
  { name: "导出客户", required: ["customer.read", "customer.export"] },
  { name: "导出聊天记录", required: ["wechat.read", "wechat.export"] },
  { name: "工作室手工收支", required: ["studio.read", "studio.create"], pools: 1 },
  { name: "总览内部划转", required: ["finance.overview.read", "finance.transfer"], pools: 2 },
  { name: "发放工资", required: ["payroll.read", "payroll.read.all", "payroll.pay"], pools: 1 },
];

export function ActionChecks({ can, pools }: { can: (key: string) => boolean; pools: number | null }) {
  return <details>
    <summary>常用操作检测与无权原因</summary>
    {checks.map(({ name, required, any, pools: minimum }) => {
      const missing = required.filter(key => !can(key)).map(key => PERMISSION_LABEL[key]);
      if (any && !any.some(can)) missing.push(any.map(key => PERMISSION_LABEL[key]).join("或"));
      if (minimum && pools !== null && pools < minimum) missing.push(`${minimum - pools} 个可用资金账户`);
      return <div key={name}>{name} · {missing.length ? "缺少" + missing.join("、")
        : minimum && pools === null ? "待核对工作室资金账户" : "授权条件满足"}</div>;
    })}
  </details>;
}
