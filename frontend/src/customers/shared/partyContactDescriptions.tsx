import { Descriptions } from "antd";
import type { ReactNode } from "react";
import type { PartyContacts } from "@/shared/api/types/customers";
import { partyContactFields } from "./partyContacts";

/** Descriptions 直接读取子项属性，这里返回条目而非包装组件。 */
export function partyContactDescriptions(contacts: PartyContacts, afterWechat?: ReactNode) {
  return partyContactFields.flatMap(({ key, label }) => {
    const item = <Descriptions.Item key={key} label={label}>{contacts[key] || "-"}</Descriptions.Item>;
    return key === "wechat" && afterWechat ? [item, afterWechat] : [item];
  });
}
