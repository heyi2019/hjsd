import type { InputRef } from "antd";
import { createContext, createRef, useContext, useState, type ReactNode } from "react";

function createTargets() {
  return { search: createRef<InputRef>(), currentPeriod: createRef<HTMLButtonElement>(), allPeriods: createRef<HTMLButtonElement>(), filterToggle: createRef<HTMLButtonElement>() };
}

const ListFilterFocus = createContext<ReturnType<typeof createTargets> | null>(null);

/** 每张列表独立保存筛选入口，避免隐藏页签或其他列表抢走焦点。 */
export function ListFilterFocusScope({ children }: { children: ReactNode }) {
  const [targets] = useState(createTargets);
  return <ListFilterFocus.Provider value={targets}>{children}</ListFilterFocus.Provider>;
}

export function useListFilterFocus() {
  return useContext(ListFilterFocus);
}
