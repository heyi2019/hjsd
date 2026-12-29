import { PERMISSION_LABEL } from "@/shared/lib/labels";

export function missingDependencies(selected: ReadonlySet<string>) {
  return [
    ["customer.contact.read", "customer.read"], ["customer.contact.export", "customer.contact.read"],
    ["customer.contact.export", "customer.export"],
    ["order.password.read", "order.read"],
    ["order.export", "order.read"], ["inventory.export", "inventory.read"],
    ["wechat.read.team", "wechat.read"], ["wechat.read.all", "wechat.read"],
  ].filter(([code, need]) => selected.has(code) && !selected.has(need))
    .map(([code, need]) => `${PERMISSION_LABEL[code]}需要${PERMISSION_LABEL[need]}。`);
}
