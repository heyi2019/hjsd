import { SearchField } from "@/shared/ui/filters/SearchInput";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { useConfigDraft } from "../../useConfigDraft";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { useListColumnTouchSort } from "@h5/settings/config_center/useListColumnTouchSort";
import { H5SettingsIcon } from "@h5/settings/shared/H5SettingsIcon";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { actionColumnWidth } from "@/shared/lib/lists/actionColumnWidth";
/** 列表字段配置（设置页）：决定各列表**显示哪些列**、**列的先后顺序**与**固定列**，
 *  并可**新增自定义列**（绑定表单自定义字段，值从行数据扩展字段取）。
 *
 * 覆盖订单台账、库存中心、分期与回款、客户、返点、资金流水、报表、审计等现役列表。
 * 口径：
 *  - 内置列清单与中文名由后端注册表下发（app/settings/lists/scopes.py），此处只改
 *    「显示/隐藏 + 顺序 + 固定列」；
 *  - 自定义列由管理员新增，绑定一个已启用的表单自定义字段（field_key）；列键统一
 *    `extra:{field_key}`，显示状态与内置列共用同一套保存逻辑；
 *  - 所有列（含身份列/操作列）均可隐藏与调序，无锁定约束；
 *  - 排序支持整行拖拽（HTML5 DnD，落在目标行位置），也保留上移/下移按钮；
 *  - 批量操作：勾选多列后一键显示/隐藏，一次整表提交；
 *  - 保存接口返回的配置直接同步已打开的列表页，无需刷新；
 *  - 恢复默认只清显示配置，自定义列定义保留；要删必须显式点「删除」。
 *  - 注意：部分列表（报表/审计等）的行数据不带扩展字段，新增的列会显示为空（"-"）。
 */
import { Checkbox, Space, Typography } from "antd";
import { useSession } from "@/shared/state/session";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useMemo, useRef, useState } from "react";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import type { ColumnsType } from "antd/es/table";
import type { ListColumnConfig } from "../../../../shared/api/types/forms";
import {
  ConfirmButton,
  DataTable,
  ErrorBanner,
  PermissionButton,
  PermissionGate,
  Select,
  StatusTag,
} from "../../../../shared/ui";
import "./ListColumnsPanel.css";
import { useListColumnsController } from "./useListColumnsController";
import { ListViewEditor } from "./ListViewEditor";
import { AddColumnDialog } from "./AddColumnDialog";

const FIXED_OPTIONS = [
  { value: "none", label: "不固定" },
  { value: "left", label: "固定左侧" },
  { value: "right", label: "固定右侧" },
];

export function ListColumnsPanel() {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const showControls = mobile || can("field-definition.manage") || can("list-column.source");
  const [showFieldKeys, setShowFieldKeys] = useState(false);
  const draft = useConfigDraft("列表偏好");
  const controller = useListColumnsController(mobile);
  const {
    matches, filtered, query, visibility, filter, writeError,
    scopes, activeScope, currentScope, rows, positions, loadError, saving,
    selectedRowKeys, setSelectedRowKeys, loading, startDrag, endDrag, dropOn,
    reloadPanel, switchScope, toggle, setFixed, move, showAll,
    batchSetVisible, resetAll, openAdd, removeCustom,
  } = controller;
  // 保存视图后编辑器会按最新配置重建，入口和焦点状态留在父面板。
  const preferences = useRef<HTMLDivElement>(null);
  const [editingView, setEditingView] = useState(false);
  const { triggerId } = useInlineEditorFocus(mobile, editingView ? "preferences" : null, loading || saving, preferences);

  // 调序不重置未保存的偏好，字段集合或已保存配置变化时重建编辑器。
  const fieldKeys = useMemo(() => rows.map(row => row.key).sort(), [rows]);
  const editorKey = useMemo(() => JSON.stringify([activeScope, currentScope?.view, fieldKeys]),
    [activeScope, currentScope?.view, fieldKeys]);
  const paginationOnly = currentScope?.columns.length === 0;
  const actionsDisabled = saving || loading || Boolean(loadError) || !currentScope;
  const sortable = !actionsDisabled && !filtered && can("field-definition.manage");
  const detail = useListColumnTouchSort(mobile && sortable, activeScope, controller);
  const columns: ColumnsType<ListColumnConfig> = [
    {
      title: mobile ? "排序" : "顺序",
      key: mobile ? "sort_order" : "position",
      width: 64,
      render: (_v, row) => (positions.get(row.key) ?? -1) + 1,
    },
    {
      title: "列名",
      dataIndex: "label",
      render: (label: string, row) => (
        <Space size={4}>
          <span>{label}{activeScope === "RPT_COMMISSION" && row.key === "user_id" ? "（仅导出）" : ""}</span>
          {mobile && !row.is_visible && <StatusTag status="DISABLED" label="已隐藏" />}
          {row.custom ? <StatusTag status="ACTIVE" label="自定义" /> : null}
        </Space>
      ),
    },
    {
      title: "字段键",
      dataIndex: "key",
      hidden: !showFieldKeys,
      render: (v: string, row) => (
        <CopyableValue inline label="字段键" value={row.source_key ?? v} />
      ),
    },
    {
      title: "显示",
      hidden: mobile,
      dataIndex: "is_visible",
      width: 120,
      render: (visible: boolean) => (
        <Space size={4}>
          <StatusTag status={visible ? "ACTIVE" : "DISABLED"} label={visible ? "显示" : "已隐藏"} />
        </Space>
      ),
    },
    {
      title: "固定",
      dataIndex: "fixed",
      width: 130,
      render: (fixed: "left" | "right" | null | undefined, row) => (
        <Select
          className="ui-control-width-120"
          size="small"
          aria-label={`固定_${row.key}`}
          value={fixed ?? "none"}
          options={FIXED_OPTIONS}
          disabled={actionsDisabled || !showControls}
          onChange={(next) => setFixed(row.key, String(next))}
        />
      ),
    },
    {
      title: "操作",
      key: "actions",
      width: mobile ? 280 : actionColumnWidth(rows, row => row.custom ? [44, 44, 44, 72, 44] : [44, 44, 44]),
      render: (_v, row) => {
        const index = positions.get(row.key) ?? -1;
        const buttons = <>
          <PermissionButton
            permission="field-definition.manage"
            size="small"
            className={mobile ? "h5-column-visibility" : undefined}
            icon={mobile && <H5SettingsIcon name={row.is_visible ? "hide" : "show"} size={14} />}
            aria-label={`显示_${row.key}`}
            disabled={actionsDisabled}
            onClick={() => void toggle(row.key, !row.is_visible)}
          >
            {row.is_visible ? "隐藏" : "显示"}
          </PermissionButton>
          <PermissionButton
            permission="field-definition.manage"
            size="small"
            className={mobile ? "h5-column-up" : undefined}
            icon={mobile && <H5SettingsIcon name="up" size={14} />}
            aria-label={`上移_${row.key}`}
            disabled={index <= 0 || !sortable}
            onClick={() => move(index, -1)}
          >
            上移
          </PermissionButton>
          <PermissionButton
            permission="field-definition.manage"
            size="small"
            className={mobile ? "h5-column-down" : undefined}
            icon={mobile && <H5SettingsIcon name="down" size={14} />}
            aria-label={`下移_${row.key}`}
            disabled={index < 0 || index >= rows.length - 1 || !sortable}
            onClick={() => move(index, 1)}
          >
            下移
          </PermissionButton>
          {row.custom ? (
            <PermissionButton permission="list-column.source" size="small" disabled={actionsDisabled}
              aria-label={`指定来源_${row.key}`} onClick={() => openAdd(row)}>
              {row.source_scope == null ? "指定来源" : "更改来源"}
            </PermissionButton>
          ) : null}
          {row.custom ? (
            <ConfirmButton
              key={activeScope}
              permission="field-definition.manage"
              size="small"
              danger
              title={`删除自定义列「${row.label}」`}
              description="删除后该列从所有列表页消失；行数据里的字段值仍保留。"
              okText="确认删除"
              aria-label={`删除_${row.key}`}
              disabled={actionsDisabled || draft.dirty}
              onConfirm={() => removeCustom(row.key)}
            >
              删除
            </ConfirmButton>
          ) : null}
        </>;
        return mobile
          ? <div className="h5-column-actions" role="group" aria-label={`${row.label}的列操作`}>{buttons}</div>
          : <Space size={2} wrap>{buttons}</Space>;
      },
    },
  ];

  const batchActions = <>
    <PermissionButton
      permission="field-definition.manage"
      size={mobile ? "small" : "middle"}
      aria-label={filtered ? "显示匹配列" : "显示全部列"}
      disabled={actionsDisabled || !matches.length}
      onClick={showAll}
    >
      {filtered ? "显示匹配" : "全部显示"}
    </PermissionButton>
    <PermissionButton
      permission="field-definition.manage"
      size={mobile ? "small" : "middle"}
      aria-label="显示所选列"
      disabled={actionsDisabled || selectedRowKeys.length === 0}
      onClick={() => batchSetVisible(true)}
    >
      显示所选
    </PermissionButton>
    <PermissionButton
      permission="field-definition.manage"
      size={mobile ? "small" : "middle"}
      aria-label="隐藏所选列"
      disabled={actionsDisabled || selectedRowKeys.length === 0}
      onClick={() => batchSetVisible(false)}
    >
      隐藏所选
    </PermissionButton>
    <ConfirmButton
      key={activeScope}
      permission="field-definition.manage"
      title="恢复默认列配置"
      description="清空该列表的列宽、颜色、快捷筛选、分页、默认时序及全部显示配置，回到初始顺序与全列显示（自定义列定义保留）。此操作不可撤销，会记入审计。"
      okText="确认恢复"
      danger
      aria-label="恢复默认列配置"
      disabled={actionsDisabled || draft.dirty}
      onConfirm={resetAll}
    >
      恢复默认
    </ConfirmButton>
  </>;

  const controls = <>
    <div className="list-columns__toolbar" data-testid="list-columns-master">
      <Typography.Text strong>列表</Typography.Text>
      <Select
        aria-label="选择列表"
        prefix={mobile && <H5SettingsIcon name="list" size={18} />}
        className="ui-control-width-260"
        value={activeScope || undefined}
        showSearch optionFilterProp="label"
        onChange={(value) => { if (value !== activeScope) draft.proceed(() => switchScope(value)); }}
        options={scopes.map((item) => ({ value: item.code, label: item.label }))}
        placeholder="选择列表"
      />
      {!paginationOnly && <>
        <PermissionButton
          permission="list-column.create"
          type={mobile ? "primary" : "default"}
          icon={mobile && <H5SettingsIcon name="plus" />}
          aria-label="新增列"
          disabled={actionsDisabled || draft.dirty}
          onClick={() => void openAdd()}
        >
          新增列
        </PermissionButton>
        <Checkbox checked={showFieldKeys} onChange={(event) => setShowFieldKeys(event.target.checked)}>
          查看字段键
        </Checkbox>
        <div className="list-columns__batch">{batchActions}</div>
      </>}
    </div>

    {currentScope && !paginationOnly && <div className="list-columns__filters">
      <SearchField aria-label="搜索列表字段" placeholder="搜索列名或字段键" value={query}
        onChange={event => filter(event.target.value, visibility)} />
      <Select aria-label="列显示状态" value={visibility} onChange={value => filter(query, value)}
        options={[{ value: "all", label: "全部状态" }, { value: "visible", label: "已显示" }, { value: "hidden", label: "已隐藏" }]} />
      <LocalActionButton disabled={!filtered} onResetFilter={() => filter("", "all")}>清空筛选</LocalActionButton>
      <div role="status">
        {filtered ? "匹配 " + matches.length + " / " + rows.length + " 列" : "共 " + rows.length + " 列"}
        {showControls && " · 已选 " + selectedRowKeys.length + " 列"}
        {can("field-definition.manage") && (filtered ? " · 清空筛选后可排序" : mobile && " · 长按列名拖动排序")}
      </div>
    </div>}
    {draft.dirty && <Typography.Text type="secondary">列表偏好尚未保存，保存或取消后可增删列、恢复默认。</Typography.Text>}
    {currentScope && <PermissionGate permission="field-definition.manage">
      <div ref={preferences}><ListViewEditor key={editorKey} scope={activeScope} columns={rows} positions={positions}
        triggerId={triggerId("preferences")} onEditing={setEditingView} onDirty={draft.setDirty}
        saved={currentScope?.view} disabled={actionsDisabled}
        saving={saving} onSave={controller.saveView} onReload={reloadPanel} /></div>
    </PermissionGate>}
  </>;

  if (mobile && loading && !scopes.length) return <div role="status" aria-label="正在加载数据"><H5ListSkeleton rows={3} /></div>;
  return (
    <section className="ui-stack ui-stack--compact-heading list-columns-panel">
      <ConfirmDialog {...draft.confirm} title="放弃未保存的列表偏好？" danger
        description="切换后，当前列表的偏好修改将丢失。" okText="放弃并切换" cancelText="继续编辑" />
      <ErrorBanner error={writeError} />
      <ErrorBanner error={loadError} onRetry={() => void reloadPanel()} retrying={loading} />
      {mobile ? <div className="h5-list-column-tools">{controls}</div> : controls}
      {(loading && !scopes.length) || (loadError && !rows.length) || paginationOnly ? null : <div ref={detail} className="list-columns__detail" data-testid="list-columns-detail">
        <DataTable<ListColumnConfig>
          className="master-data-records"
          h5Summary={["label", "key", "sort_order"]}
          columns={showControls ? columns : columns.filter(column => column.key !== "actions")}
          rows={matches}
          rowKey="key"
          pagination={mobile ? undefined : false}
          pageSize={Math.max(rows.length, 10)}
          loading={loading || saving}
          emptyText={filtered ? "没有匹配的列" : "该列表暂无可配置的列"}
          rowSelection={!showControls ? undefined : {
            selectedRowKeys,
            onChange: (keys) => setSelectedRowKeys(keys),
            // 所有列（含身份列/操作列）均可勾选批量切换显示，与单行隐藏按钮同口径（#15）。
            getCheckboxProps: (row) => ({
              disabled: actionsDisabled,
              "aria-label": mobile ? `选择列 ${row.label}` : undefined,
            }),
          }}
          /** 整行拖拽排序：拖起记录来源键，drop 到目标行位置后整表重排提交。 */
          onRow={!sortable || mobile ? undefined : (row) => ({
            draggable: true,
            onDragStart: () => startDrag(row.key),
            onDragOver: (event) => event.preventDefault(),
            onDrop: () => dropOn(row.key),
            onDragEnd: endDrag,
          })}
        />
      </div>}

      <AddColumnDialog {...controller.custom} saving={saving} />
    </section>
  );

}
