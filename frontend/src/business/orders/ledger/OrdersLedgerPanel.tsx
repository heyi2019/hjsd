import type { useLedgerInlineEdit } from "./actions/useLedgerInlineEdit";
import { Switch } from "antd";
import { memo, useEffect, useState, type ComponentProps, type ReactNode, type Ref } from "react";
import type { Order } from "../../../shared/api/types/orders";
import { OrdersLedgerExpandedRow } from "./table/OrdersLedgerExpandedRow";
import { OrdersLedgerCard } from "./OrdersLedgerCard";
import { useLedgerColumns } from "./table/useLedgerColumns";
import { OrdersLedgerTable } from "./table/OrdersLedgerTable";
import { H5OrdersLedger } from "@h5/business/orders/ledger/H5OrdersLedger";
import { columnKey, visibleColumnKeys } from "@/shared/lib/lists/listColumns";
import { LedgerOrderStatus } from "./table/LedgerOrderStatus";
import "./OrdersLedgerPanel.css";

type CardProps = ComponentProps<typeof OrdersLedgerCard>;
type TableProps = ComponentProps<typeof OrdersLedgerTable>;
type DetailProps = ComponentProps<typeof OrdersLedgerExpandedRow>;
type H5Props = ComponentProps<typeof H5OrdersLedger>;

function LedgerPanel({ deferFilters, list, editor, rowActions, operatorUsername, onNavigate, createAction, mobile, active }: {
  list: CardProps["list"] & TableProps["list"] & { load: DetailProps["load"] };
  editor: Pick<ReturnType<typeof useLedgerInlineEdit>, "openLedgerEditor"> & TableProps["editor"] & DetailProps["editor"] & H5Props["editor"] & {
    editorRegion?: Ref<HTMLDivElement>;
    detailTriggerId: (id: string) => string | undefined;
  };
  rowActions: Parameters<typeof useLedgerColumns>[0];
  operatorUsername: DetailProps["operatorUsername"];
  onNavigate?: DetailProps["onNavigate"];
  createAction?: ReactNode;
  mobile: boolean;
  active: boolean;
  deferFilters?: boolean;
}) {
  const { columns, priorityColumns } = useLedgerColumns(rowActions, list.load, list.orders, active);
  const [commonFirst, setCommonFirst] = useState(false);
  const headerActions = !mobile && priorityColumns ? <div className="ledger-header-actions">
    <label title="仅调整本次查看顺序，关闭后恢复已配置的列序和固定列">
      <Switch size="small" checked={commonFirst} onChange={setCommonFirst} aria-label="常用列优先" />
      常用列优先
    </label>
    {createAction}
  </div> : createAction;
  const visibleColumns = mobile ? undefined : visibleColumnKeys(columns);
  const showPartyFallback = !columns.some((column) => columnKey(column) === "customers");
  const renderDetail = (order: Order) => <OrdersLedgerExpandedRow order={order} editor={editor} load={list.load}
    operatorUsername={operatorUsername} onNavigate={onNavigate} h5EditFooter={mobile && active}
    showPartyFallback={showPartyFallback}
    desktopSummary={visibleColumns && {
      editTriggerId: editor.detailTriggerId(String(order.id)),
      onEdit: order.account_id != null && editor.inlineEditId == null ? () => void editor.openLedgerEditor(order) : undefined,
      onCollapse: () => editor.handleLedgerExpand(false, order),
      identifiers: visibleColumns.has("order_no") && order.order_no ? [{ label: "订单号", value: order.order_no }] : [],
      status: visibleColumns.has("status") && <span className="ledger-status">
        <LedgerOrderStatus status={order.status} />
      </span>,
    }} />;
  // 快速返回时一次挂载工具栏与表格，慢请求仍允许在数据到达前使用筛选。
  const [preparing, setPreparing] = useState(Boolean(deferFilters && !mobile && list.loading));
  if (preparing && (!list.loading || mobile || list.loadError || list.summaryError)) setPreparing(false);
  useEffect(() => {
    if (!preparing) return;
    const timer = window.setTimeout(() => setPreparing(false), 120);
    return () => window.clearTimeout(timer);
  }, [preparing]);
  if (preparing) return <div className="ui-table-skeleton" role="status" aria-label="正在加载订单台账" aria-busy="true">
    <span /><span /><span />
  </div>;
  const renderCard = (children: ReactNode) => (
    <OrdersLedgerCard mobile={mobile} list={list} employees={editor.employees} createAction={headerActions}>{children}</OrdersLedgerCard>
  );
  return (
    <section className="ui-stack orders-ledger-panel">
      {mobile
        ? <H5OrdersLedger list={list} editor={editor} columns={columns} renderDetail={renderDetail} renderCard={renderCard} />
        : renderCard(<OrdersLedgerTable list={list} editor={editor} columns={commonFirst && priorityColumns ? priorityColumns : columns}
          renderExpandedRow={order => editor.inlineEditId != null && editor.inlineEditId === order.account_id
            ? <div ref={editor.editorRegion}>{renderDetail(order)}</div> : renderDetail(order)} />)}
    </section>
  );
}

// 查询与弹窗在面板外管理。桌面隐藏页不重复绘表，激活时总是接收最新数据和操作。
export const OrdersLedgerPanel = memo(LedgerPanel, (_, next) => !next.mobile && !next.active);
