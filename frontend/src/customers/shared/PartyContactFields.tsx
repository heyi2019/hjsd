import { Form, Input } from "antd";
import { Fragment, type ReactNode } from "react";
import { CfgItem } from "@/shared/forms/configurable-field/items";
import { partyContactFields } from "./partyContacts";

type Props = {
  configured?: boolean;
  readOnly?: boolean;
  contactLabel?: string;
  showQQ?: boolean;
  afterWechat?: ReactNode;
};

/** 建档和编辑共用字段顺序和控件，建档时继续读取各自的字段配置。 */
export function PartyContactFields({ configured, readOnly, contactLabel, showQQ = true, afterWechat }: Props) {
  const Field = configured ? CfgItem : Form.Item;
  return <>{partyContactFields.map(({ key, inputLabel }) => {
    if (!showQQ && key === "qq") return null;
    return <Fragment key={key}>
      <Field name={key} label={key === "contact_name" ? contactLabel ?? inputLabel : inputLabel}><Input readOnly={readOnly} /></Field>
      {key === "wechat" ? afterWechat : null}
    </Fragment>;
  })}</>;
}
