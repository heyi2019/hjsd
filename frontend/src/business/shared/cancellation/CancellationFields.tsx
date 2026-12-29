import { StopOutlined } from "@ant-design/icons";
import { useContext, type ReactNode } from "react";
import { CustomFieldSections } from "@/shared/forms/configurable-field/custom-fields";
import { BusinessRegistrationSection, CompactActions, PermissionButton } from "@/shared/ui";
import { H5FormCardsContext } from "@/shared/ui/modals/BusinessRegistrationForm";

type Props = {
  title: ReactNode;
  h5Icon?: ReactNode;
  headingAction?: ReactNode;
  children: ReactNode;
  testIdSuffix: string;
  customFieldCount: number;
  permission: "inventory.cancel" | "order.cancel" | "installment.cancel";
  submitText: string;
  pending?: boolean;
  disabled?: boolean;
};

/** 取消与退款共用字段区。手机操作跟随最后一个分区，返回沿用弹窗的草稿保护。 */
export function CancellationFields({ title, h5Icon = <StopOutlined />, headingAction, children, testIdSuffix, customFieldCount, permission, submitText, pending, disabled }: Props) {
  const cards = useContext(H5FormCardsContext);
  const actions = cards && <CompactActions divider={false} cancelDisabled={pending} cancelText="返回">
    <PermissionButton permission={permission} className="h5-form-submit" type="primary" danger htmlType="submit" disabled={disabled || pending} loading={pending}>
      {submitText}
    </PermissionButton>
  </CompactActions>;
  return <>
    <BusinessRegistrationSection title={title} action={headingAction} h5Icon={h5Icon} h5Submit={!customFieldCount && actions}>
      {children}
    </BusinessRegistrationSection>
    <CustomFieldSections testIdSuffix={testIdSuffix} afterFields={actions} />
  </>;
}
