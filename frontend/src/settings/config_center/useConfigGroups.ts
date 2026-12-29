import { useMemo } from "react";
import { useSession } from "../../shared/state/session";
import { CONFIG_CENTER_GROUP_ORDER, CONFIG_GROUP_LABEL, SETTINGS_ITEMS } from "../configCatalog";

export type ConfigGroup = ReturnType<typeof useConfigGroups>[number];
export type ConfigItem = ConfigGroup["items"][number];

export function filterConfigGroups(groups: ConfigGroup[], query: string) {
  const term = query.trim().toLowerCase();
  if (!term) return groups;
  return groups.map(group => ({
    ...group,
    items: group.items.filter(item => [group.label, item.label, item.navLabel, item.summary, item.key]
      .some(text => text?.toLowerCase().includes(term))),
  })).filter(group => group.items.length);
}

export function findConfigItem(groups: ConfigGroup[], key: string) {
  return groups.find(group => group.items.some(item => item.key === key))?.items.find(item => item.key === key);
}

export function selectedConfigItem(groups: ConfigGroup[], key: string) {
  return findConfigItem(groups, key) ?? findConfigItem(groups, "order-types") ?? groups[0]?.items[0];
}

export function useConfigGroups() {
  const { can } = useSession();
  return useMemo(() => CONFIG_CENTER_GROUP_ORDER.map(code => ({
    code,
    label: CONFIG_GROUP_LABEL[code],
    items: SETTINGS_ITEMS.filter(item => item.group === code
      && (!item.permission || can(item.permission))
      && (!item.anyPermission || item.anyPermission.some(permission => can(permission)))),
  })).filter(group => group.items.length > 0), [can]);
}
