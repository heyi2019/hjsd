import { activePoolList } from "@/shared/lib/referenceOptions";
import { Form, Space, Typography } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { installmentsApi } from "../../../shared/api/installments.api";
import { poolsApi } from "../../../shared/api/pools.api";
import type { Installment } from "../../../shared/api/types/installments";
import { normalizeError } from "../../../shared/api/client";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useReferenceList } from "../../../shared/hooks/useReferenceList";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { compareMoney } from "../../../shared/lib/money";
import type { Permission } from "../../../shared/state/session";
import { ConfirmButton, ErrorBanner, InlineError, MoneyInput, MoneyText, PermissionButton, Select } from "../../../shared/ui";
import { DetailSectionHeading } from "../../../shared/ui/DetailSectionHeading";
import { FieldConfigContext, FieldConfigStatus, useOrderFormConfig } from "../../../shared/forms/configurable-field/context";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { CfgItem } from "../../../shared/forms/configurable-field/items";

type Pending = NonNullable<Installment["pending_cancellations"]>[number];

function PendingCancellationRow({ row, pending, permission, pools, loading, onSaved }: {
  row: Installment; pending: Pending; permission: Permission; pools: Array<{ id: number; name: string }>;
  loading: boolean; onSaved: () => Promise<void>;
}) {
  const [form] = Form.useForm();
  const amount = Form.useWatch<string>("refund_amount", form);
  const fields = useOrderFormConfig(pending.scope);
  const write = useAsyncAction();
  const session = useRequestSession(pending.id);
  const positive = amount != null && /^\d+(?:\.\d{1,2})?$/.test(amount) && compareMoney(amount, "0") === 1;
  const run = async (action: "complete" | "discard") => {
    const token = session.current();
    await write.run(async () => {
      const values = action === "complete" ? await form.validateFields().catch(() => null) : null;
      if (!session.isCurrent(token) || (action === "complete" && !values)) return;
      if (action === "complete") await installmentsApi.completePendingCancellation(row.id, pending.id, {
        refund_amount: values.refund_amount as string,
        refund_pool_id: values.refund_pool_id as number | undefined,
        form_extra: values.form_extra as Record<string, unknown> | undefined,
      });
      else await installmentsApi.discardPendingCancellation(row.id, pending.id);
      if (session.isCurrent(token)) await onSaved();
    });
  };
  return <div>
    <InlineError error={write.error} />
    <FieldConfigContext.Provider value={fields.config}><Form form={form} disabled={write.pending}
      initialValues={{ refund_amount: pending.refund_amount ?? undefined, refund_pool_id: pending.refund_pool_id ?? undefined, form_extra: pending.form_extra ?? {} }}>
      <FieldConfigStatus scope={pending.scope} ready={fields.ready} error={fields.error} retry={fields.retry} />
      <Typography.Text>取消日期：{pending.cancelled_on}，已收款 ¥<MoneyText value={row.paid_amount} /></Typography.Text>
      <Space className="installment-pending-cancellation__fields" wrap>
        <Form.Item name="refund_amount" label="实际退款金额" rules={[
          { required: true, message: "请填写实际退款金额" },
          { pattern: /^\d+(?:\.\d{1,2})?$/, message: "请输入非负金额，最多两位小数" },
          { validator: async (_, value) => { if (value && /^\d+(?:\.\d{1,2})?$/.test(value) && compareMoney(value, row.paid_amount) === 1) throw new Error("退款金额不能超过已收款金额"); } },
        ]}><MoneyInput aria-label={`待补退款 ${pending.id} 的金额`} /></Form.Item>
        <CfgItem name="refund_pool_id" label="退款账户" alwaysActive alwaysRequired={positive} rules={[{ required: positive, message: "请选择退款账户" }]}>
          <Select aria-label={`待补退款 ${pending.id} 的账户`} allowClear loading={loading} disabled={loading || write.pending}
            options={pools.map((pool) => ({ value: pool.id, label: pool.name }))} />
        </CfgItem>
        <PermissionButton permission={permission} size="small" loading={write.pending} disabled={!fields.ready} onClick={() => void run("complete")}>补齐并完成取消</PermissionButton>
        <ConfirmButton title="取消这条待补退款资料？" okText="确认撤销" onConfirm={() => run("discard")}
          permission={permission} size="small" disabled={write.pending} danger>撤销待补资料</ConfirmButton>
      </Space>
      {fields.ready && <CustomFieldSections testIdSuffix={`pending-cancellation-${pending.id}`} />}
    </Form></FieldConfigContext.Provider>
  </div>;
}

export function PendingInstallmentCancellations({ row, permission, onSaved }: { row: Installment; permission: Permission; onSaved: () => Promise<void> }) {
  const mobile = useH5Viewport();
  const { items, loading, error, reload } = useReferenceList("pools", poolsApi.list);
  const pending = row.pending_cancellations ?? [];
  if (!pending.length) return null;
  return <div className={mobile ? undefined : "installment-pending-section ui-desktop-detail-section"}>
    {mobile ? <Typography.Text strong>待补退款资料</Typography.Text> : <DetailSectionHeading title="待补退款资料" />}
    <ErrorBanner error={error ? normalizeError(error) : null} onRetry={() => void reload().catch(() => undefined)} retrying={loading} />
    {pending.map((item) => <PendingCancellationRow key={`${row.id}:${item.id}`} row={row} pending={item} permission={permission}
      pools={activePoolList(items)} loading={loading} onSaved={onSaved} />)}
  </div>;
}
