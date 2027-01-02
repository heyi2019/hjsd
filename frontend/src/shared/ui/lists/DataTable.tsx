/** 统一列表壳：分页、加载、空态一致；列宽与金额右对齐在此收敛。
 *
 * 分页双模式（由 controlledPaging 显式区分，不靠函数体嗅探，避免生产构建被压缩后误判）：
 *  - 前端分页（默认，缺省 controlledPaging）：调用方一次加载全量 rows，DataTable 内部自管
 *    current/pageSize，antd 直接对 dataSource 切片。适用于所有只读/全量展示列表。
 *  - 服务端分页（controlledPaging=true）：调用方自管 page/pageSize 并向后端取数
 *    （如历史批次行用 offset 分页），DataTable 完全受控。
 */
import { InboxOutlined, LoadingOutlined } from "@ant-design/icons";
import { Spin, Table } from "antd";
import type { ColumnsType, TableProps } from "antd/es/table";
import { TableLoadingContext } from "./DataTableLoading";
import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { h5PaginationOptions } from "@h5/shared/ui/H5Pagination";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { H5EmptyState } from "@h5/shared/ui/H5EmptyState";
import { H5DisclosureButton } from "@h5/shared/ui/H5Disclosure";
import { h5RecordColumns, isActionColumn } from "@h5/shared/ui/H5TableRecord";
import { DataState } from "../DataState";

type PageChange = (page: number, pageSize: number) => void;

type TablePaging =
  | { controlledPaging: true; page: number; pageSize: number; total: number; onPageChange: PageChange }
  | { controlledPaging?: false; page?: number; pageSize?: number; total?: number; onPageChange?: PageChange };

// 仅标记有明确语义的列，列顺序和后台显隐配置不参与判定。
function desktopCellClass<T>(column: ColumnsType<T>[number]) {
  if (column.key === "actions") return "ui-table-actions";
  const field = column.key ?? ("dataIndex" in column ? column.dataIndex : undefined);
  if (typeof field !== "string") return;
  if (/^(?:date|time|.+_(?:at|date|on|time))$/.test(field)) return "ui-cell-date";
  if (/^(?:order|stock|flow|inst|customer|lead|counterparty|contract|deposit|transfer|source_order|related_order)_no$/.test(field)) return "ui-cell-number";
}

function desktopDetailColumns<T>(columns: ColumnsType<T>): ColumnsType<T> {
  return columns.map(column => {
    if ("children" in column) return { ...column, children: desktopDetailColumns(column.children) };
    const render = column.render;
    if (isActionColumn(column) || (!render && column.dataIndex == null)) return column;
    return {
      ...column,
      render: (value, row, index) => {
        const content = render ? render(value, row, index) : value;
        // 自定义渲染返回 null 时保留空白，避免在可编辑或按权限隐藏的单元格里补出占位。
        const missing = content === "-" || content === "—" || (!render && (content == null || content === ""));
        return missing ? <span className="ui-desktop-detail-empty">—</span> : content;
      },
    };
  });
}

function DataTableView<T>(props: {
  columns: ColumnsType<T>;
  /** 手机上直接展示的字段，其他可见字段可逐行展开。 */
  h5Summary?: readonly string[];
  h5HideSinglePage?: boolean;
  showH5NoColumns?: boolean;
  /** 手机端随其他字段一并展开的业务详情，共用一个箭头。 */
  h5Details?: (row: T) => ReactNode;
  /** 手机端将业务明细展开入口放在记录右侧。 */
  h5ExpandRight?: boolean;
  h5DefaultOpen?: (row: T) => boolean;
  rows: T[];
  loading?: boolean;
  /** 同一查询刷新时保留调用方已确认的结果，包括空列表。 */
  retainResult?: boolean;
  /** 外部已有重试提示时，桌面端不再渲染失败的空表。 */
  loadFailed?: boolean;
  /** 首次加载或空列表刷新时保留表头，在表格内容区显示加载状态。 */
  showHeaderWhileLoading?: boolean;
  /** 前端分页的筛选或时序变化时，重置到第一页；页大小保持不变。 */
  resetKey?: string | number | boolean;
  rowKey?: string | ((row: T) => string);
  ariaLabel?: string;
  emptyText?: ReactNode;
  /** 需要展开行（如分期期次明细）时透传，其余场景不必传。 */
  expandable?: TableProps<T>["expandable"];
  /** 横向滚动默认已开：内容超出容器时自动可滑动；传此 prop 可覆盖默认值。 */
  scroll?: TableProps<T>["scroll"];
  /** 需要隐藏或自定义分页时透传给 antd；未传时保持统一默认分页。 */
  pagination?: TableProps<T>["pagination"];
  /** 需要行选择（批量操作）时透传给 antd；未传时不渲染选择框。 */
  rowSelection?: TableProps<T>["rowSelection"];
  /** 需要给行挂事件/属性（如拖拽排序）时透传给 antd；未传时用默认渲染。 */
  onRow?: TableProps<T>["onRow"];
  className?: string;
  size?: TableProps<T>["size"];
  /** 桌面子表使用统一表头和分隔线。布局、滚动和分页沿用调用方配置。 */
  desktopDetail?: boolean;
  deferInitialHeader?: boolean;
  /** 仅后台预挂的桌面列表在激活后装配表格，直达时仍立即显示表头。 */
  preMounted?: boolean;
} & TablePaging) {
  const loadingMode = useContext(TableLoadingContext);
  const mobile = useH5Viewport();
  const preMounted = props.preMounted;
  const loading = Boolean(props.loading || loadingMode === "preparing");
  const [headerReady, setHeaderReady] = useState(mobile || (!preMounted && (!props.deferInitialHeader || !loading)));
  const waitingForFrame = !mobile && !headerReady;
  const showHeaderWhileLoading = props.showHeaderWhileLoading ?? loadingMode !== "default";
  const defaultRowKey = (row: T) => {
    const candidate = row as T & {
      id?: string | number;
      key?: string | number;
      code?: string | number;
      no?: string | number;
    };
    return String(candidate.id ?? candidate.key ?? candidate.code ?? candidate.no ?? JSON.stringify(row));
  };
  // 前端分页自管状态：默认开启；显式 controlledPaging 时交回调用方做服务端分页。
  const [innerPage, setInnerPage] = useState(1);
  const [innerSize, setInnerSize] = useState(props.pageSize ?? 10);
  const manualSize = useRef(false);
  const controlled = props.controlledPaging === true;
  // 记录调用方上一次传入的 page 值：仅当该值「真的发生变化」时才重置内部页码。
  // 不依赖 innerPage 判断，否则内部翻页（onChange→setInnerPage）会被立刻拉回 props.page，
  // 形成反馈闭环，使客户端自管翻页永远停在首页（行 11 永不出现）。回归见 DataTable.test
  // 用例“前端分页（默认）内部自管翻页，不回调调用方”。
  const prevPageRef = useRef(props.page);
  const settledRows = useRef<T[]>([]);
  const tableContent = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!loading) settledRows.current = props.rows;
  }, [loading, props.rows]);
  const retainResult = props.retainResult && loadingMode !== "preparing";
  const displayedRows = loadingMode === "preparing" ? [] : loading && !retainResult ? settledRows.current : props.rows;
  const refreshing = Boolean(loading && (displayedRows.length || retainResult));
  useLayoutEffect(() => {
    tableContent.current?.toggleAttribute("inert", refreshing);
  }, [refreshing, waitingForFrame]);

  useEffect(() => {
    // 前端分页：尊重调用方期望的每页大小（缺省 10）；prop 变化时同步，覆盖初始值。
    // 受控分页（controlledPaging）完全由调用方驱动，无需内管页大小。
    if (controlled || !props.pageSize || manualSize.current) return;
    setInnerSize(props.pageSize);
    setInnerPage(1);
  }, [controlled, props.pageSize]);

  useEffect(() => {
    // 前端分页时同步调用方的页码期望：仅当「调用方把 page 改成了新值」（如筛选变化后
    // setPage(1)）才重置内部页码，避免吞掉翻页信号导致空白页。
    // 依赖只放 [controlled, props.page] —— 不放 innerPage，否则内部翻页会被立即拉回。
    if (controlled) return;
    if (props.page && props.page !== prevPageRef.current) {
      prevPageRef.current = props.page;
      setInnerPage(props.page);
    }
  }, [controlled, props.page]);

  useEffect(() => {
    if (!controlled && props.resetKey !== undefined) setInnerPage(1);
  }, [controlled, props.resetKey]);

  const recordLayout = mobile && props.h5Summary;
  const rightExpand = Boolean(recordLayout && props.expandable && props.h5ExpandRight);
  const desktopDetail = !mobile && props.desktopDetail;
  const columns = useMemo<ColumnsType<T>>(() => {
    if (recordLayout) {
      const records = h5RecordColumns(props.columns, recordLayout, props.h5Details, props.h5DefaultOpen);
      return rightExpand ? [...records, Table.EXPAND_COLUMN] : records;
    }
    const source = desktopDetail ? desktopDetailColumns(props.columns) : props.columns;
    return source.map(column => {
      const cellClass = mobile ? isActionColumn(column) && "h5-table-actions" : desktopCellClass(column);
      if (!cellClass) return column;
      return { ...column, className: [column.className, cellClass].filter(Boolean).join(" ") };
    });
  }, [props.columns, props.h5Details, props.h5DefaultOpen, recordLayout, rightExpand, desktopDetail, mobile]);

  const noColumns = (!mobile || Boolean(props.showH5NoColumns)) && !props.columns.length;
  const initialLoading = loading && (!refreshing || noColumns);
  useEffect(() => {
    if (!waitingForFrame || preMounted) return;
    // 预取结果立即返回时只挂载一次表格。慢请求在首帧反馈后显示配置表头。
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setHeaderReady(true)); });
    return () => cancelAnimationFrame(frame);
  }, [waitingForFrame, preMounted]);
  const emptyContent = noColumns ? <>
    <strong>当前没有可显示的列</strong>
    <span>请在「设置 → 配置中心 → 字段配置 → 列表字段」勾选需要显示的列，或联系管理员。</span>
  </> : props.emptyText ?? "暂无数据";
  const mobileList = mobile && controlled && Boolean(props.h5Summary);
  const tableState = (
    <DataState loading={initialLoading || waitingForFrame} loadingLabel="正在加载数据"
      className={initialLoading || waitingForFrame ? "ui-table-loading" : noColumns ? "ui-datatable ui-datatable__empty" : "ui-datatable__empty"}
      loadingContent={mobile ? mobileList ? <H5ListSkeleton rows={3} /> : <Spin /> : <div className="ui-table-skeleton" aria-hidden="true"><span /><span /><span /></div>}
      emptyText={mobileList && !props.loadFailed ? <H5EmptyState>{emptyContent}</H5EmptyState>
        : <>{!mobile && <InboxOutlined aria-hidden className="ui-table-empty-icon" />}{emptyContent}</>} />
  );
  if (!mobile && props.loadFailed && !loading && !displayedRows.length) return null;
  if (noColumns || waitingForFrame || (initialLoading && !showHeaderWhileLoading)) return tableState;
  const defaultPagination = controlled
    ? {
        current: props.page,
        pageSize: props.pageSize,
        total: props.total,
        showSizeChanger: true,
        onChange: props.onPageChange,
      }
    : {
        current: innerPage,
        pageSize: innerSize,
        total: props.total ?? props.rows.length,
        showSizeChanger: true,
        onChange: (p: number, s: number) => {
          if (s !== innerSize) manualSize.current = true;
          setInnerPage(p);
          setInnerSize(s);
        },
      };
  const pagination: NonNullable<TableProps<T>["pagination"]> = props.pagination ?? defaultPagination;
  // 有完整列宽的桌面分页表在骨架和数据阶段共用 colgroup，避免按首批内容重排列头。
  const fixedColumns = !mobile && controlled && !props.scroll && columns.length > 0
    && columns.every(column => typeof column.width === "number" && !("children" in column));
  const tableScroll = fixedColumns && (initialLoading || displayedRows.length)
    ? { x: "100%" }
    : displayedRows.length && !recordLayout ? (props.scroll ?? { x: "max-content" }) : undefined;
  const renderDesktopDetails = mobile ? undefined : props.expandable?.expandedRowRender;
  let expandable = props.expandable;
  if (renderDesktopDetails) {
    // 默认展开入口固定在左侧，显式放置的列由调用方管理。
    const pinExpandColumn = expandable?.showExpandColumn !== false && !props.rowSelection && !columns.includes(Table.EXPAND_COLUMN);
    expandable = {
      columnWidth: 40,
      ...(pinExpandColumn && { fixed: "left" }),
      ...expandable,
      expandedRowRender: (...args) => (
        <div className="ui-table-expanded-content">{renderDesktopDetails(...args)}</div>
      ),
    };
  } else if (recordLayout && expandable) {
    expandable = {
      columnWidth: 36,
      ...expandable,
      ...(rightExpand ? { expandIcon: ({ expanded, record, onExpand, expandable }) => expandable ? <H5DisclosureButton
        className="h5-row-expand" expanded={expanded}
        onClick={(event) => { event.stopPropagation(); onExpand(record, event); }} /> : null } : {}),
    };
  }

  return (
    <div className={[
      "ui-table-wrap ui-datatable",
      recordLayout && "ui-datatable--records",
      renderDesktopDetails && "ui-datatable--desktop-details",
      desktopDetail && "ui-desktop-detail-table",
      props.className,
    ].filter(Boolean).join(" ")}>
      <div ref={tableContent} aria-hidden={refreshing || undefined} aria-busy={loading || undefined}>
        <Table<T>
          aria-label={props.ariaLabel}
          size={props.size ?? "small"}
          columns={columns}
          showHeader={!recordLayout || Boolean(props.rowSelection)}
          tableLayout={recordLayout || fixedColumns ? "fixed" : undefined}
          dataSource={displayedRows}
          rowKey={props.rowKey ?? defaultRowKey}
          expandable={expandable}
          rowSelection={recordLayout && props.rowSelection ? { columnWidth: 36, ...props.rowSelection } : props.rowSelection}
          onRow={props.onRow}
          scroll={tableScroll}
          pagination={mobile && pagination !== false ? h5PaginationOptions(loading || pagination.disabled,
            props.h5HideSinglePage ? { ...pagination, hideOnSinglePage: true } : pagination) : pagination}
          locale={{ emptyText: tableState }}
        />
      </div>
      {refreshing ? <div className="ui-table-refresh" role="status" aria-live="polite" aria-label="正在更新数据">
        <LoadingOutlined spin aria-hidden />正在更新数据…
      </div> : null}
    </div>
  );
}

// 保留行类型推断。行、列和回调等属性引用不变时跳过父组件引起的重绘。
export const DataTable = memo(DataTableView) as typeof DataTableView;
