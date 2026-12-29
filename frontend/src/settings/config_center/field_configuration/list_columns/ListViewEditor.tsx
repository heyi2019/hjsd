import { HelpHint } from "@/shared/ui/HelpHint";
import { useId, useLayoutEffect, useMemo, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5SettingsIcon } from "@h5/settings/shared/H5SettingsIcon";
import { useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import { Alert, Input, InputNumber } from "antd";
import type { ColumnMark, ListColumnConfig, ListViewSettings } from "../../../../shared/api/types/forms";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { ErrorBanner, PermissionButton, Select } from "../../../../shared/ui";

const keywordScopes = ["LEDGER", "INVENTORY", "CUSTOMER", "COUNTERPARTY", "LEAD"];
const timeScopes = [...keywordScopes, "INSTALLMENT", "CASHFLOW", "RPT_MONTHLY_PNL", "RPT_COMMISSION", "RPT_ORDER_PROFIT", "RPT_PAYROLL_EXPENSES"];
// 全量展示和按游标加载更多的列表不消费页大小。保存其他偏好时保留原有值。
const unpagedScopes = new Set([
  "REBATE_DETAIL", "FUND_POOLS", "USERS", "TEAMS", "GAME_TYPES", "CONFIG_POOLS",
  "ORDER_TYPES", "OPTION_DICTIONARY", "AI_USAGE", "STUDIO_COMPARISON",
]);
const emptyView: ListViewSettings = { widths: {}, marks: {}, keywords: [] };

function invalidMark(rule: ColumnMark) {
  return !rule.value.trim() || ((rule.op === "gt" || rule.op === "lt") && !Number.isFinite(Number(rule.value)));
}

export function ListViewEditor({ scope, saved, columns, positions, disabled, saving, onSave, onReload, triggerId, onEditing, onDirty }: {
  scope: string; saved?: ListViewSettings | null; columns: ListColumnConfig[]; disabled: boolean;
  positions: ReadonlyMap<string, number>;
  onReload: () => Promise<void>;
  saving: boolean; onSave: (view: ListViewSettings) => Promise<boolean>;
  onDirty: (changed: boolean) => void;
  triggerId?: string; onEditing: (editing: boolean) => void;
}) {
  const mobile = useH5Viewport();
  const pageSizeId = useId();
  const colorId = useId();
  const session = useRequestSession(scope);
  const [draft, setDraft] = useState<ListViewSettings>();
  const changed = !!draft && JSON.stringify(draft) !== JSON.stringify(saved ?? emptyView);
  useLayoutEffect(() => { onDirty(changed); }, [changed, onDirty]);
  const [column, setColumn] = useState("");
  const [invalidField, setInvalidField] = useState<string>();
  const [saveError, setSaveError] = useState<NormalizedError | null>(null);
  const key = positions.has(column) ? column : columns[0]?.key;
  const editingDraft = !!draft;
  const columnOptions = useMemo(() => editingDraft
    ? columns.map(item => ({ value: item.key, label: item.label })) : [], [columns, editingDraft]);
  const paginationOnly = columns.length === 0;
  const editable = paginationOnly || !!key;
  const editing = !!draft && editable;
  useLayoutEffect(() => { if (!mobile) onEditing(editing); }, [editing, mobile, onEditing]);
  if (!draft || !editable) return <div><PermissionButton permission="field-definition.manage" id={triggerId}
    className={mobile ? "h5-list-preferences" : undefined}
    icon={mobile && <H5SettingsIcon name="sliders" size={18} />}
    disabled={disabled || !editable} onClick={() => {
    setInvalidField(undefined); setSaveError(null); setDraft(saved ?? emptyView);
  }}>列表偏好{mobile && <H5SettingsIcon name="right" />}</PermissionButton></div>;
  const invalidIndex = invalidField === undefined ? undefined : positions.get(invalidField);
  const mark = draft.marks[key];
  const updateMark = (change?: Partial<ColumnMark>) => {
    const marks = { ...draft.marks };
    if (change) marks[key] = { ...(mark ?? { op: "eq", color: "red", value: "" }), ...change };
    else delete marks[key];
    if (key === invalidField && (!marks[key] || !invalidMark(marks[key]))) setInvalidField(undefined);
    setDraft({ ...draft, marks });
  };
  const save = async () => {
    setSaveError(null);
    for (const [field, rule] of Object.entries(draft.marks)) {
      if (invalidMark(rule)) {
        setInvalidField(field);
        if (positions.has(field)) setColumn(field);
        return;
      }
    }
    setInvalidField(undefined);
    const token = session.current();
    try {
      if (await onSave(draft) && session.isCurrent(token)) setDraft(undefined);
    } catch (cause) {
      if (session.isCurrent(token)) setSaveError(normalizeError(cause));
    }
  };
  return <section className="ui-stack list-view-editor" aria-label="列表偏好">
    {invalidField !== undefined && <Alert type="error"
      message={`请检查「${invalidIndex === undefined ? invalidField : columns[invalidIndex].label}」的标记条件`} />}
    <ErrorBanner error={saveError} retryDisabled={disabled} onRetry={() => { setInvalidField(undefined); setSaveError(null); void onReload(); }} />
    <div className="list-columns__toolbar">
      {!scope.startsWith("RPT_ANALYSIS_") && !unpagedScopes.has(scope) && <label htmlFor={pageSizeId}>{columns.length ? "每页条数" : <HelpHint label="默认每页条数" text="默认每页条数">本专项各页签共用默认条数，未设置时每页显示 10 条。临时切换仅影响当前页签。</HelpHint>}
        <Select id={pageSizeId} aria-label="每页条数" disabled={disabled} allowClear placeholder="原默认值" className="ui-control-width-120"
          value={draft.page_size ?? undefined} options={[10, 20, 50, 100].map((value) => ({ value, label: String(value) }))}
          onChange={(page_size) => setDraft({ ...draft, page_size })} /></label>}
      {timeScopes.includes(scope) && <label>默认时序
        <Select aria-label="默认时序" disabled={disabled} className="ui-control-width-120"
          value={draft.sort_desc === false ? "asc" : "desc"}
          options={[{ value: "desc", label: "最新在前" }, { value: "asc", label: "最旧在前" }]}
          onChange={(sort) => setDraft({ ...draft, sort_desc: sort === "desc" })} /></label>}
      {keywordScopes.includes(scope) && <label>快捷筛选
        <Select aria-label="快捷筛选关键词" mode="tags" className="ui-control-width-260" disabled={disabled}
          placeholder="输入关键词后回车，最多 10 个" value={draft.keywords} maxCount={10}
          onChange={(keywords: string[]) => setDraft({ ...draft, keywords })} /></label>}
    </div>
    {!paginationOnly && <>
    <div className="list-columns__toolbar">
      <label>配置列<Select aria-label="配置列" disabled={disabled} showSearch optionFilterProp="label" className="ui-control-width-180"
        value={key} onChange={setColumn} options={columnOptions} /></label>
      <label>列宽（像素）<InputNumber aria-label="列宽（像素）" disabled={disabled} min={60} max={800} precision={0}
        placeholder="自动" value={draft.widths[key] ?? null} onChange={(width) => {
          const widths = { ...draft.widths };
          if (width == null) delete widths[key];
          else widths[key] = width;
          setDraft({ ...draft, widths });
        }} /></label>
      <label htmlFor={colorId}><HelpHint label="颜色标记" text="颜色标记">按原始字段值匹配，命中后在桌面单元格左侧显示色条。无独立数据的操作列、组合列不适用。</HelpHint><Select id={colorId} aria-label="颜色标记" className="ui-control-width-120" disabled={disabled}
        value={mark?.color ?? "none"} options={["不标记", "红色", "绿色", "橙色", "蓝色"].map((label, index) =>
          ({ value: ["none", "red", "green", "amber", "blue"][index], label }))}
        onChange={(value) => updateMark(value === "none" ? undefined : { color: value as ColumnMark["color"] })} /></label>
      {mark && <>
        <label>标记条件<Select aria-label="标记条件" className="ui-control-width-120" disabled={disabled} value={mark.op}
          options={[{ value: "eq", label: "等于" }, { value: "contains", label: "包含" }, { value: "gt", label: "大于" }, { value: "lt", label: "小于" }]}
          onChange={(op) => updateMark({ op })} /></label>
        <label>标记触发值<Input aria-label="标记触发值" disabled={disabled} className="ui-control-width-180" maxLength={100}
          value={mark.value} onChange={(event) => updateMark({ value: event.target.value })} /></label>
      </>}
    </div>
    </>}
    <div className="list-columns__toolbar">
      <PermissionButton permission="field-definition.manage" type="primary" loading={saving} disabled={disabled} onClick={() => void save()}>保存列表偏好</PermissionButton>
      <PermissionButton permission="field-definition.manage" disabled={disabled} onClick={() => setDraft(undefined)}>取消</PermissionButton>
    </div>
  </section>;
}
