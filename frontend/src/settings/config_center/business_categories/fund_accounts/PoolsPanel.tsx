import { actionGroupWidth } from "@/shared/lib/actionColumnWidth";
import { useListViewColumns } from "@/shared/lib/listColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useSession } from "../../../../shared/state/session";
import { CfgItem } from "../../../../shared/forms/configurable-field/items";
import { FieldConfigScope } from "../../../../shared/forms/configurable-field/context";
import "../../shared/SettingsEditModal.css";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { BankOutlined } from "@ant-design/icons";
import { Card, Checkbox, Form, Input, Space, Switch, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useRef, useState } from "react";
import { poolsApi } from "../../../../shared/api/pools.api";
import type { Pool } from "../../../../shared/api/types/finance";
import type { OptionItem } from "../../../../shared/api/types/common";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { POOL_STATUS_LABEL, POOL_TYPE_LABEL } from "../../../../shared/lib/labels";
import { configurableLabel, useOptionSet, useOptionSetWithHistory } from "../../../../shared/lib/optionSets";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { useReferenceRefresh } from "../../../../shared/hooks/useReferenceRefresh";
import { BusinessRegistrationModal, BusinessRegistrationForm, BusinessRegistrationSection, Select } from "../../../../shared/ui";

/** 词典未加载/未打桩时的回落值，与改造前硬编码完全一致，保证零行为变化。 */
const POOL_TYPE_FALLBACK: OptionItem[] = [
  { value: "INVEST", label: "投资款" },
  { value: "PROFIT", label: "利润" },
  { value: "OTHER", label: "其他" },
];
import { ConfirmButton, DataTable, ErrorBanner, InlineError, PermissionButton, PermissionGate, StatusTag } from "../../../../shared/ui";

export function PoolsPanel() {
  const { can } = useSession();
  const poolTypeOptions = useOptionSet("POOL_TYPE") ?? POOL_TYPE_FALLBACK;
  const poolTypeOptionsWithHistory = useOptionSetWithHistory("POOL_TYPE") ?? POOL_TYPE_FALLBACK;
  const [mutationError, setMutationError] = useState<NormalizedError | null>(null);
  const [createError, setCreateError] = useState<NormalizedError | null>(null);
  const [editError, setEditError] = useState<NormalizedError | null>(null);
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();
  const [creatingOpen, setCreatingOpen] = useState(false);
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
  const writeInFlight = useRef(false);
  const [writePending, setWritePending] = useState(false);
  const withPoolWrite = async (action: () => Promise<void>) => {
    if (writeInFlight.current) return;
    writeInFlight.current = true;
    setWritePending(true);
    try { await action(); }
    finally { writeInFlight.current = false; setWritePending(false); }
  };

  const [creating, setCreating] = useState(false);
  const submit = async (values: Record<string, unknown>) => withPoolWrite(async () => {
    setCreating(true);
    setCreateError(null);
    try {
      await poolsApi.create({
        name: values.name as string,
        pool_type: (values.pool_type as string) ?? "OTHER",
        is_default: Boolean(values.is_default),
      });
      appMessage.success("资金账户已创建");
      setCreatingOpen(false);
      form.resetFields();
      setMutationError(null);
      await reload();
    } catch (err) {
      setCreateError(normalizeError(err));
    } finally {
      setCreating(false);
    }
  });

  const toggleStatus = async (row: Pool) => withPoolWrite(async () => {
    try { await poolsApi.setStatus(row.id, row.status === "ACTIVE" ? "DISABLED" : "ACTIVE"); appMessage.success(row.status === "ACTIVE" ? "资金账户已停用" : "资金账户已启用"); setMutationError(null); await reload(); }
    catch (err) { setMutationError(normalizeError(err)); }
  });

  const remove = async (row: Pool) => withPoolWrite(async () => {
    try {
      await poolsApi.remove(row.id);
      appMessage.success("资金账户已删除");
      setMutationError(null);
      await reload();
    } catch (err) {
      setMutationError(normalizeError(err));
    }
  });

  const [updating, setUpdating] = useState(false);
  const update = async (values: Record<string, unknown>) => withPoolWrite(async () => {
    if (!editing) return;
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
      setUpdating(false);
    }
  });

  const closeEditing = () => {
    if (writeInFlight.current) return;
    const stale = editError?.code === "VERSION_CONFLICT";
    setEditing(null);
    setEditError(null);
    editForm.resetFields();
    if (stale) void reload();
  };

  const setPoolDefault = async (pool: Pool, checked: boolean) => withPoolWrite(async () => {
    try {
      await poolsApi.update(pool.id, { is_default: checked, expected: { name: pool.name, pool_type: pool.pool_type, note: pool.note ?? null, is_default: Boolean(pool.is_default) } });
      setMutationError(null);
      await reload();
    } catch (err) {
      setMutationError(normalizeError(err));
    }
  });

  const movePool = async (pool: Pool, offset: -1 | 1) => withPoolWrite(async () => {
    if (loading || error) return;
    const ids = rows.map((item) => item.id);
    const index = ids.indexOf(pool.id);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= ids.length) return;
    const reordered = [...ids];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    try {
      await poolsApi.reorder(reordered, ids);
      setMutationError(null);
      await reload();
    } catch (err) {
      setMutationError(normalizeError(err));
    }
  });

  const mobile = useH5Viewport();
  const { arrange } = useListViewColumns("CONFIG_POOLS", !mobile);
  const createRegion = useRef<HTMLDivElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile, creatingOpen ? "create" : null,
    loading || writePending || creating, createRegion);
  const columns: ColumnsType<Pool> = [
    { title: "名称", dataIndex: "name", width: mobile ? 160 : undefined },
    { title: "排序", key: "sort_order", width: 70, render: (_value, _row, index) => index + 1 },
    { title: "类型", dataIndex: "pool_type", width: 120, render: (v: string) => configurableLabel("POOL_TYPE", v, POOL_TYPE_LABEL) },
    { title: "默认", dataIndex: "is_default", width: 70, render: (value: boolean | undefined, row) => (
      <Checkbox checked={Boolean(value)} aria-label={`${row.name}设为默认`} disabled={!can("pool.manage") || loading || writePending || row.status !== "ACTIVE"}
        onChange={(event) => void setPoolDefault(row, event.target.checked)} />
    ) },
    { title: "状态", dataIndex: "status", width: 90, render: (v: string) => <StatusTag status={v} label={POOL_STATUS_LABEL[v]} optionSet="POOL_STATUS" /> },
    { title: "操作", key: "actions", width: mobile ? undefined : actionGroupWidth([44, 44, 44, 44, 44]), render: (_v, row) => <Space size={2}><PermissionButton permission="pool.manage" size="small" aria-label={`上移${row.name}`} disabled={loading || writePending || rows[0]?.id === row.id} onClick={() => void movePool(row, -1)}>上移</PermissionButton><PermissionButton permission="pool.manage" size="small" aria-label={`下移${row.name}`} disabled={loading || writePending || rows[rows.length - 1]?.id === row.id} onClick={() => void movePool(row, 1)}>下移</PermissionButton><PermissionButton permission="pool.manage" size="small" disabled={loading || writePending} onClick={() => { setEditError(null); setEditing(row); editForm.setFieldsValue(row); }}>{"编辑"}</PermissionButton><ConfirmButton
              permission="pool.manage"
              size="small"
              disabled={loading || writePending}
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
              disabled={loading || writePending}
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
    <Card className="glass" title={<h3 className="ui-card-heading">已配置资金账户</h3>} extra={!creatingOpen && <PermissionGate permission="pool.manage">
      <PermissionButton permission="pool.manage" type="primary" htmlType="button" disabled={loading || Boolean(error) || writePending}
        id={triggerId("create")} aria-label="新增资金账户" onClick={() => {
          form.resetFields();
          setCreateError(null);
          const defaultType = poolTypeOptions.find((item) => item.is_default && !item.disabled)
            ?? poolTypeOptions.find((item) => item.value === "OTHER" && !item.disabled);
          form.setFieldsValue({ pool_type: defaultType?.value });
          setCreatingOpen(true);
        }}>新增</PermissionButton>
    </PermissionGate>}>
      <ErrorBanner error={error} onRetry={() => void reloadPanel()} retrying={loading} />
      <DataTable<Pool> loadFailed={Boolean(loadError)}
        className="master-data-records pool-settings-records"
        h5Summary={["name", "status"]}
        columns={arrange(columns.filter((column) => column.key !== "actions" || can("pool.manage")))}
        rows={rows}
        loading={loading}
        page={1}
        pageSize={Math.max(rows.length, 10)}
        total={rows.length}
        emptyText={error ? "资金账户数据不可用，请点击重新加载" : "暂无资金账户"}
        onPageChange={() => undefined}
        pagination={false}
     />
      <PermissionGate
        permission="pool.manage"
        fallback={<Typography.Paragraph type="secondary">当前角色无主数据维护权限。</Typography.Paragraph>}
      >
        {creatingOpen && <div ref={createRegion}><FieldConfigScope scope="SYSPOOL" active={true}><BusinessRegistrationForm className="settings-editor pool-create-form" form={form} layout="inline" onFinish={submit} disabled={writePending}>
          {createError && <Form.Item><InlineError error={createError} /></Form.Item>}
          <CfgItem name="name" label="名称" rules={[{ required: true }]}>
            <Input placeholder="显示名" />
          </CfgItem>
          <CfgItem name="pool_type" label="类型" rules={[{ required: true, message: "请选择类型" }]}>
            <Select options={poolTypeOptions} placeholder="请选择类型" />
          </CfgItem>
          <CfgItem name="is_default" label="默认" fixedLabel="默认" valuePropName="checked">
            <Switch checkedChildren="是" unCheckedChildren="否" />
          </CfgItem>
          <Form.Item>
            <PermissionButton permission="pool.manage" type="primary" htmlType="submit" loading={creating} disabled={Boolean(error) || creating}>
              保存
            </PermissionButton>
          </Form.Item>
        <Form.Item><PermissionButton permission="pool.manage" htmlType="button" disabled={creating} onClick={() => { form.resetFields(); setCreateError(null); setCreatingOpen(false); }}>取消</PermissionButton></Form.Item>
        </BusinessRegistrationForm></FieldConfigScope></div>}
      </PermissionGate>
      <BusinessRegistrationModal title={editing ? `编辑资金账户 · ${editing.name}` : "编辑资金账户"} wrapClassName="settings-config-edit" fieldCount={5} open={Boolean(editing)} onCancel={closeEditing} onOk={() => void editForm.submit()} confirmLoading={updating} okButtonProps={{ disabled: writePending }} okText="保存"
        desktopPresentation={{ icon: <BankOutlined aria-hidden /> }}
        formProps={{
          form: editForm,
          onFinish: update,
          disabled: writePending,
        }}
        renderContent={(registrationForm) => (
          <>
            <InlineError error={editError} />
            {editError?.code === "VERSION_CONFLICT" && <PermissionButton permission="pool.manage" size="small" onClick={closeEditing}>放弃修改并重新加载</PermissionButton>}
            <FieldConfigScope scope="SYSPOOL" active={true}>{registrationForm}</FieldConfigScope>
          </>
        )}
      >
        <BusinessRegistrationSection title="账户信息">
        <CfgItem name="name" label="名称" rules={[{ required: true }]}><Input /></CfgItem>
        <CfgItem name="pool_type" label="用途类型" rules={[{ required: true }]}><Select options={poolTypeOptionsWithHistory} /></CfgItem>
        <CfgItem name="is_default" label="默认" fixedLabel="默认" valuePropName="checked" extra={editing?.status === "ACTIVE" ? "未指定资金账户的流水进默认账户" : "请先启用账户再设置默认"}>
          <Checkbox disabled={writePending || editing?.status !== "ACTIVE"} />
        </CfgItem>
        <CfgItem name="note" label="备注"><Input.TextArea rows={3} /></CfgItem>
        </BusinessRegistrationSection>
      </BusinessRegistrationModal>
    </Card>
  );
}
