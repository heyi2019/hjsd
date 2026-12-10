import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { useMatch } from "react-router-dom";
import { ORDER_LEDGER_DETAIL_PATH } from "@/business/businessCenter";
import { useH5ListNavigation } from "@h5/shared/ui/useH5ListNavigation";
import type { useLedgerInlineEdit } from "@/business/orders/ledger/useLedgerInlineEdit";
import type { OrdersLedgerTable } from "@/business/orders/ledger/OrdersLedgerTable";
import { H5OrderLedgerDetail } from "./H5OrderLedgerDetail";
import { H5OrdersList } from "./H5OrdersList";

type TableProps = ComponentProps<typeof OrdersLedgerTable>;
type DetailProps = ComponentProps<typeof H5OrderLedgerDetail>;

export function H5OrdersLedger({ list, editor, columns, renderDetail, renderCard }: {
  list: TableProps["list"] & { load: () => Promise<void> };
  editor: DetailProps["editor"] & Pick<ReturnType<typeof useLedgerInlineEdit>, "leaveH5Detail">;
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
      {renderCard(<H5OrdersList rows={list.orders} columns={columns} loading={list.loading} error={Boolean(list.loadError)}
        page={list.page} pageSize={list.pageSize} total={list.pageTotal} onOpen={(order) => open(`/business/ledger/${order.id}`)}
        onPageChange={(page, size) => { list.setPage(page); list.setPageSize(size); }}
        onReload={() => void list.load()}
        keyword={list.keyword}
        onKeywordChange={(value) => { list.setKeyword(value); list.setPage(1); }}
        orderStatusFilter={list.orderStatusFilter}
        onStatusFilterChange={(value) => { list.setOrderStatusFilter(value); list.setPage(1); }} />)}
    </div>
    {match && <H5OrderLedgerDetail key={detailPath} orderId={Number(match.params.orderId)}
      orders={list.orders} listLoading={list.loading} columns={columns} editor={editor} renderDetail={renderDetail} />}
  </>;
}
