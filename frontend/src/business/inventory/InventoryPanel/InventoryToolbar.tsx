import { DesktopToolbar } from "@/shared/ui/DesktopToolbar";
import { ListKeywordFilters } from "@/shared/ui/ListKeywordFilters";
import { HelpHint } from "@/shared/ui";
import { ListFilterBar } from "../../../shared/ui/ListPanelCard";
import { Segmented } from "antd";
import type { ReactNode } from "react";
import { indexEmployeeNames } from "../../../shared/lib/operatorDisplay";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { TimeOrderControl } from "../../../shared/ui/TimeOrderControl";
import { ToolbarMultiSelect } from "../../../shared/ui/ToolbarMultiSelect";
import { ToolbarSelect } from "../../../shared/ui/ToolbarSelect";
import { BusinessDateRangeFilter } from "../../../shared/ui/BusinessDateRangeFilter";
import type { InventoryController } from "./useInventoryController";

type InventoryToolbarList = Pick<InventoryController["list"],
  | "businessMode" | "businessOptions" | "countInventoryRows" | "dateRange"
  | "gameTypeFilter" | "gameTypeOptions" | "inventoryType" | "inventoryTypeOptions"
  | "inventoryOperatorIds" | "ageGtDays" | "keyword" | "setDateRange"
  | "setBusinessMode" | "setGameTypeFilter" | "setInventoryType" | "setInventoryOperatorIds"
  | "setAgeGtDays" | "setPage" | "setSortDesc" | "sortDesc" | "submitSearch"
  | "setKeyword" | "listLoading" | "listError" | "activeFilterCount"
>;

export function InventoryToolbar({ list, employees, mobile, exportAction, expanded, onToggle }: {
  list: InventoryToolbarList;
  employees: InventoryController["detail"]["employees"];
  mobile: boolean;
  exportAction: ReactNode;
  expanded: boolean;
  onToggle: () => void;
}) {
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
      placeholder={mobile ? "搜账号、产品、订单号或库存编号" : "搜索账号 / 产品 / 游戏类型"}
      title={mobile ? undefined : "支持搜索账号、产品、游戏类型、区服、成本、订单号或库存编号"}
      aria-label="搜索库存账号"
      className="ui-ledger-search ui-filter-search"
      onChange={(event) => { list.setKeyword(event.target.value); setPage(1); }}
    />
  );
  const shortcuts = <ListKeywordFilters scope="INVENTORY" value={keyword} onChange={(next) => { list.setKeyword(next); setPage(1); }} />;
  const criteria = (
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
        maxTagCount={mobile ? undefined : "responsive"}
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
    </>
  );
  const categories = (
    <>
      <div className={mobile ? "inventory-type-filter" : "inventory-type-filter--desktop"}>
        <Segmented
          aria-label="库存类型筛选"
          value={inventoryType ?? "all"}
          options={[
            { value: "all", label: `全部 ${list.listLoading || list.listError ? "—" : countInventoryRows()}` },
            ...(inventoryTypeOptions ?? []).map((item) => ({ value: item.value, label: `${item.label} ${list.listLoading || list.listError ? "—" : countInventoryRows(item.value)}` })),
          ]}
          onChange={(value) => { setInventoryType(value === "all" ? undefined : String(value)); setPage(1); }}
        />
        <HelpHint label="库存类型数量">分类数量不受关键词和日期筛选影响，仍受其他筛选和数据权限影响。</HelpHint>
      </div>
      <Segmented
        aria-label="库存业务模式筛选"
        value={businessMode ?? "all"}
        options={[{ value: "all", label: "全部模式" }, ...(businessOptions ?? []).map((item) => ({ value: item.value, label: item.label }))]}
        onChange={(value) => { setBusinessMode(value === "all" ? undefined : String(value)); setPage(1); }}
      />
    </>
  );
  const sort = <TimeOrderControl label="入库时序" descending={sortDesc} onChange={(value) => { setSortDesc(value); setPage(1); }} />;

  if (!mobile) return (
    <DesktopToolbar className="business-ledger-filters ledger-filters" criteria={<>{search}{criteria}</>} shortcuts={shortcuts}
      categories={categories} tools={<>{sort}{exportAction}</>} />
  );
  return <ListFilterBar primaryControl={search} filters={<>{shortcuts}{criteria}{categories}{sort}</>} activeFilterCount={list.activeFilterCount}
    filterClassName="business-ledger-filters" exportAction={exportAction} mobile={mobile} expanded={expanded} onToggle={onToggle} />;
}
