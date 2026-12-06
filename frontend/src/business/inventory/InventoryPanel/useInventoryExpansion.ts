import { useLayoutEffect, useRef, useState, type Key } from "react";

/** 保留展开行和表格重建前的横向滚动位置。 */
export function useInventoryExpansion() {
  const [expandedOrderIds, setExpandedOrderIds] = useState<Key[]>([]);
  const scrollLeft = useRef(0);

  function expandTo(ids: Key[]) {
    const body = document.querySelector<HTMLElement>(".inventory-table .ant-table-body");
    if (body) scrollLeft.current = body.scrollLeft;
    setExpandedOrderIds(ids);
  }

  useLayoutEffect(() => {
    const body = document.querySelector<HTMLElement>(".inventory-table .ant-table-body");
    if (body && scrollLeft.current) body.scrollLeft = scrollLeft.current;
  }, [expandedOrderIds]);

  function removeExpandedAccount(accountId: number) {
    setExpandedOrderIds((current) => current.filter((id) => !String(id).endsWith(`:${accountId}`)));
  }

  return { expandedOrderIds, expandTo, removeExpandedAccount };
}
