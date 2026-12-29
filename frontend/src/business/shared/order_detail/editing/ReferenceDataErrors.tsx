import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { Alert } from "antd";
import { normalizeError } from "../../../../shared/api/client";

export function ReferenceDataErrors({ employeeError, poolError, retryEmployees, retryPools }: {
  employeeError: unknown;
  poolError: unknown;
  retryEmployees: () => Promise<unknown>;
  retryPools: () => Promise<unknown>;
}) {
  return <>
    {employeeError ? <Alert type="error" showIcon message={`员工目录加载失败：${normalizeError(employeeError).message}`}
      action={<LocalActionButton type="link" size="small" onRetry={() => { void retryEmployees().catch(() => undefined); }}>重试员工</LocalActionButton>} /> : null}
    {poolError ? <Alert type="error" showIcon message={`资金账户加载失败：${normalizeError(poolError).message}`}
      action={<LocalActionButton type="link" size="small" onRetry={() => { void retryPools().catch(() => undefined); }}>重试资金账户</LocalActionButton>} /> : null}
  </>;
}
