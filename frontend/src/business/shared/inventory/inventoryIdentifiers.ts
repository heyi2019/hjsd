/** 库存展开行和手机详情共用编号，是否展示仍由当前列表的可见列决定。 */
export function inventoryIdentifierValues(stockNo: string | null | undefined, orderNo: string | null | undefined) {
  return {
    stock_no: { label: "库存编号", value: stockNo },
    order_no: { label: "订单号", value: orderNo },
  };
}

export function visibleInventoryIdentifiers(visible: ReadonlySet<string>, stockNo?: string | null, orderNo?: string | null) {
  return Object.entries(inventoryIdentifierValues(stockNo, orderNo)).flatMap(([key, { label, value }]) =>
    visible.has(key) && value && value !== "-"
      ? [{ key, label, value }]
      : []);
}
