import { CashflowProof } from "@/finance/shared/ProofGallery";
import { RegistrationHistory, RegistrationHistoryTitle } from "@/shared/ui/modals/BusinessRegistrationForm";
import { Form, Space } from "antd";
import type { FormInstance } from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs from "dayjs";
import { useRef } from "react";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import type { Rebate } from "../../../shared/api/types/finance";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { requiredPositiveMoneyRules } from "../../../shared/lib/validators";
import { useSession } from "@/shared/state/session";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { StatusTag, DataTable, DateField, ErrorBanner, MoneyInput, MoneyText, PermissionButton, dateValueProps } from "../../../shared/ui";
import { EmployeeSelectControl } from "../../../shared/forms/ResponsibleEmployeeSelect";
import { operatorDisplayName } from "../../../shared/lib/operatorDisplay";

type RebateSubtotal = { count: number; amount: string };

type RebateDetailsProps = {
  mobile: boolean;
  summary?: { buy: RebateSubtotal; sell: RebateSubtotal; total: string };
  rebates: Rebate[];
  employees: EmployeeOption[];
  editTarget: Rebate | null;
  editForm: FormInstance;
  editError: { message: string; code?: string } | null;
  editSubmitting: boolean;
  configReady: boolean;
  formId: string;
  onSave: () => Promise<void>;
  onStartEdit: (target: Rebate) => void;
  onChange: () => void;
  onCancelEdit: () => void;
};

export function RebateDetails({ mobile, summary, rebates, employees, editTarget, editForm, editError, editSubmitting, configReady, formId, onSave, onStartEdit, onCancelEdit, onChange }: RebateDetailsProps) {
  const { can } = useSession();
  const editRegion = useRef<HTMLElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile, editTarget ? String(editTarget.id) : null, editSubmitting, editRegion);
  const { arrange: arrangeRebateColumns } = useListViewColumns("REBATE_DETAIL");
  const rebateColumns: ColumnsType<Rebate> = [
    { title: "返点编号", dataIndex: "rebate_no", width: 165, render: (value: string) =>
      value ? <CopyableValue inline label="返点编号" value={value} /> : "—" },
    { title: "类型", dataIndex: "rebate_type", width: mobile ? 150 : 94, render: (value: string) => {
      const label = value === "BUY" ? "买号返点" : value === "SELL" ? "卖号返点" : value === "UNSPECIFIED" ? "未注明类型" : value;
      return <StatusTag status={value} label={label} color={value === "BUY" ? "blue" : value === "SELL" ? "green" : "default"} />;
    } },
    { title: "金额", dataIndex: "amount", width: mobile ? 150 : 126, align: "right", render: (value: string, row) => editTarget?.id === row.id
      ? <Form.Item name="amount" rules={requiredPositiveMoneyRules("返点金额")}><MoneyInput aria-label="编辑返点金额" /></Form.Item>
      : <MoneyText yuan={mobile} value={value} /> },
    { title: "支付凭证", key: "proof_files", width: 126, render: (_, row) =>
      <CashflowProof number={row.flow_no} order label="返点凭证" /> },
    { title: "返点时间", dataIndex: "collected_on", width: mobile ? 200 : 202, render: (_value, row) => editTarget?.id === row.id
      ? <Form.Item name="collected_at" rules={[{ required: true, message: "请选择返点时间" }]} getValueProps={dateValueProps} getValueFromEvent={(value) => value?.format("YYYY-MM-DDTHH:mm:ss") ?? undefined}>
        <DateField aria-label="编辑返点时间" showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" />
      </Form.Item>
      : dayjs(row.collected_at).format("YYYY-MM-DD HH:mm") },
    { title: "操作人", key: "operator", width: mobile ? 190 : 138, render: (_value, row) => editTarget?.id === row.id
      ? <Form.Item name="operator_user_ids" rules={row.operator_user_ids?.length ? [{ required: true, message: "请选择操作人" }] : []}><EmployeeSelectControl aria-label="编辑操作人" mode="multiple" placeholder="选择操作人" employees={employees} /></Form.Item>
      : operatorDisplayName(row.operator) },
    {
      title: "操作", key: "actions", width: mobile ? 150 : 138, align: mobile ? undefined : "center", render: (_value, row) => editTarget?.id === row.id ? (
        <Space>
          <PermissionButton permission="order.event.post" size="small" type="primary" loading={editSubmitting} disabled={!configReady} onClick={() => void onSave()}>保存</PermissionButton>
          <PermissionButton permission="order.event.post" size="small" disabled={editSubmitting} onClick={onCancelEdit}>取消</PermissionButton>
        </Space>
      ) : (
        <Space><PermissionButton
          id={triggerId(String(row.id))}
          permission="order.event.post"
          size="small"
          type={mobile ? "default" : "link"}
          disabled={editSubmitting}
          onClick={() => onStartEdit(row)}
        >编辑</PermissionButton></Space>
      ),
    },
  ];
  return (
    <RegistrationHistory title="返点记录" action={mobile && summary &&
      <span className="h5-rebate-total">累计返点 <MoneyText value={summary.total} yuan strong /></span>
    }>
      <section ref={editRegion} className="inventory-rebate-details ui-stack" aria-label="返点明细">
        {!mobile && <RegistrationHistoryTitle title="返点明细">{summary && <small>共 {rebates.length} 笔</small>}</RegistrationHistoryTitle>}
        {mobile && summary && (
          <dl className="h5-rebate-stats" aria-label="返点汇总">
            <div><dt>买号返点</dt><dd>{summary.buy.count} 笔</dd><dd><MoneyText yuan strong value={summary.buy.amount} /></dd></div>
            <div><dt>卖号返点</dt><dd>{summary.sell.count} 笔</dd><dd><MoneyText yuan strong value={summary.sell.amount} /></dd></div>
          </dl>
        )}
        <ErrorBanner error={editError} />
        <Form form={editForm} name={`rebate-edit-${formId}`} component={false} disabled={editSubmitting} onValuesChange={onChange}>
          <DataTable<Rebate>
            ariaLabel="返点明细表"
            className="inventory-rebate-table ui-editable-records"
            h5Summary={["amount", "rebate_type", "collected_on", "operator", "actions"]}
            columns={arrangeRebateColumns(can("order.event.post") ? rebateColumns : rebateColumns.filter(column => column.key !== "actions"))}
            rows={rebates}
            rowKey="id"
            size="small"
            pagination={false}
            scroll={{ x: mobile ? "max-content" : 824 }}
            emptyText="暂无返点明细"
          />
        </Form>
      </section>
    </RegistrationHistory>
  );
}
