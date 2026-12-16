import { createContext, type ReactNode } from "react";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { OrderProofFiles } from "./OrderProofFiles";
import "./DesktopOrderDetail.css";

export type DesktopOrderDetailSummary = {
  identifiers: ReadonlyArray<{ label: string; value: string }>;
  status?: ReactNode;
};

export const DesktopOrderDetailContext = createContext(false);

export function DesktopOrderDetail({ summary, orderNo, children }: {
  summary: DesktopOrderDetailSummary;
  orderNo?: string | null;
  children: ReactNode;
}) {
  return <DesktopOrderDetailContext.Provider value>
    <div className="order-detail order-detail--desktop-expanded ui-desktop-detail-sections">
      <header className="desktop-order-detail__summary">
        <div className="desktop-order-detail__identifiers">
          {summary.identifiers.map(({ label, value }) => (
            <div key={label} className="desktop-order-detail__identifier">
              <span>{label}</span>
              <CopyableValue inline label={label} value={value} />
            </div>
          ))}
          {summary.status}
        </div>
        <div className="desktop-order-detail__proof">
          {orderNo && <OrderProofFiles key={orderNo} orderNo={orderNo} />}
        </div>
      </header>
      {children}
    </div>
  </DesktopOrderDetailContext.Provider>;
}
