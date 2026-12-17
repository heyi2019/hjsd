import { createChangeListeners } from "../../shared/state/changeListeners";
import { useEffect, useState } from "react";
import { readWorkbenchLayout, type WorkbenchLayout } from "./workbenchLayout";

const layoutChanges = createChangeListeners();

// 旧版曾把分时配置混在个人布局里。仅清除该字段，不上传个人值，也不重置其他偏好。
function removeLegacySchedule(key: string) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved && typeof saved === "object" && "schedule" in saved) {
      delete saved.schedule;
      localStorage.setItem(key, JSON.stringify(saved));
    }
  } catch {
    // 存储不可用时，布局读取仍会回退默认值，欢迎语始终来自后台。
  }
}

export function useWorkbenchLayout(dataOwnerKey: string, mobile: boolean) {
  const layoutKey = "workbench.layout.v1." + (mobile ? "mobile." : "desktop.") + dataOwnerKey;
  useEffect(() => {
    removeLegacySchedule("workbench.layout.v1.mobile." + dataOwnerKey);
    removeLegacySchedule("workbench.layout.v1.desktop." + dataOwnerKey);
  }, [dataOwnerKey]);
  const [saved, setSaved] = useState(() => ({ key: layoutKey, layout: readWorkbenchLayout(layoutKey, mobile) }));
  useEffect(() => layoutChanges.subscribe(() => {
    setSaved({ key: layoutKey, layout: readWorkbenchLayout(layoutKey, mobile) });
  }), [layoutKey, mobile]);
  const layout = saved.key === layoutKey ? saved.layout : readWorkbenchLayout(layoutKey, mobile);
  const saveLayout = (next: WorkbenchLayout) => {
    localStorage.setItem(layoutKey, JSON.stringify(mobile ? { ...next, financeShortcutsConfigured: true } : next));
    layoutChanges.notify();
  };
  return { layoutKey, layout, saveLayout };
}
