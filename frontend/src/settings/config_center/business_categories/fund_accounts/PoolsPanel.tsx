import { useConfigDraft } from "../../useConfigDraft";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { useH5EditorFocus } from "@h5/shared/hooks/useH5EditorFocus";
import { moveAdjacent } from "@/shared/lib/moveAdjacent";
import { actionGroupWidth } from "@/shared/lib/lists/actionColumnWidth";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useSession } from "../../../../shared/state/session";
import { CfgItem } from "../../../../shared/forms/configurable-field/items";
import { FieldConfigScope } from "../../../../shared/forms/configurable-field/context";
import "../../shared/SettingsEditModal.css";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { BankOutlined } from "@ant-design/icons";
import { Checkbox, Form, Input, Space, Switch, Typography } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useRef, useState } from "react";
import { poolsApi } from "../../../../shared/api/pools.api";
import type { Pool } from "../../../../shared/api/types/finance";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { POOL_STATUS_LABEL } from "../../../../shared/lib/labels";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { useReferenceRefresh } from "../../../../shared/hooks/useReferenceRefresh";
import { BusinessRegistrationModal, BusinessRegistrationForm, BusinessRegistrationSection } from "../../../../shared/ui";

import { ConfirmButton, DataTable, ErrorBanner, InlineError, PermissionButton, PermissionGate, StatusTag } from "../../../../shared/ui";

export function PoolsPanel() {
  const { can } = useSession();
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
    if (writeInFlight.current || loading || loadError) return;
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
        name: (values.name as string).trim(),
        is_default: Boolean(values.is_default),
      });
      appMessage.success("资金账户已创建");
      draft.clear();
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
        expected: { name: editing.name, note: editing.note ?? null, is_default: Boolean(editing.is_default) },
        name: (values.name as string).trim(),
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
    if (stale) void reload();
  };

  const setPoolDefault = async (pool: Pool, checked: boolean) => withPoolWrite(async () => {
    try {
      await poolsApi.update(pool.id, { is_default: checked, expected: { name: pool.name, note: pool.note ?? null, is_default: Boolean(pool.is_default) } });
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
    const reordered = moveAdjacent(ids, index, offset);
    if (!reordered) return;
    try {
      await poolsApi.reorder(reordered, ids);
      setMutationError(null);
      await reload();
    } catch (err) {
      setMutationError(normalizeError(err));
    }
  });

  const draft = useConfigDraft("新增资金账户");
  const { mobile, editorRef: createRegion, focusEditor } = useH5EditorFocus<HTMLDivElement>();
  const { arrange } = useListViewColumns("CONFIG_POOLS", !mobile);
  const unavailable = loading || writePending || Boolean(loadError);
  const { triggerId } = useInlineEditorFocus(mobile, creatingOpen ? "create" : null,
    unavailable || creating, createRegion);
  const columns: ColumnsType<Pool> = [
    { title: "名称", dataIndex: "name", width: mobile ? 160 : undefined },
    { title: "排序", key: "sort_order", width: 70, render: (_value, _row, index) => index + 1 },
    { title: "默认", dataIndex: "is_default", width: 70, render: (value: boolean | undefined, row) => (
      <Checkbox checked={Boolean(value)} aria-label={`${row.name}设为默认`} disabled={!can("pool.manage") || unavailable || row.status !== "ACTIVE"}
        onChange={(event) => void setPoolDefault(row, event.target.checked)} />
    ) },
    { title: "状态", dataIndex: "status", width: 90, render: (v: string) => <StatusTag status={v} label={POOL_STATUS_LABEL[v]} optionSet="POOL_STATUS" /> },
    { title: "操作", key: "actions", width: mobile ? undefined : actionGroupWidth([44, 44, 44, 44, 44]), render: (_v, row) => <Space size={2}><PermissionButton permission="pool.manage" size="small" aria-label={`上移${row.name}`} disabled={unavailable || rows[0]?.id === row.id} onClick={() => void movePool(row, -1)}>上移</PermissionButton><PermissionButton permission="pool.manage" size="small" aria-label={`下移${row.name}`} disabled={unavailable || rows[rows.length - 1]?.id === row.id} onClick={() => void movePool(row, 1)}>下移</PermissionButton><PermissionButton permission="pool.manage" size="small" disabled={unavailable} onClick={() => { setEditError(null); setEditing(row); }}>{"编辑"}</PermissionButton><ConfirmButton
              permission="pool.manage"
              size="small"
              disabled={unavailable}
              title={row.status === "ACTIVE" ? "停用该资金账户" : "启用该资金账户"}
              description={row.status === "ACTIVE"
                ? "停用后不可登记新的收支、划转或押金。已有押金仍可登记退回或损失。请先确认账户余额与在途业务，停用后可重新启用。"
                : "启用后可再次使用该账户登记收支。"}
              danger={row.status === "ACTIVE"}
              onConfirm={() => toggleStatus(row)}
            >
              {row.status === "ACTIVE" ? "停用" : "启用"}
            </ConfirmButton><ConfirmButton
              permission="pool.manage"
              size="small"
              disabled={unavailable}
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
    <ListCard headingLevel={3} title={mobile ? undefined : "已配置资金账户"} titleExtra={!mobile && loadedRows && !loadError && <Typography.Text type="secondary">共 {rows.length} 个 · 启用 {rows.filter(row => row.status === "ACTIVE").length} 个</Typography.Text>} extra={!creatingOpen && <PermissionGate permission="pool.manage">
      <PermissionButton permission="pool.manage" type="primary" htmlType="button" disabled={loading || Boolean(error) || writePending}
        id={triggerId("create")} aria-label="新增资金账户" onClick={() => {
          setCreateError(null);
          focusEditor();
          setCreatingOpen(true);
        }}>新增</PermissionButton>
    </PermissionGate>}>
      <ErrorBanner error={error} onRetry={() => void reloadPanel()} retrying={loading} />
      <DataTable<Pool> loadFailed={Boolean(loadError)}
        className="master-data-records pool-settings-records"
        h5Summary={["name", "status", "is_default"]}
        columns={arrange(columns.filter((column) => column.key !== "actions" || can("pool.manage")))}
        rows={rows}
        loading={loading}
        emptyText={error ? "资金账户数据不可用，请点击重新加载" : "暂无资金账户"}
        pagination={false}
     />
      <PermissionGate
        permission="pool.manage"
        fallback={<Typography.Paragraph type="secondary">当前角色无主数据维护权限。</Typography.Paragraph>}
      >
        {creatingOpen && <div ref={createRegion} tabIndex={-1} role="region" aria-label="新增资金账户"><FieldConfigScope scope="SYSPOOL" active={true}><BusinessRegistrationForm className="settings-editor pool-create-form" form={form} layout="inline" clearOnDestroy onValuesChange={draft.modified} onFinish={submit} disabled={unavailable}>
          {createError && <Form.Item><InlineError error={createError} /></Form.Item>}
          <CfgItem name="name" label="名称" rules={[{ required: true, whitespace: true, message: "请输入账户名称" }]}>
            <Input placeholder="显示名" />
          </CfgItem>
          <CfgItem name="is_default" label="默认" fixedLabel="默认" valuePropName="checked">
            <Switch checkedChildren="是" unCheckedChildren="否" />
          </CfgItem>
          <Form.Item>
            <PermissionButton permission="pool.manage" type="primary" htmlType="submit" loading={creating} disabled={Boolean(error) || creating}>
              保存
            </PermissionButton>
          </Form.Item>
        <Form.Item><PermissionButton permission="pool.manage" htmlType="button" disabled={creating} onClick={() => draft.proceed(() => { setCreateError(null); setCreatingOpen(false); })}>取消</PermissionButton></Form.Item>
        </BusinessRegistrationForm></FieldConfigScope></div>}
      </PermissionGate>
      <ConfirmDialog {...draft.confirm} title="放弃新增资金账户？" description="尚未保存的账户信息将丢失。" danger okText="放弃修改" cancelText="继续编辑" />
      <BusinessRegistrationModal destroyOnHidden layoutScope="SYSPOOL" title={editing ? `编辑资金账户 · ${editing.name}` : "编辑资金账户"} wrapClassName="settings-config-edit" fieldCount={3} open={Boolean(editing)} onCancel={closeEditing} onOk={() => void editForm.submit()} confirmLoading={updating} okButtonProps={{ disabled: writePending }} okText="保存"
        desktopPresentation={{ icon: <BankOutlined aria-hidden /> }}
        formProps={{
          form: editForm, initialValues: editing ?? undefined, clearOnDestroy: true,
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
        <CfgItem name="name" label="名称" rules={[{ required: true, whitespace: true, message: "请输入账户名称" }]}><Input /></CfgItem>
        <CfgItem name="is_default" label="默认" fixedLabel="默认" valuePropName="checked" labelHelp="仅用于表单预选，可在提交前更改" extra={editing?.status === "ACTIVE" ? undefined : "请先启用账户再设置默认"}>
          <Checkbox disabled={writePending || editing?.status !== "ACTIVE"} />
        </CfgItem>
        <CfgItem name="note" label="备注"><Input.TextArea rows={3} /></CfgItem>
        </BusinessRegistrationSection>
      </BusinessRegistrationModal>
    </ListCard>
  );
}
