export const saleTypes = {
  RECOVERY: { scope: "SALEREC", title: "售出回收账号" },
  PICKUP: { scope: "SALETH", title: "售出提号账号" },
  CONSIGNMENT: { scope: "SALEDG", title: "售出代挂账号" },
} as const;
export type SaleInventoryType = keyof typeof saleTypes;
