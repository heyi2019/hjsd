import { FilterOutlined, QuestionCircleOutlined } from "@ant-design/icons";
import { Button, Segmented, Space, Tooltip } from "antd";
import { useId, useState, type ReactNode } from "react";
import { indexEmployeeNames } from "../../../shared/lib/operatorDisplay";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { TimeOrderControl } from "../../../shared/ui/TimeOrderControl";
import { ToolbarMultiSelect } from "../../../shared/ui/ToolbarMultiSelect";
import { ToolbarSelect } from "../../../shared/ui/ToolbarSelect";
import { BusinessDateRangeFilter } from "../../shared/BusinessDateRangeFilter";
import type { InventoryController } from "./useInventoryController";

export function InventoryToolbar({ list, employees, mobile, exportAction }: {
  list: InventoryController["list"];
  employees: InventoryController["detail"]["employees"];
  mobile: boolean;
  exportAction: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const filterId = useId();
  const {
    businessMode,
    businessOptions,
    countInventoryRows,
    dateRange,
    gameTypeFilter,
    gameTypeOptions,
    inventoryType,
    inventoryTypeOptions,
    inventoryOperatorIds,
    ageGtDays,
    keyword,
    setDateRange,
    setBusinessMode,
    setGameTypeFilter,
    setInventoryType,
    setInventoryOperatorIds,
    setAgeGtDays,
    setPage,
    setSortDesc,
    sortDesc,
  } = list;
  const employeeNames = indexEmployeeNames(employees);
  const search = (
    <SearchInput
      allowClear
      searchButtonLabel="搜索库存账号"
      onSearch={(_value, _event, info) => { if (info?.source !== "clear") list.submitSearch(); }}
      value={keyword}
      placeholder="搜索账号 / 产品 / 游戏类型 / 区服 / 成本"
      aria-label="搜索库存账号"
      className="ui-ledger-search ui-filter-search"
      onChange={(event) => { list.setKeyword(event.target.value); setPage(1); }}
    />
  );
  const filters = (
    <>
      <BusinessDateRangeFilter
        label="库存日期区间"
        value={dateRange}
        onChange={(value) => {
          setDateRange(value);
          setPage(1);
        }}
      />
      <ToolbarSelect
        aria-label="游戏类型筛选"
        value={gameTypeFilter ?? "all"}
        options={[{ value: "all", label: "全部游戏类型" }, ...gameTypeOptions]}
        onChange={(value) => { setGameTypeFilter(value === "all" ? undefined : value); setPage(1); }}
      />
      <ToolbarMultiSelect
        allowClear
        aria-label="入库负责人筛选"
        selectedLabels={inventoryOperatorIds.map((id) => employeeNames.get(id) ?? String(id))}
        placeholder="入库负责人"
        value={inventoryOperatorIds}
        options={employees.map((employee) => ({ value: employee.id, label: employee.display_name }))}
        onChange={(values) => { setInventoryOperatorIds((values as number[]).map(Number)); setPage(1); }}
      />
      <ToolbarSelect
        aria-label="库存库龄筛选"
        value={ageGtDays ?? "all"}
        options={[{ value: "all", label: "全部库龄" }, { value: 7, label: "超过 7 天" }, { value: 30, label: "超过 30 天" }]}
        onChange={(value) => { setAgeGtDays(value === "all" ? undefined : Number(value)); setPage(1); }}
      />
      <Segmented
        aria-label="库存类型筛选"
        value={inventoryType ?? "all"}
        options={[
          { value: "all", label: `全部 ${list.listLoading || list.listError ? "—" : countInventoryRows()}` },
          ...(inventoryTypeOptions ?? []).map((item) => ({ value: item.value, label: `${item.label} ${list.listLoading || list.listError ? "—" : countInventoryRows(item.value)}` })),
        ]}
        onChange={(value) => { setInventoryType(value === "all" ? undefined : String(value)); setPage(1); }}
      />
      <Tooltip title="分类数量不受关键词和日期筛选影响，仍受其他筛选和数据权限影响。">
        <QuestionCircleOutlined aria-label="库存类型数量说明" tabIndex={0} />
      </Tooltip>
      <Segmented
        aria-label="库存业务模式筛选"
        value={businessMode ?? "all"}
        options={[{ value: "all", label: "全部模式" }, ...(businessOptions ?? []).map((item) => ({ value: item.value, label: item.label }))]}
        onChange={(value) => { setBusinessMode(value === "all" ? undefined : String(value)); setPage(1); }}
      />
      <TimeOrderControl descending={sortDesc} onChange={(value) => { setSortDesc(value); setPage(1); }} />
    </>
  );

  if (!mobile) {
    return <Space wrap className="ui-filter-bar ui-filter-bar--spaced business-ledger-filters">
      {search}
      {filters}
      {exportAction}
    </Space>;
  }

  const activeCount = [dateRange, gameTypeFilter, inventoryOperatorIds.length, ageGtDays, inventoryType, businessMode].filter(Boolean).length;
  return (
    <>
      <div className="inventory-mobile-search">
        {search}
        <Button icon={<FilterOutlined aria-hidden />} aria-expanded={expanded} aria-controls={expanded ? filterId : undefined} onClick={() => setExpanded(!expanded)}>
          {activeCount ? `筛选 · ${activeCount}` : "筛选"}
        </Button>
      </div>
      {expanded && <Space id={filterId} wrap className="ui-filter-bar ui-filter-bar--spaced business-ledger-filters">
        {filters}
      </Space>}
    </>
  );
}
