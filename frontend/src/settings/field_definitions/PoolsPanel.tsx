import { useSession } from "../../shared/state/session";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { FieldConfigScope } from "../../shared/forms/configurable-field/context";
import "./SettingsEditModal.css";
import { appMessage } from "../../shared/ui/appFeedback";
import { Card, Form, Input, Space, Switch, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useRef, useState } from "react";
import { poolsApi } from "../../shared/api/pools.api";
import type { Pool } from "../../shared/api/types/finance";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { POOL_TYPE_LABEL } from "../../shared/lib/labels";
import { configurableLabel, useOptionSet } from "../../shared/lib/optionSets";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { BusinessActionModal, BusinessRegistrationForm, Select } from "../../shared/ui";

/** 词典未加载/未打桩时的回落值，与改造前硬编码完全一致，保证零行为变化。 */
const POOL_TYPE_FALLBACK = [
  { value: "INVEST", label: "投资款" },
  { value: "PROFIT", label: "利润" },
  { value: "OTHER", label: "其他" },
];
import { ConfirmButton, DataTable, ErrorBanner, InlineError, PermissionButton, PermissionGate, StatusTag } from "../../shared/ui";

export function PoolsPanel() {
  const { can } = useSession();
  const poolTypeOptions = useOptionSet("POOL_TYPE") ?? POOL_TYPE_FALLBACK;
  const [mutationError, setMutationError] = useState<NormalizedError | null>(null);
  const [editError, setEditError] = useState<NormalizedError | null>(null);
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();
  const [editing, setEditing] = useState<Pool | null>(null);
  const load = useCallback(() => poolsApi.list({ fresh: true }), []);
  const { data: loadedRows, loading, error: loadError, reload } = useSettingsResource(load);
  useReferenceRefresh("pools", reload, true);
  const rows = loadedRows ?? [];
  const error = mutationError ?? loadError;
  const reloadPanel = useCallback(async () => {
    setMutationError(null);
    await reload();
  }, [reload]);

  const createInFlight = useRef(false);
  const [creating, setCreating] = useState(false);
  const submit = async (values: Record<string, unknown>) => {
    if (createInFlight.current) return;
    createInFlight.current = true;
    setCreating(true);
    try {
      await poolsApi.create({
        name: values.name as string,
        pool_type: (values.pool_type as string) ?? "OTHER",
        is_default: Boolean(values.is_default),
      });
      appMessage.success("资金账户已创建");
      form.resetFields();
      setMutationError(null);
      await reload();
    } catch (err) {
      setMutationError(normalizeError(err));
    } finally {
      createInFlight.current = false;
      setCreating(false);
    }
  };

  const toggleStatus = async (row: Pool) => {
    try { await poolsApi.setStatus(row.id, row.status === "ACTIVE" ? "DISABLED" : "ACTIVE"); appMessage.success(row.status === "ACTIVE" ? "资金账户已停用" : "资金账户已启用"); setMutationError(null); await reload(); }
    catch (err) { setMutationError(normalizeError(err)); }
  };

  const remove = async (row: Pool) => {
    try {
      await poolsApi.remove(row.id);
      appMessage.success("资金账户已删除");
      setMutationError(null);
      await reload();
    } catch (err) {
      setMutationError(normalizeError(err));
    }
  };

  const updateInFlight = useRef(false);
  const [updating, setUpdating] = useState(false);
  const update = async (values: Record<string, unknown>) => {
    if (!editing || updateInFlight.current) return;
    updateInFlight.current = true;
    setUpdating(true);
    setEditError(null);
    try {
      await poolsApi.update(editing.id, {
        expected: { name: editing.name, pool_type: editing.pool_type, note: editing.note ?? null, is_default: Boolean(editing.is_default) },
        name: values.name as string,
        pool_type: values.pool_type as string,
        is_default: values.is_default === undefined ? editing.is_default : Boolean(values.is_default),
        note: values.note === undefined ? editing.note : (values.note as string) || null,
      });
      appMessage.success("资金账户已更新");
      setEditing(null);
      setMutationError(null);
      await reload();
    } catch (err) {
      setEditError(normalizeError(err));
    } finally {
      updateInFlight.current = false;
      setUpdating(false);
    }
  };

  const closeEditing = () => {
    if (updateInFlight.current) return;
    const stale = editError?.code === "VERSION_CONFLICT";
    setEditing(null);
    setEditError(null);
    editForm.resetFields();
    if (stale) void reload();
  };

  const columns: ColumnsType<Pool> = [
    { title: "代码", dataIndex: "code" },
    { title: "名称", dataIndex: "name" },
    { title: "类型", dataIndex: "pool_type", render: (v: string) => configurableLabel("POOL_TYPE", v, POOL_TYPE_LABEL) },
    { title: "默认", dataIndex: "is_default", width: 70, render: (v: boolean | undefined) => (v ? <StatusTag status="ACTIVE" label="默认" /> : null) },
    { title: "状态", dataIndex: "status", render: (v: string) => <StatusTag status={v} optionSet="POOL_STATUS" /> },
    { title: "操作", key: "actions", render: (_v, row) => <Space size={2}><PermissionButton permission="pool.manage" size="small" disabled={loading} onClick={() => { setEditError(null); setEditing(row); editForm.setFieldsValue(row); }}>{"编辑"}</PermissionButton><ConfirmButton
              permission="pool.manage"
              size="small"
              title={row.status === "ACTIVE" ? "停用该资金账户" : "启用该资金账户"}
              description={row.status === "ACTIVE"
                ? "停用后不可登记新的收支、划转或押金；已有押金仍可退回、登记损失或取消。请先确认账户余额与在途业务。"
                : "启用后该池可重新入账。"}
              danger={row.status === "ACTIVE"}
              onConfirm={() => toggleStatus(row)}
            >
              {row.status === "ACTIVE" ? "停用" : "启用"}
            </ConfirmButton><ConfirmButton
              permission="pool.manage"
              size="small"
              danger
              title="删除该资金账户"
              description="仅可删除没有流水及其他业务记录的资金账户；已有业务记录的账户只能停用。删除后不可恢复，请确认。"
              okText="删除"
              onConfirm={() => remove(row)}
            >
              删除
            </ConfirmButton></Space> },
  ];
  return (
    <Card className="glass" title="资金账户主数据">
      <ErrorBanner error={error} onRetry={() => void reloadPanel()} retrying={loading} />
      <DataTable<Pool>
        className="master-data-records"
        mobileSummary={["name", "status"]}
        columns={columns.filter((column) => column.key !== "actions" || can("pool.manage"))}
        rows={rows}
        loading={loading}
        page={1}
        pageSize={Math.max(rows.length, 10)}
        total={rows.length}
        emptyText={error ? "资金账户数据不可用，请点击重新加载" : "暂无资金账户"}
        onPageChange={() => undefined}
     />
      <PermissionGate
        permission="pool.manage"
        fallback={<Typography.Paragraph type="secondary">当前角色无主数据维护权限。</Typography.Paragraph>}
      >
        <FieldConfigScope scope="SYSPOOL" active={true}><BusinessRegistrationForm className="settings-editor" form={form} layout="inline" onFinish={submit} disabled={creating}>
          <CfgItem name="name" rules={[{ required: true }]}>
            <Input placeholder="显示名" />
          </CfgItem>
          <CfgItem name="is_default" valuePropName="checked">
            <Switch checkedChildren="默认" unCheckedChildren="否" />
          </CfgItem>
          <Form.Item>
            <PermissionButton permission="pool.manage" type="primary" htmlType="submit" loading={creating} disabled={Boolean(error) || creating}>
              新增资金账户
            </PermissionButton>
          </Form.Item>
        </BusinessRegistrationForm></FieldConfigScope>
      </PermissionGate>
      <BusinessActionModal title={editing ? `编辑资金账户 · ${editing.code}` : "编辑资金账户"} wrapClassName="settings-config-edit" fieldCount={5} open={Boolean(editing)} onCancel={closeEditing} onOk={() => void editForm.submit()} confirmLoading={updating} okButtonProps={{ disabled: updating }} okText="保存">
        <InlineError error={editError} />
        {editError?.code === "VERSION_CONFLICT" && <PermissionButton permission="pool.manage" size="small" onClick={closeEditing}>放弃修改并重新加载</PermissionButton>}
        <FieldConfigScope scope="SYSPOOL" active={true}><BusinessRegistrationForm
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: "108px" }}
          wrapperCol={{ flex: "auto" }} form={editForm} onFinish={update} disabled={updating}>
          <Form.Item label="代码"><Input value={editing?.code} disabled /></Form.Item>
          <CfgItem name="name" label="名称" rules={[{ required: true }]}><Input /></CfgItem>
          <CfgItem name="pool_type" label="用途类型" rules={[{ required: true }]}><Select options={poolTypeOptions} /></CfgItem>
          <CfgItem name="is_default" label="默认账户" valuePropName="checked" extra="未指定资金账户的流水进默认账户"><Switch checkedChildren="是" unCheckedChildren="否" /></CfgItem>
          <CfgItem name="note" label="备注"><Input.TextArea rows={3} /></CfgItem>
        </BusinessRegistrationForm></FieldConfigScope>
      </BusinessActionModal>
    </Card>
  );
}
