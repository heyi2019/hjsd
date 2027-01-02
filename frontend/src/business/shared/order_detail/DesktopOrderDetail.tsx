import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { AppstoreOutlined, EditOutlined, UpOutlined } from "@ant-design/icons";
import { PermissionButton } from "@/shared/ui";
import { createContext, type ReactNode } from "react";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { OrderProofFiles } from "./OrderProofFiles";
import "./DesktopOrderDetail.css";

export type DesktopOrderDetailSummary = {
  identifiers: ReadonlyArray<{ label: string; value: string }>;
  status?: ReactNode;
  editTriggerId?: string;
  onEdit?: () => void;
  onCollapse?: () => void;
};

export const DesktopOrderDetailContext = createContext(false);

export function DesktopOrderDetail({ summary, orderNo, editing, children }: {
  summary: DesktopOrderDetailSummary;
  orderNo?: string | null;
  editing?: boolean;
  children: ReactNode;
}) {
  return <DesktopOrderDetailContext.Provider value>
    <div className="order-detail order-detail--desktop-expanded ui-desktop-detail-sections">
      <header className="desktop-order-detail__summary">
        <div className="desktop-order-detail__identifiers">
          {summary.identifiers.length > 0 && <AppstoreOutlined className="desktop-order-detail__icon" />}
          {summary.identifiers.map(({ label, value }) => (
            <div key={label} className="desktop-order-detail__identifier">
              <span>{label}</span>
              <CopyableValue inline label={label} value={value} />
            </div>
          ))}
          {editing ? <span className="desktop-order-detail__editing"><EditOutlined /> 编辑中</span> : summary.status}
        </div>
        <div className="desktop-order-detail__proof">
          {orderNo && <OrderProofFiles inline editing={editing} key={orderNo} orderNo={orderNo} />}
          {!editing && summary.onEdit && <PermissionButton id={summary.editTriggerId} permission="order.update" aria-label="编辑展开订单" icon={<EditOutlined />} onClick={summary.onEdit}>编辑</PermissionButton>}
        </div>
      </header>
      {children}
      {!editing && summary.onCollapse && <footer className="desktop-order-detail__collapse">
        <LocalActionButton type="link" icon={<UpOutlined />} onDismiss={summary.onCollapse}>收起详情</LocalActionButton>
      </footer>}
    </div>
  </DesktopOrderDetailContext.Provider>;
}
