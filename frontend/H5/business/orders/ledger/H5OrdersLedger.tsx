import { H5OrderEmployeesContext } from "@h5/business/shared/order_detail/H5OrderDisclosure";
import { memo, startTransition, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { useMatch } from "react-router-dom";
import { ORDER_LEDGER_DETAIL_PATH } from "@/business/businessCenter";
import { useH5ListNavigation } from "@h5/shared/ui/useH5ListNavigation";
import type { useLedgerInlineEdit } from "@/business/orders/ledger/actions/useLedgerInlineEdit";
import { OrdersLedgerEmpty, type OrdersLedgerTable } from "@/business/orders/ledger/table/OrdersLedgerTable";
import { H5OrderLedgerDetail } from "./H5OrderLedgerDetail";
import { H5OrdersList } from "./H5OrdersList";

type TableProps = ComponentProps<typeof OrdersLedgerTable>;
type DetailProps = ComponentProps<typeof H5OrderLedgerDetail>;

// 保留列表节点供返回时恢复焦点。详情打开期间不随详情请求反复构建隐藏的订单卡片。
const LedgerList = memo(function LedgerList({ children }: { hidden: boolean; children: ReactNode }) {
  return <>{children}</>;
}, (_, next) => next.hidden);

export function H5OrdersLedger({ list, editor, columns, renderDetail, renderCard }: {
  list: TableProps["list"] & { allocationComplete?: boolean; load: () => Promise<void> };
  editor: DetailProps["editor"] & Pick<ReturnType<typeof useLedgerInlineEdit>, "leaveH5Detail" | "ensureEmployees"> & {
    openAllocation?: ComponentProps<typeof H5OrdersList>["onAllocation"];
  };
  columns: TableProps["columns"];
  renderDetail: DetailProps["renderDetail"];
  renderCard: (children: ReactNode) => ReactNode;
}) {
  const match = useMatch(ORDER_LEDGER_DETAIL_PATH);
  const detailPath = match?.pathname;
  const open = useH5ListNavigation(detailPath);
  const leaveDetail = useRef(editor.leaveH5Detail);
  leaveDetail.current = editor.leaveH5Detail;

  useLayoutEffect(() => {
    if (detailPath) return () => leaveDetail.current();
  }, [detailPath]);

  return <>
    <div hidden={Boolean(match)}>
      <LedgerList hidden={Boolean(match)}>
        {!match && renderCard(<H5OrdersList rows={list.orders} columns={columns}
          pendingAllocation={list.allocationStatus === "pending"} allocationComplete={list.allocationComplete}
          emptyText={<OrdersLedgerEmpty list={list} mobile />}
          loading={list.loading} error={Boolean(list.loadError)}
          onAllocation={editor.openAllocation} page={list.page} pageSize={list.pageSize} total={list.pageTotal} onOpen={(order) => {
            open(`/business/ledger/${order.id}`);
            const cached = editor.ledgerOrderDetails[order.id]?.account.id === order.account_id;
            startTransition(() => { void editor.loadLedgerDetail(order, cached); });
          }}
          onPageChange={(page, size) => { list.setPage(page); list.setPageSize(size); }}
          onReload={list.load} />)}
      </LedgerList>
    </div>
    {match && <H5OrderEmployeesContext.Provider value={editor.ensureEmployees}>
      <H5OrderLedgerDetail key={detailPath} orderId={Number(match.params.orderId)}
        orders={list.orders} listLoading={list.loading} columns={columns} editor={editor} renderDetail={renderDetail} />
    </H5OrderEmployeesContext.Provider>}
  </>;
}
