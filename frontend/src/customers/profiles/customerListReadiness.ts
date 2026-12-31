import { createContext } from "react";

// 客户面板只通知外壳是否可启动后台预取，不传递客户数据。
export const CustomerListReadiness = createContext<((ready: boolean) => void) | null>(null);
