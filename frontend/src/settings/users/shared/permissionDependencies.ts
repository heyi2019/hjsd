import { PERMISSION_LABEL } from "@/shared/lib/labels";

const requirements = [
    ["customer.contact.read", "customer.read"], ["customer.contact.export", "customer.contact.read"],
    ["customer.contact.export", "customer.export"],
    ["order.password.read", "order.read"],
    ["order.export", "order.read"], ["inventory.export", "inventory.read"],
    ["wechat.read.team", "wechat.read"], ["wechat.read.all", "wechat.read"],
];

export function requiredAdditions(selected: ReadonlySet<string>) {
  const result = new Set(selected);
  for (const grant of result) {
    for (const [code, need] of requirements) if (grant === code) result.add(need);
  }
  return [...result].filter(code => !selected.has(code));
}

export function missingDependencies(selected: ReadonlySet<string>) {
  return requirements.filter(([code, need]) => selected.has(code) && !selected.has(need))
    .map(([code, need]) => `${PERMISSION_LABEL[code]}需要${PERMISSION_LABEL[need]}。`);
}
