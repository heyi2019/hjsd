import { RightOutlined } from "@ant-design/icons";
import { Input, Pagination, Select } from "antd";
import type { ReactNode } from "react";
import { MoneyText, StatusTag } from "@/shared/ui";
import { useOptionSet } from "@/shared/lib/optionSets";
import { H5PullToRefresh } from "@h5/shared/ui/H5PullToRefresh";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import "./H5PartyList.css";

export function H5PartyList<T extends { id: number; status: string }>({ rows, name, number, statusSet, showStatus = true, profit, profitLabel, loading, emptyText, page, pageSize, total, onPageChange, onOpen, onReload, searchValue, searchPlaceholder, onSearchChange, onSearch, statusFilter, onStatusFilterChange }: {
  rows: T[]; name: (row: T) => ReactNode; number: (row: T) => ReactNode; statusSet: string;
  showStatus?: boolean;
  profit: (row: T) => string | null | undefined; profitLabel: string; loading: boolean; emptyText: ReactNode;
  page: number; pageSize: number; total: number; onPageChange: (page: number, size: number) => void; onOpen: (row: T) => void;
  onReload?: () => void | Promise<unknown>;
  searchValue?: string; searchPlaceholder?: string;
  onSearchChange?: (value: string) => void; onSearch?: (value: string) => void;
  statusFilter?: string; onStatusFilterChange?: (value?: string) => void;
}) {
  const statusOptions = useOptionSet(statusSet);
  return <>
    {searchValue !== undefined && (
      <div className="h5-party-list__searchbar">
        <Input.Search allowClear value={searchValue} placeholder={searchPlaceholder}
          aria-label={searchPlaceholder ?? "搜索"}
          onChange={(event) => onSearchChange?.(event.target.value)}
          onSearch={(value) => onSearch?.(value)} />
      </div>
    )}
    {onStatusFilterChange && (
      <div className="h5-party-list__filterbar">
        <Select allowClear placeholder="全部状态" aria-label="状态筛选"
          value={statusFilter} options={statusOptions ?? []} disabled={statusOptions === null}
          onChange={onStatusFilterChange} />
      </div>
    )}
    <H5PullToRefresh onRefresh={onReload ?? (() => undefined)} disabled={loading || !onReload}>
      <div className="h5-party-list" aria-busy={loading}>
        {rows.map((row) => <button key={row.id} type="button" className="h5-party-row" onClick={() => onOpen(row)} disabled={loading}>
          <strong>{name(row)}</strong>{showStatus && <StatusTag status={row.status} optionSet={statusSet} />}
          <span className="h5-party-row__number">{number(row)}</span><span className="h5-party-row__profit">{profitLabel} {profit(row) == null ? "—" : <MoneyText value={profit(row)!} />}</span>
          <RightOutlined className="h5-party-row__arrow" aria-hidden />
        </button>)}
        {loading ? <H5ListSkeleton rows={Math.min(pageSize, 5)} /> : !rows.length && <div>{emptyText}</div>}
      </div>
    </H5PullToRefresh>
    {!!total && <Pagination size="small" current={page} pageSize={pageSize} total={total} showSizeChanger showLessItems onChange={onPageChange} />}
  </>;
}
