import { useState } from "react";

export function isWorkbenchOpen(key?: string) {
  try { return !!key && localStorage.getItem(key) === "open"; }
  catch { return false; }
}

export function useWorkbenchDisclosure(key?: string) {
  const [saved, setSaved] = useState(() => ({ key, open: isWorkbenchOpen(key), mounted: isWorkbenchOpen(key) }));
  const open = saved.key === key ? saved.open : isWorkbenchOpen(key);
  const change = (next: boolean) => {
    setSaved({ key, open: next, mounted: true });
    if (key) {
      try { localStorage.setItem(key, next ? "open" : "closed"); }
      catch { /* 存储不可用时仍可在当前页面展开。 */ }
    }
  };
  return { open, change, mounted: open || (saved.key === key && saved.mounted) };
}
