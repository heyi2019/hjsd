import { createContext } from "react";

export type BalanceReturn = {
  day?: string;
  pool?: number;
  keyword: string;
  sort: string;
};

// 流水下钻会重建资金页内容，仅在本次导航中保存来源条件，不保存余额。
export const BalanceNavigation = createContext<{
  restore?: BalanceReturn;
  remember: (source?: BalanceReturn) => void;
}>({ remember: () => undefined });
