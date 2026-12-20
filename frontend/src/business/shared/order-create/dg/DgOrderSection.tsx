import { CustomFieldSection } from "../../../../shared/forms/configurable-field/custom-fields";
import type { EmployeeOption, GameTypeOption } from "../../../../shared/api/types/org";
import { RecoveryAccountSection } from "../recovery/RecoveryAccountSection";
import { sectionLabel } from "../../../../shared/forms/configurable-field/context";
import { CustomerSection } from "../../forms/CustomerSection";

/** 代挂前端表单：沿用统一出售事实登记，订单创建阶段只登记寄售账号与委托客户。 */
export function DgOrderSection(props: { desktopCreate?: boolean; gameTypes?: GameTypeOption[]; employees?: EmployeeOption[]; onPartyInteraction?: () => void }) {
  const participantTitle = sectionLabel("PARTICIPANT", "委托客户");
  return (
    <>
      <RecoveryAccountSection desktopCreate={props.desktopCreate} gameTypes={props.gameTypes} employees={props.employees} businessResponsibleLabel="代挂操作人" accountExtras={<CustomFieldSection section="ACCOUNT_PRODUCT" testIdSuffix="account" />}>
        <CustomFieldSection section="BUSINESS" testIdSuffix="business" />
        <CustomFieldSection section="DELIVER" testIdSuffix="deliver" />
      </RecoveryAccountSection>

      <CustomerSection desktopCreate={props.desktopCreate} createPermission="order.create" consignment title={participantTitle} onPartyInteraction={props.onPartyInteraction}
        customerExtras={<CustomFieldSection section="PARTICIPANT" testIdSuffix="participant" />} />
    </>
  );
}
