import { Alert, Form } from "antd";
import { useEffect, useState, type ComponentProps } from "react";
import { counterpartiesApi } from "../../api/counterparties.api";
import { customersApi } from "../../api/customers.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { useRequestSession } from "../../hooks/useLatestRequest";
import { ErrorBanner, PermissionButton } from "../../ui";

/** 临时新建关联方时核对同名档案，沿用当前用户可见范围。 */
export function PartyDuplicateNotice({ kind, permission, onReturn }: {
  kind: "customer" | "counterparty";
  permission: ComponentProps<typeof PermissionButton>["permission"];
  onReturn?: (name: string) => void;
}) {
  const label = kind === "customer" ? "客户" : "合作方";
  const form = Form.useFormInstance();
  const mode = Form.useWatch(`${kind}_mode`, form);
  const name = (Form.useWatch([`${kind}_input`, "display_name"], form) as string | undefined)?.trim();
  const key = mode === "new" ? name : undefined;
  const session = useRequestSession(key ? `${kind}:${key}` : undefined);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    name: string; rows: { display_name: string; number: string }[]; error: NormalizedError | null;
  } | null>(null);

  useEffect(() => {
    if (!key) { setResult(null); return; }
    const token = session.start();
    setResult(null);
    const timer = setTimeout(() => {
      const request = kind === "customer"
        ? customersApi.options(key, true).then((rows) => rows.map((row) => ({ display_name: row.display_name, number: row.customer_no })))
        : counterpartiesApi.options(undefined, key, true).then((rows) => rows.map((row) => ({ display_name: row.display_name, number: row.counterparty_no })));
      void request.then((rows) => {
        if (!session.isCurrent(token)) return;
        if (!Array.isArray(rows)) throw new Error("同名档案查询结果不完整");
        setResult({ name: key, rows: rows.filter((row) => row.display_name.trim() === key), error: null });
      }).catch((cause) => {
        if (!session.isCurrent(token)) return;
        setResult({ name: key, rows: [], error: normalizeError(cause) });
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [kind, key, session, attempt]);

  if (!key || result?.name !== key) return null;
  if (result.error) return <ErrorBanner error={result.error} onRetry={() => setAttempt((value) => value + 1)} />;
  if (!result.rows.length) return null;
  return <Alert type="warning" showIcon message={`已存在同名${label}「${key}」`}
    description={<>
      <div>{result.rows.map((row) => row.number).join("、")}。如为同一{label}，请选择已有档案；确为不同{label}时可继续填写。</div>
      <PermissionButton permission={permission} type="link" onClick={() => {
        if (onReturn) { onReturn(key); return; }
        form.setFieldsValue({
          [`${kind}_mode`]: "existing", [`${kind}_id`]: undefined,
          [`${kind}_selected_name`]: undefined, [`${kind}_input`]: undefined,
        });
      }}>返回选择已有{label}</PermissionButton>
    </>} />;
}
