import { createContext, type ReactNode } from "react";

// 页面外壳只提供加载模式，不应因这个上下文加载整套表格控件。
export const TableLoadingContext = createContext<"default" | "headers" | "preparing">("default");

export function DataTableLoadingProvider({ children, enabled = true, preparing = false }: { children: ReactNode; enabled?: boolean; preparing?: boolean }) {
  const mode = enabled ? (preparing ? "preparing" : "headers") : "default";
  return <TableLoadingContext.Provider value={mode}>{children}</TableLoadingContext.Provider>;
}
