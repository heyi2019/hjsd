import { Form, Space, Typography } from "antd";
import type { FormInstance } from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs from "dayjs";
import { useMemo } from "react";
import type { Rebate } from "../../../shared/api/types/finance";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { moneyRules } from "../../../shared/lib/validators";
import { useListViewColumns } from "../../../shared/lib/listColumns";
import { ConfirmButton, DataTable, DateField, ErrorBanner, MoneyInput, MoneyText, PermissionButton, dateValueProps } from "../../../shared/ui";
import { EmployeeSelectControl } from "../../../shared/forms/ResponsibleEmployeeSelect";
import { indexEmployeeNames } from "../employee-names";

type RebateDetailsProps = {
  rebates: Rebate[];
  employees: EmployeeOption[];
  editTarget: Rebate | null;
  editForm: FormInstance;
  editError: { message: string; code?: string } | null;
  editSubmitting: boolean;
  deleting: boolean;
  configReady: boolean;
  formId: string;
  onSave: () => Promise<void>;
  onRemove: (target: Rebate) => Promise<void>;
  onStartEdit: (target: Rebate) => void;
  onCancelEdit: () => void;
};

export function RebateDetails({ rebates, employees, editTarget, editForm, editError, editSubmitting, deleting, configReady, formId, onSave, onRemove, onStartEdit, onCancelEdit }: RebateDetailsProps) {
  const employeeNames = useMemo(() => indexEmployeeNames(employees), [employees]);
  const { arrange: arrangeRebateColumns } = useListViewColumns("REBATE_DETAIL");
  const rebateColumns: ColumnsType<Rebate> = [
    { title: "类型", dataIndex: "rebate_type", width: 150, render: (value: string) => value === "BUY" ? "买号返点" : "卖号返点" },
    { title: "金额", dataIndex: "amount", width: 150, render: (value: string, row) => editTarget?.id === row.id
      ? <Form.Item name="amount" rules={[{ required: true, message: "请输入返点金额" }, ...moneyRules("返点金额")]}><MoneyInput aria-label="编辑返点金额" /></Form.Item>
      : <MoneyText value={value} /> },
    { title: "返点时间", dataIndex: "collected_on", width: 200, render: (_value, row) => editTarget?.id === row.id
      ? <Form.Item name="collected_at" rules={[{ required: true, message: "请选择返点时间" }]} getValueProps={dateValueProps} getValueFromEvent={(value) => value?.format("YYYY-MM-DDTHH:mm:ss") ?? undefined}>
        <DateField aria-label="编辑返点时间" showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" />
      </Form.Item>
      : dayjs(row.collected_at || (row.created_at ? `${row.collected_on}T${row.created_at.split("T")[1]}` : row.collected_on)).format("YYYY-MM-DD HH:mm") },
    { title: "操作人", key: "operator", width: 190, render: (_value, row) => editTarget?.id === row.id
      ? <Form.Item name="operator_user_ids" rules={row.operator_user_ids?.length ? [{ required: true, message: "请选择操作人" }] : []}><EmployeeSelectControl aria-label="编辑操作人" mode="multiple" placeholder="选择操作人" employees={employees} /></Form.Item>
      : row.operator_user_ids?.map((id) => employeeNames.get(id)).filter(Boolean).join("、") || row.operator || "-" },
    {
      title: "操作", key: "actions", width: 150, render: (_value, row) => editTarget?.id === row.id ? (
        <Space>
          <PermissionButton permission="order.event.post" size="small" type="primary" loading={editSubmitting} disabled={!configReady} onClick={() => void onSave()}>保存</PermissionButton>
          <PermissionButton permission="order.event.post" size="small" disabled={editSubmitting} onClick={onCancelEdit}>取消</PermissionButton>
        </Space>
      ) : (
        <Space><PermissionButton
          permission="order.event.post"
          size="small"
          disabled={editSubmitting || deleting}
          onClick={() => onStartEdit(row)}
        >编辑</PermissionButton>
        <ConfirmButton
          permission="order.event.post"
          size="small"
          danger
          disabled={editSubmitting || deleting}
          title="确认删除误登记的返点？"
          description="删除后将同步撤销对应收入。"
          okText="确认删除"
          onConfirm={() => onRemove(row)}
        >删除</ConfirmButton></Space>
      ),
    },
  ];
  return (
    <section className="inventory-rebate-details ui-stack" aria-label="返点明细">
      <Typography.Text strong>返点明细</Typography.Text>
      <ErrorBanner error={editError} />
      <Form form={editForm} name={`rebate-edit-${formId}`} component={false}>
        <DataTable<Rebate>
          ariaLabel="返点明细表"
          className="inventory-rebate-table"
          columns={arrangeRebateColumns(rebateColumns)}
          rows={rebates}
          rowKey="id"
          size="small"
          pagination={false}
          scroll={{ x: "max-content" }}
          emptyText="暂无返点明细"
          page={1}
          pageSize={10}
          total={rebates.length}
          onPageChange={() => undefined}
        />
      </Form>
    </section>
  );
}
