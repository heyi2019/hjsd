import { canSellInventory } from "@/shared/lib/inventory/inventoryPermissions";

export const defaultLayout = { metrics: [] as string[], hidden: [] as string[] };
export type WorkbenchLayout = typeof defaultLayout & { groups?: string[]; shortcuts?: string[] };
export const defaultMobileLayout: WorkbenchLayout = { metrics: [], hidden: ["studio", "deposit"] };

function workbenchMetrics(mobile: boolean, earnings: boolean) {
  const personal = ["personal-orders", "personal-earnings", "personal-customers"];
  const remaining = ["inventory", "orders", "installments", "overdue-installments", "inventory-overdue"];
  const labels: Record<string, string> = {
    "personal-orders": "我的订单", "personal-earnings": "我的收益", "personal-customers": "我的客户数",
    inventory: "在库账号", orders: "订单总量", installments: "分期合约",
    "overdue-installments": "逾期合约", "inventory-overdue": "在库超期账号",
  };
  const keys = !mobile
    ? [...personal.slice(0, 2), remaining[0], personal[2], ...remaining.slice(1)]
    : !earnings
    ? [personal[0], personal[2], ...remaining]
    : [...personal.slice(0, 2), ...remaining.slice(0, 2), personal[2], ...remaining.slice(2)];
  return keys.filter(key => earnings || key !== "personal-earnings")
    .map(key => ({ id: "workbench-" + key, label: labels[key] }));
}

export function shortcutGroups(can: (permission: string) => boolean, mobile: boolean, layout?: Pick<WorkbenchLayout, "groups" | "shortcuts">) {
  const sell = canSellInventory(can);
  const groups = [
    { id: "sell", label: sell ? "售出" : "库存", items: [
      { id: "sell", label: sell ? "售出库存账号" : "查看库存账号", permission: "order.create" },
    ] },
    { id: "self-owned", label: "自营", items: [
      { id: "HS", label: "自营·回收", permission: "order.create" },
    ] },
    { id: "distribution", label: "分销", items: [
      { id: "TH", label: "提号", permission: "order.create" },
      { id: "DG", label: "代挂", permission: "order.create" },
    ] },
    { id: "studio", label: "工作室", items: [
      { id: "studio", label: "工作室收支", permission: "studio.create" },
      { id: "deposit", label: "押金", permission: "deposit.post" },
    ] },
    { id: "tools", label: "工具", items: [
      { id: "finder", label: "AI 找号", permission: "ai-finder.use" },
      { id: "acquisition", label: "AI获客分析", permission: "wechat.read" },
      { id: "artwork", label: "AI作图", permission: "artwork.use" },
      { id: "describe", label: "AI描述", permission: "artwork.use" },
      ...(!mobile ? [{ id: "weibo", label: "微博铺货", permission: "weibo.use" }] as const : []),
    ] },
  ] as const;
  const rank = (ids?: string[]) => (a: { id: string }, b: { id: string }) => {
    const position = (id: string) => ids?.includes(id) ? ids.indexOf(id) : Number.MAX_SAFE_INTEGER;
    return position(a.id) - position(b.id);
  };
  return [...groups].sort(rank(layout?.groups)).map(group => ({ ...group, items: [...group.items].sort(rank(layout?.shortcuts)).filter(item => can(item.permission) || (item.id === "deposit" && can("deposit.post.studio"))) }))
    .filter(group => group.items.length);
}

export function orderedMetrics(layout: WorkbenchLayout, mobile: boolean, earnings: boolean) {
  const items = workbenchMetrics(mobile, earnings);
  const rank = (id: string) => layout.metrics.includes(id) ? layout.metrics.indexOf(id) : items.length;
  return items.sort((a, b) => rank(a.id) - rank(b.id));
}

export function readWorkbenchLayout(key: string, mobile: boolean): WorkbenchLayout {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    const ids = (value: unknown) => Array.isArray(value)
      ? [...new Set(value.filter((id): id is string => typeof id === "string"))] : [];
    const hidden = ids(saved?.hidden);
    // 旧手机布局没有资金快捷开关，升级时保持原有可见卡片和顺序。
    if (mobile && !saved?.financeShortcutsConfigured) {
      return { metrics: ids(saved?.metrics), hidden: [...new Set([...hidden, ...defaultMobileLayout.hidden])] };
    }
    return { metrics: ids(saved?.metrics), hidden, ...(saved?.groups && { groups: ids(saved.groups) }), ...(saved?.shortcuts && { shortcuts: ids(saved.shortcuts) }) };
  } catch {
    return mobile ? defaultMobileLayout : defaultLayout;
  }
}
