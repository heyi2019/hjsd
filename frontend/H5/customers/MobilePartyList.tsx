import { RightOutlined } from "@ant-design/icons";
import { Pagination, Spin } from "antd";
import type { ReactNode } from "react";
import { MoneyText, StatusTag } from "@/shared/ui";
import "./MobilePartyList.css";

export function MobilePartyList<T extends { id: number; status: string }>({ rows, name, number, statusSet, showStatus = true, profit, profitLabel, loading, emptyText, page, pageSize, total, onPageChange, onOpen }: {
  rows: T[]; name: (row: T) => ReactNode; number: (row: T) => ReactNode; statusSet: string;
  showStatus?: boolean;
  profit: (row: T) => string | null | undefined; profitLabel: string; loading: boolean; emptyText: ReactNode;
  page: number; pageSize: number; total: number; onPageChange: (page: number, size: number) => void; onOpen: (row: T) => void;
}) {
  return <>
    <div className="mobile-party-list" aria-busy={loading}>
      {rows.map((row) => <button key={row.id} type="button" className="mobile-party-row" onClick={() => onOpen(row)} disabled={loading}>
        <strong>{name(row)}</strong>{showStatus && <StatusTag status={row.status} optionSet={statusSet} />}
        <span className="mobile-party-row__number">{number(row)}</span><span className="mobile-party-row__profit">{profitLabel} {profit(row) == null ? "—" : <MoneyText value={profit(row)!} />}</span>
        <RightOutlined className="mobile-party-row__arrow" aria-hidden />
      </button>)}
      {loading ? <div role="status"><Spin size="small" /> 正在加载…</div> : !rows.length && <div>{emptyText}</div>}
    </div>
    {!!total && <Pagination size="small" current={page} pageSize={pageSize} total={total} showSizeChanger showLessItems onChange={onPageChange} />}
  </>;
}
