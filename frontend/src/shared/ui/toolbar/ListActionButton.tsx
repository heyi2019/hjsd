import { PlusOutlined } from "@ant-design/icons";
import type { ComponentProps } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { PermissionButton } from "../PermissionButton";

/** 列表上的新增或划转入口。表单提交和表格行内操作各自保留原按钮。 */
export function ListActionButton({
  className, icon = <PlusOutlined aria-hidden />, ...props
}: Omit<ComponentProps<typeof PermissionButton>, "type">) {
  const mobile = useH5Viewport();
  const action = mobile ? "h5-toolbar-action" : "ui-list-action";
  return <PermissionButton {...props} icon={icon} type={mobile ? "primary" : "text"}
    className={className ? `${action} ${className}` : action} />;
}
