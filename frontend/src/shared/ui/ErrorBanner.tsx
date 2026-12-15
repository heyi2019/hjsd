/** 错误条：按错误码给可执行的下一步，而不只是复述报错。 */
import { Alert, Button, type ButtonProps } from "antd";
import type { NormalizedError } from "../api/client";
import { useModalErrorScroll } from "../hooks/useModalErrorScroll";
import type { Permission } from "../state/session";
import { PermissionButton } from "./PermissionButton";

const HINTS: Record<string, string> = {
  AUTH_REQUIRED: "请先登录或选择开发用户。",
  TOKEN_EXPIRED: "登录已过期，请重新登录。",
  PERMISSION_DENIED: "当前角色无此权限，请联系管理员。",
  POOL_ROUTE_MISSING: "尚未配置唯一默认资金账户，请到「设置 → 配置中心 → 业务主数据 → 资金账户」设置默认账户。",
  POOL_DISABLED: "资金账户已停用，请改用启用中的资金账户。",
  CUSTOMER_DISABLED: "客户已拉黑，不能作为新订单参与方。",
  COUNTERPARTY_DISABLED: "合作方已拉黑，不能作为新订单参与方。",
  PAYMENT_EXCEEDS_RECEIVABLE: "金额超过可收/可结算上限，请核对后重填。",
  ORDER_STATUS_CONFLICT: "订单当前状态不允许该操作，请刷新详情。",
  VALIDATION_ERROR: "提交内容未通过校验，请检查必填项与格式。",
};

export function ErrorBanner(props: {
  /** 页面统一传入 normalizeError() 产出的错误对象。 */
  error?: NormalizedError | null;
  onRetry?: () => void;
  retryPermission?: Permission;
  retryDisabled?: boolean;
  retrying?: boolean;
  retryText?: string;
  showIcon?: boolean;
}) {
  const ref = useModalErrorScroll(props.error);
  const message = props.error?.message;
  const code = props.error?.code;
  if (!message) return null;
  const hint = code ? HINTS[code] : undefined;
  const errors = code === "VALIDATION_ERROR" ? props.error?.details?.errors : undefined;
  const reasons: string[] = [];
  if (Array.isArray(errors)) {
    for (const item of errors) {
      if (!item || typeof item.msg !== "string" || !item.msg) continue;
      const reason = item.msg === "Field required" ? "此项必填" : item.msg;
      reasons.push(typeof item.field === "string" && item.field ? `${item.field}：${reason}` : reason);
    }
  }
  const canRetry = Boolean(props.onRetry) && !["AUTH_REQUIRED", "TOKEN_EXPIRED", "PERMISSION_DENIED"].includes(code ?? "");
  const retryButtonProps: ButtonProps = {
    type: "link",
    size: "small",
    loading: props.retrying,
    disabled: props.retryDisabled,
    onClick: props.onRetry,
    children: props.retryText ?? "重新加载",
  };
  const retryButton = props.retryPermission
    ? <PermissionButton {...retryButtonProps} permission={props.retryPermission} />
    : <Button {...retryButtonProps} />;
  return (
    <Alert
      ref={ref}
      className="ui-error-banner"
      type="error"
      showIcon={props.showIcon ?? true}
      role="alert"
      aria-live="assertive"
      message={message}
      description={reasons.length ? <ul>{reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul> : hint}
      action={canRetry ? retryButton : undefined}
    />
  );
}
