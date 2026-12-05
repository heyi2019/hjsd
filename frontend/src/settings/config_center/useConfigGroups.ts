import { useSession } from "../../shared/state/session";
import { CONFIG_CENTER_GROUP_ORDER, CONFIG_GROUP_LABEL, SETTINGS_ITEMS } from "../configCatalog";

export function useConfigGroups() {
  const { can } = useSession();
  return CONFIG_CENTER_GROUP_ORDER.map((code) => ({
    code,
    label: CONFIG_GROUP_LABEL[code],
    items: SETTINGS_ITEMS.filter((item) => item.group === code && (!item.permission || can(item.permission))),
  })).filter((group) => group.items.length > 0);
}
