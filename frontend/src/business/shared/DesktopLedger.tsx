import { ListFilterFocusScope } from "@/shared/ui/ListFilterFocus";
import { Card } from "antd";
import type { ReactNode } from "react";
import "./BusinessLedger.css";

/** 库存和订单共用桌面台账外壳。列表条数取分页结果，不能用忽略状态筛选的统计总量代替。 */
export function DesktopLedger({ title, total, className, metrics, createAction, children }: {
  title: string;
  total?: number;
  className: string;
  metrics: ReactNode;
  createAction?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="desktop-ledger">
      {metrics}
      <Card className={`glass ui-list-card--summary ledger-list ${className}`} title={<div className="ledger-list-title">
        <h2 className="ui-card-heading">{title}</h2>
        {total != null && <span>共 {total} 条</span>}
      </div>} extra={createAction}>
        <ListFilterFocusScope>{children}</ListFilterFocusScope>
      </Card>
    </div>
  );
}
