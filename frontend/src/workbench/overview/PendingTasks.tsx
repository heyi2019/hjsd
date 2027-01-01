import { useState, type ReactNode } from "react";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { Space } from "antd";
import { ArrowRightOutlined } from "@ant-design/icons";
import overdueInventory from "./OverdueInventory.svg";

export function PendingTasks({ todo, mobile, inventory, contracts, onInventory, onContracts }: {
  todo?: (open: boolean) => ReactNode;
  mobile?: boolean;
  inventory?: number | null;
  contracts?: number | null;
  onInventory: () => void;
  onContracts: () => void;
}) {
  const [open, setOpen] = useState<boolean>();
  const messages = todo && <>
    <button type="button" className="task-messages" aria-expanded={!!open} onClick={() => setOpen(!open)}>
      消息待办 <ArrowRightOutlined aria-hidden rotate={open ? 90 : 0} />
    </button>
    {open !== undefined && <div hidden={!open}>{todo(open)}</div>}
  </>;
  if (!todo && inventory == null && contracts == null) return null;
  if (mobile) {
    if (!todo && !contracts && !inventory) return null;
    return <ListCard title="待处理事项">
      {(!!contracts || !!inventory) && <Space wrap>
        {!!contracts && <LocalActionButton onView={onContracts}>逾期合约 {contracts}</LocalActionButton>}
        {!!inventory && <LocalActionButton onView={onInventory}>超期库存 {inventory}</LocalActionButton>}
      </Space>}
      {messages}
    </ListCard>;
  }
  return (
    <ListCard className="workbench-tasks" headingLevel={3} title="待处理事项" extra={todo || inventory || contracts ? undefined : "暂无待处理事项"}>
      {inventory != null && <div className="task-inventory">
        <img className="task-art" src={overdueInventory} alt="" />
        <div><strong data-alert={inventory > 0}>{inventory}</strong>超期库存
          <button type="button" onClick={onInventory}>查看库存 <ArrowRightOutlined /></button>
        </div>
      </div>}
      {contracts != null && <button type="button" className="task-contracts" onClick={onContracts}>
        查看逾期合约 <strong data-alert={contracts > 0}>{contracts}</strong><ArrowRightOutlined />
      </button>}
      {messages}
    </ListCard>
  );
}
