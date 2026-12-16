import { activePoolList } from "@/shared/lib/referenceOptions";
import { Form, Space, Typography } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useState } from "react";
import { installmentsApi } from "../../../shared/api/installments.api";
import { poolsApi } from "../../../shared/api/pools.api";
import type { Installment } from "../../../shared/api/types/installments";
import { normalizeError } from "../../../shared/api/client";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useReferenceList } from "../../../shared/hooks/useReferenceList";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import type { Permission } from "../../../shared/state/session";
import { ConfirmButton, ErrorBanner, InlineError, MoneyText, PermissionButton, Select } from "../../../shared/ui";
import { DetailSectionHeading } from "../../../shared/ui/DetailSectionHeading";
import { FieldConfigContext, FieldConfigStatus, useOrderFormConfig } from "../../../shared/forms/configurable-field/context";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";

type Pending = NonNullable<Installment["pending_payments"]>[number];

function PendingPaymentRow({ contractId, payment, permission, pools, loading, onSaved }: {
  contractId: number; payment: Pending; permission: Permission;
  pools: Array<{ id: number; name: string }>; loading: boolean; onSaved: () => Promise<void>;
}) {
  const [poolId, setPoolId] = useState<number | undefined>();
  const mobile = useH5Viewport();
  const [form] = Form.useForm();
  const scope = payment.scope ?? "INSTPAY";
  const fields = useOrderFormConfig(scope);
  const write = useAsyncAction();
  const session = useRequestSession(payment.id);
  const run = async (action: "link" | "cancel") => {
    if (action === "link" && poolId == null) return;
    const token = session.current();
    await write.run(async () => {
      const values = action === "link" ? await form.validateFields().catch(() => null) : null;
      if (!session.isCurrent(token) || (action === "link" && !values)) return;
      if (action === "link") {
        const extras = values?.form_extra as Record<string, unknown> | undefined;
        if (extras && Object.keys(extras).length) await installmentsApi.linkPendingPayment(contractId, payment.id, poolId!, extras);
        else await installmentsApi.linkPendingPayment(contractId, payment.id, poolId!);
      }
      else await installmentsApi.cancelPendingPayment(contractId, payment.id);
      if (!session.isCurrent(token)) return;
      await onSaved();
    });
  };
  return <div>
    <InlineError error={write.error} />
    <FieldConfigContext.Provider value={fields.config}><Form form={form} initialValues={{ form_extra: payment.form_extra ?? {} }} disabled={write.pending}>
    <FieldConfigStatus scope={scope} ready={fields.ready} error={fields.error} retry={fields.retry} />
    <Space className="installment-pending-payment__fields" wrap>
      <span className="installment-pending-payment__summary">{scope === "INSTSETTLE" ? "提前结清" : payment.period_no == null ? "按到期顺序" : payment.period_no === 0 ? "首付" : `第 ${payment.period_no} 期`} · {payment.paid_on} · ¥<MoneyText value={payment.amount} /></span>
      <Form.Item name="pool_id" noStyle={mobile} label={mobile ? undefined : "收款账户"}><Select className="installment-pending-payment__account" aria-label={`待关联收款 ${payment.id} 的账户`} placeholder="选择收款账户" onChange={(value) => setPoolId(value)}
        loading={loading} disabled={write.pending} options={pools.map((pool) => ({ value: pool.id, label: pool.name }))} /></Form.Item>
      <PermissionButton permission={permission} size="small" loading={write.pending} disabled={poolId == null || !fields.ready} onClick={() => void run("link")}>关联并入账</PermissionButton>
      <ConfirmButton title="取消待关联收款？" okText="确认取消" cancelText="返回" onConfirm={() => run("cancel")}
        permission={permission} size="small" disabled={write.pending} danger>取消待关联</ConfirmButton>
    </Space>{fields.ready && <CustomFieldSections testIdSuffix={`pending-payment-${payment.id}`} />}
    </Form></FieldConfigContext.Provider>
  </div>;
}

export function PendingInstallmentPayments({ row, permission, onSaved }: { row: Installment; permission: Permission; onSaved: () => Promise<void> }) {
  const mobile = useH5Viewport();
  const { items, loading, error, reload } = useReferenceList("pools", poolsApi.list);
  const pending = row.pending_payments ?? [];
  if (!pending.length) return null;
  return <div className={mobile ? undefined : "installment-pending-section ui-desktop-detail-section"}>
    {mobile ? <Typography.Text strong>待关联收款账户</Typography.Text> : <DetailSectionHeading title="待关联收款账户" />}
    <ErrorBanner error={error ? normalizeError(error) : null} onRetry={() => void reload().catch(() => undefined)} retrying={loading} />
    {pending.map((payment) => <PendingPaymentRow key={`${row.id}:${payment.id}`} contractId={row.id} payment={payment} permission={permission}
      pools={activePoolList(items)} loading={loading} onSaved={onSaved} />)}
  </div>;
}
