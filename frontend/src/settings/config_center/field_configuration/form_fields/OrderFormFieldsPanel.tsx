import { SearchField } from "@/shared/ui/filters/SearchInput";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { FormOutlined } from "@ant-design/icons";
import { ExpandedDetailSection } from "@/shared/ui/details/ExpandedDetailSection";
import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";

/** 表单字段配置面板：按表单作用域（33 个业务表单）配置字段的
 *  新增、删除、必填态（必填/条件必填/选填）、停用/启用。字段可配置必填态与启用态；
 *  仅自定义字段可删除（预置字段受保护）。 */
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Checkbox, Segmented, Typography } from "antd";
import { type ElementRef, useEffect, useRef, useState } from "react";
import type { OrderFormField } from "../../../../shared/api/types/forms";
import { DataTable, ErrorBanner, PermissionButton, PermissionGate, Select } from "../../../../shared/ui";
import "../../shared/SettingsSubpanel.css";
import "./OrderFormFieldsPanel.css";
import { useOrderFormFieldsPanelController } from "./useOrderFormFieldsPanelController";
import { DeviceLayoutEditor } from "./sections/DeviceLayoutEditor";
import { SectionManagementCard } from "./sections/OrderFormFieldsPanel.sections";
import { operationPresets, ORDER_SCOPE_CODES, ORDER_SCOPE_OPTIONS, type OrderFormFieldsPanelProps } from "./OrderFormFieldsPanel.fragments";
export type { OrderFormFieldsPanelProps };

export function OrderFormFieldsPanel({
  initialScope,
  onConfigureGameTypes,
  onConfigureIntermediaryPlatforms,
  onConfigurePools,
  onConfigureCustomerSource,
}: OrderFormFieldsPanelProps = {}) {
  const statusRef = useRef<ElementRef<typeof Select>>(null);
  const mobile = useH5Viewport();
  const [tab, setTab] = useState<"common" | "pc" | "h5">("common");
  const [showFieldKeys, setShowFieldKeys] = useState(false);
  const controller = useOrderFormFieldsPanelController({
    initialScope,
    onConfigureGameTypes,
    onConfigureIntermediaryPlatforms,
    onConfigurePools,
    onConfigureCustomerSource,
  });
  const {
    activeFilter,
    activeType,
    columns,
    changeScope,
    createOpen, setCreateOpen, triggerId,
    editingId,
    editorRef,
    editorForm,
    saving,
    error,
    groupedScopeOptions,
    load,
    loadSectionLabels,
    orderedSectionOptions,
    rowsLoading,
    rowsError,
    sectionFilter,
    sectionError,
    sectionLoading,
    setActiveFilter,
    setSectionFilter,
    visibleRows,
  } = controller;

  const supportsLayout = !["SYSREMIND", "SYSGAME", "SYSDICT", "SYSFIELD", "SYSPERIOD", "FUNDCANCEL", "STUDIOREV"].includes(activeType);
  const common = !supportsLayout || tab === "common";
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!rowsLoading) setOpened(true);
  }, [rowsLoading]);
  if (mobile && rowsLoading && !opened && !controller.hasPreview) return <div role="status" aria-label="正在加载数据"><H5ListSkeleton rows={3} /></div>;
  return (
    <section className="order-form-fields-panel">
      <ConfirmDialog {...controller.confirm} title="放弃未保存的字段修改？" danger
        description="切换后，当前字段的修改将丢失。" okText="放弃并切换" cancelText="继续编辑" />
      <ErrorBanner error={error} onRetry={() => void load(activeType)} />
      <ErrorBanner error={rowsError} onRetry={() => void load(activeType)} retrying={rowsLoading} />
      <ErrorBanner error={sectionError} onRetry={() => void loadSectionLabels(activeType)} retrying={sectionLoading} />
      <div className="settings-subpanel order-form-fields__container">
        {common && <div className="settings-list-header">
          <Typography.Text strong>已配置字段</Typography.Text>
          <div className="order-form-fields__actions">
            {operationPresets(activeType).filter(item => !controller.configuredKeys.has(item.key)).map(item => (
              <PermissionButton key={item.key} permission="field-definition.manage" htmlType="button"
                loading={saving} disabled={saving || rowsLoading || Boolean(rowsError) || editingId !== null || createOpen}
                onClick={() => controller.addPreset(item.key, item.label)}>添加{item.label}</PermissionButton>
            ))}
            {!groupedScopeOptions.find((group) => group.label === "系统设置")?.options.some((option) => option.value === activeType) &&
              <PermissionGate permission="field-definition.manage">
                <PermissionButton permission="field-definition.manage" type="primary" htmlType="button" disabled={rowsLoading || Boolean(rowsError) || (!mobile && editingId !== null)} id={triggerId("create")} aria-label="新增自定义字段" onClick={() => setCreateOpen(true)}>新增</PermissionButton>
              </PermissionGate>}
          </div>
        </div>}
        <div className="order-form-fields__toolbar">
          {common && <div className="order-form-fields__search">
            <SearchField aria-label="搜索字段" placeholder="搜索字段名称或字段键" value={controller.query}
              disabled={editingId !== null} onChange={event => controller.setQuery(event.target.value)} />
            <span role="status">{rowsLoading || rowsError ? null : controller.filtered
              ? "匹配 " + visibleRows.length + " / " + controller.total + " 项" : "共 " + controller.total + " 项"}</span>
            <LocalActionButton disabled={!controller.filtered || editingId !== null}
              onResetFilter={controller.resetFilters}>重置筛选</LocalActionButton>
          </div>}
          <Typography.Text strong>表单</Typography.Text>
          <Select
            aria-label="选择表单"
            className="ui-control-width-260"
            value={activeType}
            onChange={changeScope}
            options={groupedScopeOptions}
            optionFilterProp="label"
            showSearch
          />
          <Typography.Text strong>建单快捷入口</Typography.Text>
          <Segmented
            aria-label="建单表快捷入口"
            options={ORDER_SCOPE_OPTIONS}
            value={ORDER_SCOPE_CODES.has(activeType) ? activeType : undefined}
            onChange={(value) => changeScope(String(value))}
          />
          {common && <>
          <Typography.Text className="order-form-fields__section-label" strong>板块筛选</Typography.Text>
          <Select
            aria-label="字段板块筛选" disabled={editingId !== null}
            value={sectionFilter}
            onChange={setSectionFilter}
            className="ui-control-width-180"
            options={[{ value: "ALL", label: "全部板块" }, ...orderedSectionOptions]}
            classNames={{ popup: { root: "order-form-section-filter-pop" } }}
          />
          <Typography.Text strong>状态筛选</Typography.Text>
          <Select
            ref={statusRef}
            aria-label="字段启用状态筛选" disabled={editingId !== null}
            value={activeFilter}
            onChange={setActiveFilter}
            className="ui-control-width-140"
            options={[
              { value: "ALL", label: "全部状态" },
              { value: "ACTIVE", label: "已启用" },
              { value: "INACTIVE", label: "已停用" },
            ]}
          />
          <Checkbox checked={showFieldKeys} onChange={(event) => setShowFieldKeys(event.target.checked)}>
            查看字段键
          </Checkbox>
          </>}
        </div>
        {supportsLayout && <Segmented aria-label="表单配置类型" value={tab}
          options={[{ value: "common", label: "通用配置" }, { value: "pc", label: "PC 布局" }, { value: "h5", label: "H5 布局" }]}
          disabled={saving || controller.sectionSaving || !!controller.editingSectionValue || controller.addingSection || editingId !== null || createOpen}
          onChange={value => setTab(value as typeof tab)} />}
        {!common && !rowsLoading && !rowsError && !sectionError &&
          <DeviceLayoutEditor key={activeType} scope={activeType} device={tab} sectionFields={controller.sectionFields} sections={controller.sectionManagementRows} />}
        {common && (!rowsError || visibleRows.length > 0) && <DataTable<OrderFormField>
          className="settings-summary-records"
          h5Summary={["label", "field_key", "section", "is_active"]}
          key={activeType}
          columns={showFieldKeys ? columns : columns.filter((column) => column.key !== "field_key")}
          rows={visibleRows}
          loading={rowsLoading}
          retainResult={controller.hasPreview}
          pagination={mobile ? undefined : false}
          pageSize={Math.max(visibleRows.length, 10)}
          emptyText={controller.filtered ? <FilteredListEmpty
            subject="字段" shortHint compact={mobile} clearLabel="清空筛选" focusTarget={statusRef}
            onClear={controller.resetFilters} /> : "该表单暂无字段配置"}
          expandable={{
            expandedRowKeys: editingId === null ? [] : [String(editingId)],
            showExpandColumn: false,
            expandedRowRender: (row) => (
              <div
                ref={row.id === editingId ? editorRef : undefined}
                tabIndex={-1}
                role="group"
                aria-label={`编辑区${row.label}`}
                className="order-form-fields__edit-container"
              >
                <ErrorBanner error={controller.editorError} />
                {mobile ? <><strong>编辑字段 · {row.label}</strong>{editorForm}</> : <ExpandedDetailSection title={`编辑字段 · ${row.label}`} icon={<FormOutlined />}
                  count={row.is_custom ? "自定义字段" : "系统字段"}
                  identifier={showFieldKeys ? { label: "字段键", value: row.field_key } : undefined}>
                  {editorForm}
                </ExpandedDetailSection>}
              </div>
            ),
          }}
        />}
      </div>
      {createOpen && editingId === null && !groupedScopeOptions.find((group) => group.label === "系统设置")?.options.some((option) => option.value === activeType) ? (
        <div ref={editorRef} tabIndex={-1} className="settings-subpanel order-form-fields__container order-form-fields__create-container">
          <Typography.Title level={3} className="ui-section-heading">新增自定义字段</Typography.Title>
          <ErrorBanner error={controller.editorError} />
          {editorForm}
          <PermissionButton permission="field-definition.manage" htmlType="button" disabled={saving} onClick={() => setCreateOpen(false)}>取消新增</PermissionButton>
        </div>
      ) : null}
      {common && (opened || !rowsLoading) && <SectionManagementCard controller={controller} />}
    </section>
  );
}
