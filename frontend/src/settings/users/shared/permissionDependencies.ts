import { PERMISSION_LABEL } from "@/shared/lib/labels";

export function missingDependencies(selected: ReadonlySet<string>) {
  return [
    ["order.password.read", "order.read"],
    ["order.export", "order.read"], ["inventory.export", "inventory.read"],
    ["wechat.read.team", "wechat.read"], ["wechat.read.all", "wechat.read"],
  ].filter(([code, need]) => selected.has(code) && !selected.has(need))
    .map(([code, need]) => `${PERMISSION_LABEL[code]}需要${PERMISSION_LABEL[need]}。`);
}
