import { actionGroupWidth } from "@/shared/lib/actionColumnWidth";
import { useListViewColumns } from "@/shared/lib/listColumns";
import { ArrowDownOutlined, ArrowUpOutlined, InboxOutlined, LinkOutlined, ProductOutlined, InfoCircleOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "./OrderTypesPanel.css";
import { useSession } from "../../../../shared/state/session";
import { CfgItem } from "../../../../shared/forms/configurable-field/items";
import { FieldConfigScope } from "../../../../shared/forms/configurable-field/context";
import "../../shared/SettingsEditModal.css";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { Card, Form, Input, Space, Switch, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useState } from "react";
import { orderTypesApi } from "../../../../shared/api/orders-api/order-types";
import type { OrderType } from "../../../../shared/api/types/orders";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { useAsyncAction } from "../../../../shared/hooks/useAsyncAction";
import { BusinessRegistrationModal, BusinessRegistrationSection, ConfirmButton, DataTable, ErrorBanner, PermissionButton, PermissionGate, StatusTag } from "../../../../shared/ui";

export function OrderTypesPanel() {
  const { can } = useSession();
  const mobile = useH5Viewport();
  const [mutationError, setMutationError] = useState<NormalizedError | null>(null);
  const editAction = useAsyncAction();
  const reorderAction = useAsyncAction();
  const [editTarget, setEditTarget] = useState<OrderType | null>(null);
  const [editForm] = Form.useForm();
  const load = useCallback(() => orderTypesApi.list(), []);
  const { data: loadedRows, loading, error: loadError, reload } = useSettingsResource(load);
  const rows = loadedRows ?? [];
  const error = mutationError ?? loadError;
  const reloadPanel = useCallback(async () => {
    setMutationError(null);
    reorderAction.clearError();
    await reload();
  }, [reload, reorderAction.clearError]);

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
      });
      appMessage.success("业务类型已更新");
      setEditTarget(null);
      editForm.resetFields();
      setMutationError(null);
      await reload();
    });
  };

  const move = (row: OrderType, offset: -1 | 1) => {
    const ids = rows.map((item) => item.id);
    const index = ids.indexOf(row.id);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= ids.length) return;
    const reordered = [...ids];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    void reorderAction.run(async () => {
      await orderTypesApi.reorder(reordered, ids);
      setMutationError(null);
      await reload();
    });
  };

  const moveButtons = (row: OrderType) => ([-1, 1] as const).map(offset => {
    const label = offset === -1 ? "上移" : "下移";
    const Icon = offset === -1 ? ArrowUpOutlined : ArrowDownOutlined;
    const edge = rows[offset === -1 ? 0 : rows.length - 1];
    return <PermissionButton key={offset} permission="order-type.manage" size="small" aria-label={label + row.name}
      disabled={loading || editAction.pending || reorderAction.pending || edge?.id === row.id} onClick={() => move(row, offset)}>
      {mobile ? label : <Icon aria-hidden />}
    </PermissionButton>;
  });
  const { arrange } = useListViewColumns("ORDER_TYPES", !mobile);
  const columns: ColumnsType<OrderType> = [
    { title: "排序", key: "sort_order", width: 70,
      render: (_value, _row, index) => mobile ? index + 1 : String(index + 1).padStart(2, "0") },
    { title: "名称", dataIndex: "name", width: mobile ? 160 : undefined,
      render: (name: string, row) => {
        if (mobile) return name;
        const Icon = row.code === "HS" ? InboxOutlined : row.code === "DG" ? LinkOutlined : ProductOutlined;
        return <span className="order-type-name" data-code={row.code}><Icon aria-hidden />{name}</span>;
      },
    },
    {
      title: "零本金",
      dataIndex: "is_zero_principal",
      width: 100,
      render: (value: boolean) => !mobile ? <span className={value ? "zero-principal" : undefined}>{value ? "是" : "否"}</span> : (
        <StatusTag status={value ? "ACTIVE" : "DISABLED"} label={value ? "是" : "否"} />
      ),
    },
    {
      title: "状态",
      dataIndex: "is_active",
      width: 90,
      render: (value: boolean) => (
        <StatusTag status={value ? "ACTIVE" : "DISABLED"} label={value ? "启用" : "停用"} />
      ),
    },
    ...(!mobile && can("order-type.manage") ? [{ title: "调整顺序", key: "move", width: actionGroupWidth([36, 36], { gap: 4 }),
      render: (_: unknown, row: OrderType) => <Space className="order-type-move" size={4}>{moveButtons(row)}</Space> }] : []),
    { title: "操作", key: "actions", width: mobile ? undefined : actionGroupWidth([44, 44]), render: (_v, row) => <PermissionGate permission="order-type.manage"><Space size={2}>
        {mobile && moveButtons(row)}
        <PermissionButton permission="order-type.manage" size="small" disabled={reorderAction.pending} onClick={() => { editAction.clearError(); setEditTarget(row); editForm.setFieldsValue(row); }}>编辑</PermissionButton>
        <ConfirmButton
              permission="order-type.manage"
              size="small"
              title={row.is_active ? `停用业务类型「${row.name}」` : `启用业务类型「${row.name}」`}
              description={row.is_active
                ? "停用后无法新建该类型订单；已有订单与历史数据不受影响。"
                : "启用后可重新新建该类型订单。"}
              className={!mobile && row.is_active ? "order-type-disable" : undefined}
              danger={row.is_active}
              onConfirm={() => toggleActive(row)}
            >
              {row.is_active ? "停用" : "启用"}
            </ConfirmButton>
      </Space></PermissionGate> },
  ];

  if (mobile) [columns[0], columns[1]] = [columns[1], columns[0]];

  return (
    <section className="order-types-panel">
      <Card className="glass" title={<><h3 className="ui-card-heading">已配置业务类型</h3>
        {!mobile && loadedRows && <span className="order-type-count">共 {rows.length} 项</span>}</>}
        extra={!mobile && <span className="order-type-path">业务分类 / 业务类型</span>}>
      <ErrorBanner error={reorderAction.error ?? error} onRetry={() => void reloadPanel()} retrying={loading} />
      <DataTable<OrderType> loadFailed={Boolean(loadError)}
        className="master-data-records"
        h5Summary={["name", "is_active"]}
        columns={arrange(columns.filter((column) => column.key !== "actions" || can("order-type.manage")))}
        rows={rows}
        loading={loading}
        page={1}
        pageSize={Math.max(rows.length, 10)}
        total={rows.length}
        emptyText={error ? "业务类型数据不可用，请点击重新加载" : "暂无业务类型"}
        onPageChange={() => undefined}
        pagination={false}
     />
      {!mobile && can("order-type.manage") && <div className="order-type-note">
        <InfoCircleOutlined aria-hidden />建单时按此顺序显示业务类型。停用的类型不可用于新订单，已有订单不受影响。
      </div>}
      {!can("order-type.manage") && <Typography.Paragraph type="secondary">当前角色无主数据维护权限，仅可查看。</Typography.Paragraph>}
      </Card>
      <BusinessRegistrationModal title={editTarget ? `编辑业务类型 · ${editTarget.name}` : "编辑业务类型"} wrapClassName="settings-config-edit" fieldCount={5} open={Boolean(editTarget)} onCancel={() => { if (!editAction.isPending()) { setEditTarget(null); editForm.resetFields(); } }} onOk={() => void editForm.submit()} confirmLoading={editAction.pending} okButtonProps={{ disabled: editAction.pending }} okText="保存"
        desktopPresentation={{ icon: <ProductOutlined aria-hidden /> }}
        formProps={{
          form: editForm,
          onFinish: update,
          disabled: editAction.pending,
        }}
        renderContent={(registrationForm) => (
          <>
            <ErrorBanner error={editAction.error} />
            <FieldConfigScope scope="SYSORDER" active={true}>{registrationForm}</FieldConfigScope>
          </>
        )}
      >
        <BusinessRegistrationSection title="业务类型信息">
        <CfgItem name="name" label="名称" rules={[{ required: true }]}><Input /></CfgItem>
        <CfgItem name="is_zero_principal" label="零本金" valuePropName="checked"><Switch checkedChildren="是" unCheckedChildren="否" /></CfgItem>
        <CfgItem name="description" label="说明"><Input.TextArea rows={3} /></CfgItem>
        </BusinessRegistrationSection>
      </BusinessRegistrationModal>
    </section>
  );
}
