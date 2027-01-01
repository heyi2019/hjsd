import { useConfigDraft } from "../../useConfigDraft";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { GameIconEditor } from "./GameIconEditor";
import { GameIcon } from "@/shared/ui/game_icon/GameIcon";
import { moveAdjacent } from "@/shared/lib/moveAdjacent";
import { actionGroupWidth } from "@/shared/lib/lists/actionColumnWidth";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { startMobileCatalog } from "./useGameCatalog";
import { GameCatalogPanel } from "./GameCatalogPanel";
import { CfgGroup, CfgItem } from "../../../../shared/forms/configurable-field/items";
import { FieldConfigScope } from "../../../../shared/forms/configurable-field/context";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { Checkbox, Form, Input, Space, Switch } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import type { ColumnsType } from "antd/es/table";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { gameTypesApi } from "../../../../shared/api/misc.api";
import type { GameTypeOption } from "../../../../shared/api/types/org";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useSettingsListPreview } from "@/settings/shared/useSettingsListPreview";
import { useReferenceRefresh } from "../../../../shared/hooks/useReferenceRefresh";
import { useSession } from "../../../../shared/state/session";
import { useH5EditorFocus } from "@h5/shared/hooks/useH5EditorFocus";
import { H5SettingsIcon } from "@h5/settings/shared/H5SettingsIcon";
import { BusinessRegistrationForm, ConfirmButton, DataTable, ErrorBanner, PermissionButton, PermissionGate, StatusTag } from "../../../../shared/ui";
import "./GameTypeSettingsPanel.css";
import "@h5/settings/config_center/business_categories/games/H5GameTypeSettings.css";

function FocusLoadedEditor({ onReady }: { onReady: () => void }) {
  useEffect(() => { onReady(); }, [onReady]);
  return null;
}

export function GameTypeSettingsPanel() {
  const [catalog, setCatalog] = useState<{ game: GameTypeOption; initial?: ReturnType<typeof startMobileCatalog> }>();
  const countChanged = useRef(false);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const openCatalog = useCallback((game: GameTypeOption, mobile: boolean) => {
    setCatalog({ game, initial: mobile ? startMobileCatalog(game.id) : undefined });
  }, []);
  return <>
    <GameTypeList catalogVersion={catalogVersion} openCatalog={openCatalog} />
    {catalog && <GameCatalogPanel key={catalog.game.id} {...catalog} onChanged={() => { countChanged.current = true; }} close={() => {
      setCatalog(undefined);
      if (countChanged.current) setCatalogVersion(n => n + 1);
      countChanged.current = false;
    }} />}
  </>;
}

// 打开抽屉时保留游戏列表与编辑器，避免重新渲染每行的操作菜单。
const GameTypeList = memo(function GameTypeList({ openCatalog, catalogVersion }: { catalogVersion: number; openCatalog: (game: GameTypeOption, mobile: boolean) => void }) {
  const { can } = useSession();
  const { mobile, editorRef, focusEditor } = useH5EditorFocus<HTMLDivElement>();
  const focusLoadedEditor = useCallback(() => {
    if (document.activeElement === editorRef.current) focusEditor();
  }, [editorRef, focusEditor]);
  const draft = useConfigDraft("游戏与渠道");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingSnapshot, setEditingSnapshot] = useState<GameTypeOption | null>(null);
  const [mutationError, setMutationError] = useState<NormalizedError | null>(null);
  const [form] = Form.useForm();

  const load = useCallback(() => gameTypesApi.list({ include_inactive: true, include_catalog_total: true }, { fresh: true }), [catalogVersion]);
  const { data: loadedRows, loading, error: loadError, reload } = useSettingsListPreview("games", load);
  useReferenceRefresh("gameTypes", reload, true);
  const rows = loadedRows ?? [];
  const error = mutationError ?? loadError;

  const submitInFlight = useRef(false);
  const runInFlight = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [running, setRunning] = useState(false);
  const [cropping, setCropping] = useState(false);
  const gameName = Form.useWatch("game_type_name", form);
  const busy = submitting || running || cropping;
  const unavailable = loading || Boolean(loadError) || loadedRows === null;
  const submit = async (values: { icon?: string | null; game_type_name: string; sort_order?: number; is_default?: boolean; channel_regions?: Array<{ value?: string; label: string }> }) => {
    if (cropping || submitInFlight.current || runInFlight.current || unavailable) return;
    submitInFlight.current = true;
    setSubmitting(true);
    try {
      const previous = rows.find((row) => row.id === editingId);
      const original = editingSnapshot?.icon ?? null;
      const iconChanged = values.icon !== undefined && values.icon !== original;
      const payload = {
        name: values.game_type_name.trim(),
        ...(iconChanged && { icon_change: { expected: original, image: values.icon ?? null } }),
        ...(editingId !== null && { sort_order: Number(values.sort_order ?? previous?.sort_order ?? 0) }),
        channel_regions: (values.channel_regions ?? previous?.channel_regions ?? [])
          .map(item => ({ ...(item.value && { value: item.value }), label: item.label.trim() }))
          .filter(item => item.label),
      };
      if (editingId === null) {
        // 后端 create 支持 is_default（自动清其他默认项）；update 不支持，编辑态不传。
        await gameTypesApi.create(values.is_default ? { ...payload, is_default: true } : payload);
        appMessage.success("游戏类型已新增");
      } else {
        if (!editingSnapshot || editingSnapshot.id !== editingId) throw new Error("编辑数据已失效，请重新选择游戏类型");
        await gameTypesApi.update(editingId, {
          ...payload,
          expected: { name: editingSnapshot.name, sort_order: editingSnapshot.sort_order, channel_regions: editingSnapshot.channel_regions ?? [] },
        });
        appMessage.success("游戏类型已更新");
      }
      draft.clear();
      setEditingId(null);
      setEditingSnapshot(null);
      setEditorOpen(false);
      form.resetFields();
      setMutationError(null);
      await reload();
    } catch (err) {
      setMutationError(normalizeError(err));
    } finally {
      submitInFlight.current = false;
      setSubmitting(false);
    }
  };

  const startEditing = (row: GameTypeOption) => {
    if (submitInFlight.current || runInFlight.current || unavailable) return;
    setMutationError(null);
    setCropping(false);
    setEditorOpen(true);
    setEditingId(row.id);
    setEditingSnapshot({ ...row, channel_regions: (row.channel_regions ?? []).map((item) => ({ ...item })) });
    form.setFieldsValue({ icon: row.icon ?? null, game_type_name: row.name, sort_order: row.sort_order, channel_regions: row.channel_regions ?? [] });
    focusEditor();
  };

  const cancelEditing = () => {
    if (submitInFlight.current || runInFlight.current) return;
    draft.clear();
    setEditingId(null);
    setEditingSnapshot(null);
    setEditorOpen(false);
    form.resetFields();
  };

  const run = async (action: () => Promise<unknown>) => {
    if (runInFlight.current || submitInFlight.current || unavailable) return;
    runInFlight.current = true;
    setRunning(true);
    try {
      await action();
      setMutationError(null);
      await reload();
    } catch (err) {
      setMutationError(normalizeError(err));
    } finally {
      runInFlight.current = false;
      setRunning(false);
    }
  };

  const move = (row: GameTypeOption, offset: -1 | 1) => {
    const ids = rows.map((item) => item.id);
    const index = ids.indexOf(row.id);
    const reordered = moveAdjacent(ids, index, offset);
    if (!reordered) return;
    void run(() => gameTypesApi.reorder(reordered, ids));
  };

  const { triggerId } = useInlineEditorFocus(mobile,
    editorOpen ? (editingId === null ? "create" : `edit-${editingId}`) : null, busy || loading, editorRef);
  const { arrange } = useListViewColumns("GAME_TYPES", !mobile);
  const columns: ColumnsType<GameTypeOption> = [
    { title: "名称", dataIndex: "name", width: 180, render: (name: string, row) =>
      <span className="party-name"><GameIcon name={name} icon={row.icon} /><span className="game-type-identity"><strong>{name}</strong>
        {row.catalog_total != null && <small>资料 {row.catalog_total} 条</small>}</span></span> },
    { title: "排序", key: "sort_order", width: 70, render: (_value, _row, index) => index + 1 },
    { title: "渠道／区服", key: "channel_regions", width: mobile ? 150 : undefined, render: (_value, row) => row.channel_regions?.length ? row.channel_regions.map((item) => item.label).join("、") : "未配置" },
    {
      title: "默认",
      dataIndex: "is_default",
      width: 70,
      render: (_value: boolean, row) => (
        <Checkbox
          checked={row.is_default}
          aria-label={`${row.name}设为默认`}
          disabled={!can("order-type.manage") || !row.is_active || busy || unavailable}
          onChange={(event) => void run(() => gameTypesApi.setDefault(row.id, event.target.checked))}
        />
      ),
    },
    {
      title: "状态",
      dataIndex: "is_active",
      width: 80,
      render: (value: boolean) => <StatusTag status={value ? "ACTIVE" : "DISABLED"} label={value ? "启用" : "停用"} />,
    },
    {
      title: "操作",
      key: "actions", width: mobile ? undefined : actionGroupWidth([58, 44, 44, 44, 44, 44]),
      render: (_value, row) => (
        <PermissionGate permission="order-type.manage">
          <Space size={2}>
            <PermissionButton permission="order-type.manage" size="small" icon={mobile && <H5SettingsIcon name="book" size={15} />}
              disabled={busy || unavailable} aria-label={row.name + "资料库"} onClick={() => openCatalog(row, mobile)}>资料库</PermissionButton>
            <PermissionButton permission="order-type.manage" size="small" icon={mobile && <H5SettingsIcon name="up" size={15} />}
              aria-label={`上移${row.name}`} disabled={busy || unavailable || rows[0]?.id === row.id} onClick={() => move(row, -1)}>上移</PermissionButton>
            <PermissionButton permission="order-type.manage" size="small" icon={mobile && <H5SettingsIcon name="down" size={15} />}
              aria-label={`下移${row.name}`} disabled={busy || unavailable || rows[rows.length - 1]?.id === row.id} onClick={() => move(row, 1)}>下移</PermissionButton>
            <PermissionButton
              permission="order-type.manage"
              icon={mobile && <H5SettingsIcon name="pencil" size={15} />}
              size="small"
              id={triggerId(`edit-${row.id}`)} aria-label={`编辑${row.name}`}
              disabled={busy || unavailable}
              onClick={() => draft.dirty && editingId === row.id && editingSnapshot?.name === row.name ? focusEditor() : draft.proceed(() => startEditing(row))}
            >
              编辑
            </PermissionButton>
            <ConfirmButton
              permission="order-type.manage"
              icon={mobile && <H5SettingsIcon name={row.is_active ? "ban" : "check"} size={15} />}
              size="small"
              disabled={row.is_default || busy || unavailable}
              title={row.is_active ? `停用游戏类型「${row.name}」` : `启用游戏类型「${row.name}」`}
              description={row.is_active
                ? "停用后新建订单与账号不再带出该类型，所属资料暂停用于 AI。已有数据保留。"
                : "启用后新建表单可重新选择该类型。"}
              danger={row.is_active}
              onConfirm={() => run(() => gameTypesApi.setActive(row.id, !row.is_active))}
            >
              {row.is_active ? "停用" : "启用"}
            </ConfirmButton>
            <ConfirmButton
              permission="order-type.manage"
              icon={mobile && <H5SettingsIcon name="bin" size={15} />}
              size="small"
              danger
              disabled={busy || unavailable || (editorOpen && editingId === row.id)}
              title={`删除游戏类型「${row.name}」？`}
              description="删除后不可恢复；默认游戏类型需先取消默认。"
              okText="删除"
              onConfirm={async () => {
                if (editorOpen && editingId === row.id) return;
                await run(() => gameTypesApi.remove(row.id));
              }}
            >
              删除
            </ConfirmButton>
          </Space>
        </PermissionGate>
      ),
    },
  ];

  return (
    <section className="game-type-settings-panel">
      <ConfirmDialog {...draft.confirm} title="放弃未保存的游戏与渠道修改？" description="尚未保存的名称、图标和渠道设置将丢失。" danger okText="放弃修改" cancelText="继续编辑" />
      <ErrorBanner error={error} onRetry={() => { setMutationError(null); void reload(); }} retrying={loading} />
      <ListCard className="game-type-settings__container h5-settings-cards" headingLevel={3}
        title={<>{mobile && <H5SettingsIcon name="game" size={21} />}已配置游戏类型</>} extra={
          !editorOpen && <PermissionGate permission="order-type.manage">
            <PermissionButton permission="order-type.manage" type="primary" htmlType="button" disabled={busy || unavailable}
              icon={mobile && <H5SettingsIcon name="plus" size={16} />}
              id={triggerId("create")} aria-label="新增游戏类型" onClick={() => { setMutationError(null); setEditingId(null); setEditingSnapshot(null); form.resetFields(); setEditorOpen(true); focusEditor(); }}>
              新增
            </PermissionButton>
          </PermissionGate>}>
        <DataTable<GameTypeOption> loadFailed={Boolean(loadError)}
          className="master-data-records game-settings-records"
          h5Summary={["name", "sort_order"]}
          size="small"
          rowKey="id"
          columns={arrange(columns.filter((column) => column.key !== "actions" || can("order-type.manage")))}
          rows={rows}
          loading={loading}
          retainResult={loadedRows !== null}
          pagination={false}
          emptyText={loadError ? "游戏类型数据不可用，请点击重新加载" : "暂无游戏类型"}
        />
      <PermissionGate permission="order-type.manage">
        {editorOpen && <div className="game-type-settings__editor" ref={editorRef} tabIndex={-1} role="region" aria-label={editingId === null ? "新增游戏类型" : "编辑游戏类型"}>
        <FieldConfigScope scope="SYSGAME" active={true}><FocusLoadedEditor onReady={focusLoadedEditor} /><BusinessRegistrationForm className="settings-editor" labelCol={{}} form={form} layout="inline" onFinish={submit} onValuesChange={draft.modified} disabled={busy || unavailable} initialValues={{ sort_order: 0 }}>
            <CfgItem name="game_type_name" label="游戏类型" rules={[{ required: true, whitespace: true, message: "请输入游戏类型" }]}>
              <Input name="game_type_name" autoComplete="off" placeholder="如：王者荣耀" />
            </CfgItem>

            <Form.Item name="icon" label="游戏图标" extra="自动居中裁成正方形，保存后生效">
              <GameIconEditor key={editingId ?? "new"} name={gameName ?? editingSnapshot?.name ?? ""} disabled={busy || unavailable} onLoading={setCropping} />
            </Form.Item>
            <CfgGroup name="channel_regions" label="渠道／区服">
              <Form.List name="channel_regions">
                {(fields, { add, remove }) => <Space direction="vertical">
                  {fields.map(({ key, name, ...restField }, index) => <Space key={key} wrap>
                    <Form.Item {...restField} name={[name, "value"]} hidden><Input /></Form.Item>
                    <Form.Item {...restField} name={[name, "label"]} label={`渠道名称 ${index + 1}`} rules={[{ required: true, whitespace: true, message: "请输入渠道名称" }]}>
                      <Input aria-label={`渠道名称 ${index + 1}`} placeholder="例如：安卓QQ" className="ui-control-width-200" />
                    </Form.Item>
                    <PermissionButton permission="order-type.manage" size="small" onClick={() => remove(name)}>删除渠道</PermissionButton>
                  </Space>)}
                  <PermissionButton permission="order-type.manage" size="small" onClick={() => add({ label: "" })}>添加渠道</PermissionButton>
                </Space>}
              </Form.List>
            </CfgGroup>
            {editingId === null ? (
              <CfgItem name="is_default" valuePropName="checked" label="默认" fixedLabel="默认">
                <Switch checkedChildren="是" unCheckedChildren="否" />
              </CfgItem>
            ) : null}
            <Form.Item>
              <PermissionButton permission="order-type.manage" type="primary" htmlType="submit" loading={submitting} disabled={busy || unavailable} aria-label={editingId === null ? "保存" : "保存游戏类型"}>
                保存
              </PermissionButton>
            </Form.Item>
            {(
              <Form.Item>
                <PermissionButton permission="order-type.manage" disabled={busy} onClick={() => draft.proceed(cancelEditing)}>取消</PermissionButton>
              </Form.Item>
            )}
          </BusinessRegistrationForm></FieldConfigScope>
        </div>}
      </PermissionGate>
      </ListCard>
    </section>
  );
});
