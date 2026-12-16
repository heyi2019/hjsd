import { Card } from "antd";
import { ArrowRightOutlined } from "@ant-design/icons";

export function PendingTasks({ inventory, contracts, onInventory, onContracts }: {
  inventory?: number | null;
  contracts?: number | null;
  onInventory: () => void;
  onContracts: () => void;
}) {
  if (inventory == null && contracts == null) return null;
  return (
    <Card className="glass workbench-tasks ui-list-card--summary" title={<h3 className="ui-card-heading">待处理事项</h3>}>
      {inventory != null && <div className="task-inventory">
        <svg className="task-art" viewBox="0 0 180 150" aria-hidden="true">
          <ellipse cx="90" cy="123" rx="84" ry="19" fill="#689cff" opacity=".15" />
          {[[54, 6, 1], [8, 60, 0.72]].map(([x, y, scale]) =>
            <g key={x} transform={`translate(${x} ${y}) scale(${scale})`}>
              <path fill="#8cbaff" d="M0 24 48 0 96 24 48 48Z" />
              <path fill="#4889ff" d="M0 24 48 48V103L0 79Z" />
              <path fill="#215fe6" d="M48 48 96 24V79L48 103Z" />
              <path fill="#ddedff" d="M20 14 31 8 79 32 68 38Z M10 56 30 66V76L10 66Z" />
            </g>)}
          <circle cx="136" cy="102" r="31" fill="white" stroke="#ffae27" strokeWidth="8" />
          <path d="M136 83V102L149 111" fill="none" stroke="#ff9620" strokeWidth="6" strokeLinecap="round" />
        </svg>
        <div><strong data-alert={inventory > 0}>{inventory}</strong>超期库存
          <button type="button" onClick={onInventory}>查看库存 <ArrowRightOutlined /></button>
        </div>
      </div>}
      {contracts != null && <button type="button" className="task-contracts" onClick={onContracts}>
        查看逾期合约 <strong data-alert={contracts > 0}>{contracts}</strong><ArrowRightOutlined />
      </button>}
    </Card>
  );
}
