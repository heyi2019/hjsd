import { actionGroupWidth } from "@/shared/lib/actionColumnWidth";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useRef } from "react";
import { Card, Checkbox, Input, InputNumber, Space, Typography } from "antd";
import { DataTable, PermissionButton, PermissionGate } from "../../../../shared/ui";
import type { SectionManagementRow } from "./OrderFormFieldsPanel.fragments";
import type { OrderFormFieldsPanelController } from "./useOrderFormFieldsPanelController";

/** 板块管理卡片：板块清单 + 改键改名 + 新增板块。 */
export function SectionManagementCard({ controller }: { controller: OrderFormFieldsPanelController }) {
  const {
    layoutEnabled, layoutDraft, setLayoutDraft,
    addingSection,
    beginAddSection,
    editSection,
    editingSectionValue,
    saveSection,
    sectionDraft,
    sectionKeyInputRef,
    sectionLabelInputRef,
    sectionManagementRows,
    sectionReady,
    sectionSaving,
    setAddingSection,
    setEditingSectionValue,
    setSectionDraft,
    setSectionFilter,
  } = controller;

  const region = useRef<HTMLDivElement>(null);
  const mobile = useH5Viewport();
  const { triggerId } = useInlineEditorFocus(mobile,
    addingSection ? "create" : editingSectionValue ? `edit-${editingSectionValue}` : null, sectionSaving || !sectionReady, region);
  return (
      <Card className="glass order-form-section-management" title={<h3 className="ui-card-heading">已配置板块</h3>} extra={
        <PermissionGate permission="field-definition.manage">
          <PermissionButton permission="field-definition.manage" type="primary" htmlType="button" disabled={!sectionReady} id={triggerId("create")} aria-label="新增板块" onClick={beginAddSection}>新增</PermissionButton>
        </PermissionGate>
      }>
        <div data-testid="form-section-management">
          <DataTable<SectionManagementRow>
            h5Summary={["label", "count"]}
            className="order-form-section-management__table settings-summary-records"
            columns={[
              { title: "板块键", dataIndex: "value", render: (value: string) => <Typography.Text code>{value}</Typography.Text>, width: 150 },
              {
                title: "板块名称",
                dataIndex: "label",
                render: (value: string) => value,
              },
              { title: "字段数量", dataIndex: "count", render: (value: number) => `${value} 个字段`, width: mobile ? 110 : 94 },
              { title: "排序", render: (_value, row) => layoutEnabled ? row.layout?.position ?? "原位" : row.index + 1, width: 72 },
              ...(layoutEnabled ? [{ title: "补充字段布局", key: "layout", width: 140,
                render: (_value: unknown, row: SectionManagementRow) =>
                  `${row.layout?.columns ?? 2} 列 · ${row.layout?.collapsed ? "折叠" : "展开"}`,
              }] : []),
              {
                title: "操作",
                key: "actions", width: mobile ? undefined : actionGroupWidth([44, 72]),
                render: (_value, row) => (
                  <PermissionGate permission="field-definition.manage">
                    <Space size={2}>
                      <PermissionButton permission="field-definition.manage" size="small" id={triggerId(`edit-${row.value}`)} aria-label={`编辑${row.label}`} disabled={!sectionReady} onClick={() => editSection(row.value)}>编辑</PermissionButton>
                      <PermissionButton permission="field-definition.manage" size="small" onClick={() => setSectionFilter(row.value)}>查看字段</PermissionButton>
                    </Space>
                  </PermissionGate>
                ),
              },
            ]}
            rows={sectionManagementRows}
            page={1}
            pageSize={sectionManagementRows.length}
            total={sectionManagementRows.length}
            onPageChange={() => undefined}
            pagination={false}
            rowKey="value"
          />
        </div>
        <PermissionGate permission="field-definition.manage">
          {editingSectionValue || addingSection ? (
            <div ref={region} className="ui-form-spaced order-form-section-management__editor">
              <label>
                板块键
                <Input
                  aria-label="板块键"
                  key={`section-key-${editingSectionValue ?? "new"}`}
                  ref={sectionKeyInputRef}
                  defaultValue={sectionDraft.value}
                  disabled={!sectionReady}
                  className="ui-control-width-180"
                  placeholder="按小写字母和下划线填写"
                />
              </label>
              <label>
                板块名称
                <Input
                  aria-label="板块名称"
                  key={`section-label-${editingSectionValue ?? "new"}`}
                  ref={sectionLabelInputRef}
                  defaultValue={sectionDraft.label}
                  disabled={!sectionReady}
                  className="ui-control-width-220"
                />
              </label>
              {layoutEnabled && <>
                <label>每行列数<InputNumber aria-label="每行列数" min={1} max={4} precision={0} disabled={!sectionReady}
                  value={layoutDraft.columns} onChange={(columns) => setLayoutDraft({ ...layoutDraft, columns: columns ?? 2 })} /></label>
                <label>末尾排序<InputNumber aria-label="末尾排序" min={1} precision={0} disabled={!sectionReady} placeholder="原位"
                  value={layoutDraft.position} onChange={(position) => setLayoutDraft({ ...layoutDraft, position })} /></label>
                <Checkbox disabled={!sectionReady} checked={layoutDraft.collapsed}
                  onChange={(e) => setLayoutDraft({ ...layoutDraft, collapsed: e.target.checked })}>默认折叠</Checkbox>
                <Typography.Text type="secondary">仅影响建单补充字段。填写排序后移到表单末尾，数字小的在前。</Typography.Text>
              </>}
              <PermissionButton permission="field-definition.manage" type="primary" htmlType="button" disabled={!sectionReady} loading={sectionSaving} onClick={() => void saveSection()}>保存板块</PermissionButton>
              <PermissionButton permission="field-definition.manage" htmlType="button" onClick={() => { setEditingSectionValue(null); setAddingSection(false); setSectionDraft({ value: "", label: "" }); }}>取消编辑</PermissionButton>
            </div>
          ) : null}
        </PermissionGate>
      </Card>
  );
}
