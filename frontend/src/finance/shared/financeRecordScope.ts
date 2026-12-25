import { createContext } from "react";

/** 审计入口的原记录范围。普通资金页签不指定记录编号。 */
export const FinanceRecordScope = createContext<number | undefined>(undefined);
