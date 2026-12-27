import { ListCard } from "@/shared/ui/lists/ListCard";
import { ArrowRightOutlined } from "@ant-design/icons";
import overdueInventory from "./OverdueInventory.svg";

export function PendingTasks({ inventory, contracts, onInventory, onContracts }: {
  inventory?: number | null;
  contracts?: number | null;
  onInventory: () => void;
  onContracts: () => void;
}) {
  if (inventory == null && contracts == null) return null;
  return (
    <ListCard className="workbench-tasks" headingLevel={3} title="待处理事项">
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
