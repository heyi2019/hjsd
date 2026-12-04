import { useSession } from "../../shared/state/session";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { FieldConfigScope } from "../../shared/forms/configurable-field/context";
import "./SettingsEditModal.css";
import { appMessage } from "../../shared/ui/appFeedback";
import { Form, Input, Space, Switch, Typography, InputNumber } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useState } from "react";
import { orderTypesApi } from "../../shared/api/orders-api/order-types";
import type { OrderType } from "../../shared/api/types/orders";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { BusinessActionModal, BusinessRegistrationForm, ConfirmButton, DataTable, ErrorBanner, PermissionButton, PermissionGate, StatusTag } from "../../shared/ui";

export function OrderTypesPanel() {
  const { can } = useSession();
  const [mutationError, setMutationError] = useState<NormalizedError | null>(null);
  const editAction = useAsyncAction();
  const [editTarget, setEditTarget] = useState<OrderType | null>(null);
  const [editForm] = Form.useForm();
  const load = useCallback(() => orderTypesApi.list(), []);
  const { data: loadedRows, loading, error: loadError, reload } = useSettingsResource(load);
  const rows = loadedRows ?? [];
  const error = mutationError ?? loadError;
  const reloadPanel = useCallback(async () => {
    setMutationError(null);
    await reload();
  }, [reload]);

  const toggleActive = async (row: OrderType) => {
    try { await orderTypesApi.setActive(row.id, !row.is_active); setMutationError(null); await reload(); }
    catch (err) { setMutationError(normalizeError(err)); }
  };

  const update = async (values: Record<string, unknown>) => {
    if (!editTarget) return;
    await editAction.run(async () => {
      await orderTypesApi.update(editTarget.id, {
        name: values.name as string,
        is_zero_principal: values.is_zero_principal === undefined ? editTarget.is_zero_principal : Boolean(values.is_zero_principal),
        description: values.description === undefined ? editTarget.description : (values.description as string) || null,
        sort_order: (values.sort_order as number | undefined) ?? editTarget.sort_order,
      });
      appMessage.success("业务类型已更新");
      setEditTarget(null);
      editForm.resetFields();
      setMutationError(null);
      await reload();
    });
  };

  const columns: ColumnsType<OrderType> = [
    { title: "代码", dataIndex: "code" },
    { title: "名称", dataIndex: "name" },
    {
      title: "零本金",
      dataIndex: "is_zero_principal",
      render: (value: boolean) => (
        <StatusTag status={value ? "ACTIVE" : "DISABLED"} label={value ? "是" : "否"} />
      ),
    },
    {
      title: "启用",
      dataIndex: "is_active",
      render: (value: boolean) => (
        <StatusTag status={value ? "ACTIVE" : "DISABLED"} label={value ? "是" : "否"} />
      ),
    },
    { title: "操作", key: "actions", render: (_v, row) => <PermissionGate permission="order-type.manage"><Space size={2}><PermissionButton permission="order-type.manage" size="small" onClick={() => { editAction.clearError(); setEditTarget(row); editForm.setFieldsValue(row); }}>编辑</PermissionButton><ConfirmButton
              permission="order-type.manage"
              size="small"
              title={row.is_active ? `停用业务类型「${row.name}」` : `启用业务类型「${row.name}」`}
              description={row.is_active
                ? "停用后无法新建该类型订单；已有订单与历史数据不受影响。"
                : "启用后可重新新建该类型订单。"}
              danger={row.is_active}
              onConfirm={() => toggleActive(row)}
            >
              {row.is_active ? "停用" : "启用"}
            </ConfirmButton></Space></PermissionGate> },
  ];

  return (
    <section className="order-types-panel">
      <ErrorBanner error={error} onRetry={() => void reloadPanel()} retrying={loading} />
      <DataTable<OrderType>
        className="master-data-records"
        mobileSummary={["name", "code"]}
        columns={columns.filter((column) => column.key !== "actions" || can("order-type.manage"))}
        rows={rows}
        loading={loading}
        page={1}
        pageSize={Math.max(rows.length, 10)}
        total={rows.length}
        emptyText={error ? "业务类型数据不可用，请点击重新加载" : "暂无业务类型"}
        onPageChange={() => undefined}
     />
      <PermissionGate
        permission="order-type.manage"
        fallback={<Typography.Paragraph type="secondary">当前角色无主数据维护权限，仅可查看。</Typography.Paragraph>}
      >
        <Typography.Paragraph type="secondary">
          业务类型固定为回收、提号和代挂；代码不可修改。「零本金」表示该业务不垫付本金（如 DG 代挂），登记本金支出会被拒绝。
        </Typography.Paragraph>
      </PermissionGate>
      <BusinessActionModal title={editTarget ? `编辑业务类型 · ${editTarget.code}` : "编辑业务类型"} wrapClassName="settings-config-edit" fieldCount={5} open={Boolean(editTarget)} onCancel={() => { if (!editAction.isPending()) { setEditTarget(null); editForm.resetFields(); } }} onOk={() => void editForm.submit()} confirmLoading={editAction.pending} okButtonProps={{ disabled: editAction.pending }} okText="保存">
        <ErrorBanner error={editAction.error} />
        <FieldConfigScope scope="SYSORDER" active={true}><BusinessRegistrationForm
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: "108px" }}
          wrapperCol={{ flex: "auto" }} form={editForm} onFinish={update} disabled={editAction.pending}>
          <Form.Item label="代码"><Input value={editTarget?.code} disabled /></Form.Item>
          <CfgItem name="name" label="名称" rules={[{ required: true }]}><Input /></CfgItem>
          <CfgItem name="is_zero_principal" label="零本金" valuePropName="checked"><Switch checkedChildren="是" unCheckedChildren="否" /></CfgItem>
          <CfgItem name="sort_order" label="排序"><InputNumber min={0} precision={0} className="ui-control-full" /></CfgItem>
          <CfgItem name="description" label="说明"><Input.TextArea rows={3} /></CfgItem>
        </BusinessRegistrationForm></FieldConfigScope>
      </BusinessActionModal>
    </section>
  );
}
