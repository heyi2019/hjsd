import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { useMatch } from "react-router-dom";
import { ORDER_LEDGER_DETAIL_PATH } from "@/business/businessCenter";
import { useMobileListNavigation } from "@h5/shared/ui/useMobileListNavigation";
import type { useLedgerInlineEdit } from "@/business/orders/ledger/useLedgerInlineEdit";
import type { OrdersLedgerTable } from "@/business/orders/ledger/OrdersLedgerTable";
import { MobileOrderLedgerDetail } from "./MobileOrderLedgerDetail";
import { MobileOrdersList } from "./MobileOrdersList";

type TableProps = ComponentProps<typeof OrdersLedgerTable>;
type DetailProps = ComponentProps<typeof MobileOrderLedgerDetail>;

export function MobileOrdersLedger({ list, editor, columns, renderDetail, renderCard }: {
  list: TableProps["list"];
  editor: DetailProps["editor"] & Pick<ReturnType<typeof useLedgerInlineEdit>, "leaveMobileDetail">;
  columns: TableProps["columns"];
  renderDetail: DetailProps["renderDetail"];
  renderCard: (children: ReactNode) => ReactNode;
}) {
  const match = useMatch(ORDER_LEDGER_DETAIL_PATH);
  const detailPath = match?.pathname;
  const open = useMobileListNavigation(detailPath);
  const leaveDetail = useRef(editor.leaveMobileDetail);
  leaveDetail.current = editor.leaveMobileDetail;

  useLayoutEffect(() => {
    if (detailPath) return () => leaveDetail.current();
  }, [detailPath]);

  return <>
    <div hidden={Boolean(match)}>
      {renderCard(<MobileOrdersList rows={list.orders} columns={columns} loading={list.loading} error={Boolean(list.loadError)}
        page={list.page} pageSize={list.pageSize} total={list.pageTotal} onOpen={(order) => open(`/business/ledger/${order.id}`)}
        onPageChange={(page, size) => { list.setPage(page); list.setPageSize(size); }} />)}
    </div>
    {match && <MobileOrderLedgerDetail key={detailPath} orderId={Number(match.params.orderId)}
      orders={list.orders} listLoading={list.loading} columns={columns} editor={editor} renderDetail={renderDetail} />}
  </>;
}
