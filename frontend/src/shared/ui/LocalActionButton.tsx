import { Button, type ButtonProps } from "antd";

type Action = "onRetry" | "onView" | "onDismiss" | "onDraftChange" | "onResetFilter";
type OneAction = {
  [K in Action]: Record<K, NonNullable<ButtonProps["onClick"]>>
    & Partial<Record<Exclude<Action, K>, never>>;
}[Action];

type Props = Pick<ButtonProps, "type" | "size" | "icon" | "disabled" | "children" | "aria-label"> & OneAction;

/** 只处理读取、视图及未提交草稿。写入操作必须走 PermissionButton。 */
export function LocalActionButton({ type, size, icon, disabled, children, "aria-label": label,
  onRetry, onView, onDismiss, onDraftChange, onResetFilter }: Props) {
  return <Button htmlType="button" type={type} size={size} icon={icon} disabled={disabled} aria-label={label}
    onClick={onRetry ?? onView ?? onDismiss ?? onDraftChange ?? onResetFilter}>{children}</Button>;
}
