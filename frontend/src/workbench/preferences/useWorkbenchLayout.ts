import { createChangeListeners } from "../../shared/state/changeListeners";
import { useEffect, useState } from "react";
import { readWorkbenchLayout, type WorkbenchLayout } from "./workbenchLayout";

const layoutChanges = createChangeListeners();

export function useWorkbenchLayout(dataOwnerKey: string, mobile: boolean) {
  const layoutKey = "workbench.layout.v1." + (mobile ? "mobile." : "desktop.") + dataOwnerKey;
  const [saved, setSaved] = useState(() => ({ key: layoutKey, layout: readWorkbenchLayout(layoutKey) }));
  useEffect(() => layoutChanges.subscribe(() => {
    setSaved({ key: layoutKey, layout: readWorkbenchLayout(layoutKey) });
  }), [layoutKey]);
  const layout = saved.key === layoutKey ? saved.layout : readWorkbenchLayout(layoutKey);
  const saveLayout = (next: WorkbenchLayout) => {
    localStorage.setItem(layoutKey, JSON.stringify(next));
    layoutChanges.notify();
  };
  return { layoutKey, layout, saveLayout };
}
