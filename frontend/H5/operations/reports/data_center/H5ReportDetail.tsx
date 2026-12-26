import { CalendarOutlined, FileTextOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";
import { MetricArt } from "@/shared/ui/MetricArt";
import { MoneyText } from "@/shared/ui/MoneyText";
import shield from "./DepositShield.svg";
import "./H5ReportDetail.css";

export function H5DetailTitle({ children }: { children: ReactNode }) {
  return <span className="h5-detail-title"><FileTextOutlined aria-hidden />{children}</span>;
}

export function H5PeriodSummary({ period, label, amount, total, difference, children }: {
  period?: string; label: string; amount?: string; total: string | null;
  difference: ReactNode; children?: ReactNode;
}) {
  return <>
    {period && <div className="h5-detail-period"><CalendarOutlined aria-hidden />{period}</div>}
    <div className="h5-detail-totals">
      <div className="h5-detail-value">{label}<MoneyText value={amount ?? "—"} /></div>
      <div className="h5-detail-value">明细合计<MoneyText value={total} /></div>
      {difference && <div className="h5-detail-difference">{difference}</div>}
      {children && <div className="h5-detail-sources">{children}</div>}
    </div>
  </>;
}

export function H5HeldSummary({ amount }: { amount: string }) {
  return <div className="h5-detail-totals h5-held-total">
    <div className="h5-detail-value">在押合计<MoneyText value={amount} strong /></div>
    <span aria-hidden><img src={shield} alt="" /><MetricArt illustration={["coins", "orange"]} /></span>
  </div>;
}
