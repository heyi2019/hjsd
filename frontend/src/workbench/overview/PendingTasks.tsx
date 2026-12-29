import { ListCard } from "@/shared/ui/lists/ListCard";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { Space } from "antd";
import { ArrowRightOutlined } from "@ant-design/icons";
import overdueInventory from "./OverdueInventory.svg";

export function PendingTasks({ mobile, inventory, contracts, onInventory, onContracts }: {
  mobile?: boolean;
  inventory?: number | null;
  contracts?: number | null;
  onInventory: () => void;
  onContracts: () => void;
}) {
  if (inventory == null && contracts == null) return null;
  if (mobile) {
    if (!contracts && !inventory) return null;
    return <ListCard title="待处理事项">
      <Space wrap>
        {!!contracts && <LocalActionButton onView={onContracts}>逾期合约 {contracts}</LocalActionButton>}
        {!!inventory && <LocalActionButton onView={onInventory}>超期库存 {inventory}</LocalActionButton>}
      </Space>
    </ListCard>;
  }
  return (
    <ListCard className="workbench-tasks" headingLevel={3} title="待处理事项" extra={inventory || contracts ? undefined : "暂无待处理事项"}>
      {inventory != null && <div className="task-inventory">
        <img className="task-art" src={overdueInventory} alt="" />
        <div><strong data-alert={inventory > 0}>{inventory}</strong>超期库存
          <button type="button" onClick={onInventory}>查看库存 <ArrowRightOutlined /></button>
        </div>
      </div>}
      {contracts != null && <button type="button" className="task-contracts" onClick={onContracts}>
        查看逾期合约 <strong data-alert={contracts > 0}>{contracts}</strong><ArrowRightOutlined />
      </button>}
    </ListCard>
  );
}
