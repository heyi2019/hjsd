import type { ReactNode } from "react";
import { useWorkbenchDisclosure } from "../preferences/useWorkbenchDisclosure";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { StatRow } from "@/shared/ui/statistics/StatCard";
import { ArrowRightOutlined, CheckSquareFilled } from "@ant-design/icons";
import { H5DisclosureButton } from "@h5/shared/ui/H5Disclosure";
import { overdueContractMetric, overdueInventoryMetric } from "./overdueMetrics";
import overdueInventory from "./OverdueInventory.svg";

export function PendingTasks({ total, preferenceKey, todo, mobile, inventory, contracts, onInventory, onContracts, metricOrder = [] }: {
  preferenceKey?: string;
  total?: number;
  todo?: (open: boolean) => ReactNode;
  mobile?: boolean;
  inventory?: number | null;
  contracts?: number | null;
  onInventory: () => void;
  onContracts: () => void;
  metricOrder?: string[];
}) {
  const { open, mounted, change } = useWorkbenchDisclosure(preferenceKey);
  const toggle = () => change(!open);
  const title = <>我的待办{total != null && <span className="task-total"> {total}</span>}</>;
  const messages = todo && mounted && <div hidden={!open}>{todo(open)}</div>;
  if (!todo && !inventory && !contracts) return null;
  if (mobile) {
    const reminders = new Map([
      ["workbench-overdue-installments", contracts ? overdueContractMetric(contracts, onContracts) : null],
      ["workbench-inventory-overdue", inventory ? {
        ...overdueInventoryMetric(inventory, onInventory),
        icon: <img className="desktop-metric-icon" data-tint="red" src={overdueInventory} alt="" />,
      } : null],
    ]);
    // 先按上方的两列配对，再过滤待办。只有一条提醒时也保留它原来的列位。
    const rows = metricOrder.flatMap((id, index) => {
      if (index % 2) return [];
      const left = reminders.get(id);
      const rightId = metricOrder[index + 1];
      const right = reminders.get(rightId);
      if (!left && !right) return [];
      const position = !rightId ? "wide" : !left ? "right" : !right ? "left" : "pair";
      return [<StatRow key={id} className={`ui-stat-row--overview h5-pending-metrics--${position}`} items={[left, right].filter(item => item != null)} />];
    });
    if (!todo && !rows.length) return null;
    return <div className="h5-latest-messages h5-pending-tasks">
      <header>
        <h3><CheckSquareFilled aria-hidden />待处理事项</h3>
        {todo && <H5DisclosureButton label="我的待办" expanded={!!open} onClick={toggle}>
          {title}
        </H5DisclosureButton>}
      </header>
      {!!rows.length && <div className="ui-stack"><h4 className="task-overview-title">异常概览</h4>{rows}</div>}
      {messages}
    </div>;
  }
  return (
    <ListCard className="workbench-tasks" headingLevel={3} title="待处理事项" extra={todo || inventory || contracts ? undefined : "暂无待处理事项"}>
      {(!!inventory || !!contracts) && <h4 className="task-overview-title">异常概览</h4>}
      {!!inventory && <div className="task-inventory">
        <img className="task-art" src={overdueInventory} alt="" />
        <div><strong data-alert={inventory > 0}>{inventory}</strong>超期库存
          <button type="button" onClick={onInventory}>查看库存 <ArrowRightOutlined /></button>
        </div>
      </div>}
      {!!contracts && <button type="button" className="task-contracts" onClick={onContracts}>
        查看逾期合约 <strong data-alert={contracts > 0}>{contracts}</strong><ArrowRightOutlined />
      </button>}
      {todo && <button type="button" aria-label="我的待办" className="task-messages" aria-expanded={!!open} onClick={toggle}>
        <span>{title}</span> <ArrowRightOutlined aria-hidden rotate={open ? 90 : 0} />
      </button>}
      {messages}
    </ListCard>
  );
}
