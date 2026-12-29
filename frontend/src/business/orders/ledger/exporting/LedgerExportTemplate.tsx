import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { HelpHint } from "@/shared/ui/HelpHint";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { ArrowDownOutlined, ArrowUpOutlined, ExportOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Alert, Checkbox, Drawer, Input, Space } from "antd";
import { useMemo, useRef, useState } from "react";
import { NamedTemplatePicker } from "@/shared/forms/NamedTemplatePicker";
import { useSession } from "@/shared/state/session";
import { useModalErrorScroll } from "@/shared/hooks/useModalErrorScroll";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { FormField, PermissionButton } from "@/shared/ui";
import "./LedgerExportTemplate.css";

type Preset = { filename: string; fields: { key: string; label: string }[] };

export function LedgerExportTemplate({ onClose, pending, download }: {
  onClose: () => void; pending: boolean; download?: (preset: Preset) => Promise<string | undefined>;
}) {
  const { dataOwnerKey } = useSession();
  const mobile = useH5Viewport();
  const editor = useRef<HTMLDivElement>(null);
  const session = useRequestSession(dataOwnerKey);
  const { columns: ledgerColumns, ready } = useListViewColumns("LEDGER");
  const { available, labelsByKey } = useMemo(() => {
    const available = (ledgerColumns ?? []).filter(col => col.is_visible && col.key !== "actions")
      .sort((a, b) => a.sort_order - b.sort_order).map(({ key, label }) => ({ key, label }));
    const labelsByKey = new Map<string, string>();
    for (const { key, label } of available) {
      if (!labelsByKey.has(key)) labelsByKey.set(key, label);
    }
    return { available, labelsByKey };
  }, [ledgerColumns]);
  const [modified, setModified] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [draft, setDraft] = useState<Preset | null>(null);
  const [error, setError] = useState("");
  const errorRef = useModalErrorScroll({ message: error });
  const preset = draft ?? { filename: "订单台账", fields: available };
  const { fields } = preset;
  const selectedKeys = new Set(fields.map(field => field.key));
  const validate = (value: Preset) => {
    if (!value.filename?.trim() || /[\\/:*?"<>|]/.test(value.filename)) return "请填写有效的文件名前缀";
    if (!Array.isArray(value.fields) || !value.fields.length) return "请至少选择一个导出字段";
    if (new Set(value.fields.map(field => field.key)).size !== value.fields.length) return "导出字段不能重复";
    if (value.fields.some(field => !labelsByKey.has(field.key))) return "模板包含已隐藏或已失效的列，请重新配置";
    const labels = value.fields.map(field => field.label.trim());
    if (labels.some(label => Array.from(label).length > 128 || /[\p{C}\p{Zl}\p{Zp}]|[^\S ]/u.test(label))) return "导出列名过长或含不可显示字符";
    if (new Set(labels).size !== labels.length || labels.some(label => !label || /^[=+@-]/.test(label))) return "列名不能为空、重复或以公式符号开头";
  };
  const change = (next: Preset["fields"]) => { setDraft({ ...preset, fields: next }); setError(""); };
  const move = (index: number, delta: number) => {
    const next = [...fields];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    change(next);
  };
  const filename = <Input prefix={mobile ? "文件名前缀" : undefined} aria-label="文件名前缀" disabled={pending} value={preset.filename}
    maxLength={60} onChange={e => { setDraft({ ...preset, filename: e.target.value }); setError(""); }} />;
  const columnEditors = fields.map((field, index) => {
    const original = labelsByKey.get(field.key) ?? "失效列";
    const input = <Input disabled={pending} prefix={mobile ? original : undefined} aria-label={original + "导出列名"} maxLength={64} value={field.label}
      onChange={e => change(fields.map(item => item.key === field.key ? { ...item, label: e.target.value } : item))} />;
    const arrows = [-1, 1].map(delta => <PermissionButton key={delta} permission="order.export"
      disabled={pending || !fields[index + delta]} aria-label={(delta < 0 ? "上移" : "下移") + original}
      onClick={() => move(index, delta)}>{mobile ? (delta < 0 ? "↑" : "↓") : (delta < 0 ? <ArrowUpOutlined /> : <ArrowDownOutlined />)}</PermissionButton>);
    return mobile ? <Space key={field.key} wrap>{input}{arrows}</Space> :
      <div key={field.key} className="ledger-export__row"><span>{original}</span>{input}<Space>{arrows}</Space></div>;
  });
  return <>
    <ConfirmDialog open={confirmClose} title="放弃导出模板修改？" description="尚未保存的模板名称、文件名前缀和字段设置将丢失。"
      danger okText="放弃修改" cancelText="继续编辑" onCancel={() => setConfirmClose(false)} onConfirm={async () => onClose()} />
    <Drawer title={<OverlayTitle icon={<ExportOutlined />}><HelpHint label="自定义导出模板" text="自定义导出模板（CSV）">{download ? "使用当前筛选和台账可见列。文件名自动追加日期，完整回流请用原导出菜单。" : "保存后可在订单台账导出菜单中载入模板。"}</HelpHint></OverlayTitle>} open width={620} onClose={() => modified && !download ? setConfirmClose(true) : onClose()} closable={!pending}
    rootClassName={mobile ? undefined : "desktop-center ledger-export ledger-export-design"}
    afterOpenChange={open => {
      if (open && !mobile && document.activeElement === editor.current?.closest(".ant-drawer")) {
        editor.current?.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus();
      }
    }}
    maskClosable={!pending} keyboard={!pending} footer={<Space wrap>
      <PermissionButton permission="order.export" disabled={pending || !ready} onClick={() => change(available)}>全选</PermissionButton>
      <PermissionButton permission="order.export" disabled={pending} onClick={() => change([])}>清空选择</PermissionButton>
      {download && <PermissionButton permission="order.export" type="primary" disabled={!ready || pending} loading={pending}
        onClick={async () => {
          const problem = validate(preset);
          if (problem) return setError(problem);
          const token = session.current();
          const failure = await download({ filename: preset.filename.trim(), fields: fields.map(field => ({ key: field.key, label: field.label.trim() })) });
          if (!session.isCurrent(token)) return;
          if (failure) setError(failure);
          else onClose();
        }}>导出所选列（{fields.length}）</PermissionButton>}
    </Space>}>
    <div className="ui-stack" ref={editor}>
      {!mobile && <h2 className="ui-card-heading">模板设置</h2>}
      <NamedTemplatePicker key={String(ready)} kind="导出" onModified={download ? undefined : setModified} validate={validate} value={preset} disabled={pending || !ready}
        apply={value => { setDraft(value); setError(""); }} />
      {mobile ? filename : <FormField label="文件名前缀">{filename}</FormField>}
      {!ready && <Alert type="info" message="尚未获取台账列配置，请稍后重试。" />}
      {error && <Alert ref={errorRef} type="error" message={error} />}
      {mobile && <span role="status">已选 {fields.length} / {available.length} 个导出字段</span>}
      {!mobile && <h2 className="ui-card-heading">导出字段 <small>已选 {fields.length} / {available.length}</small></h2>}
      <Space className={mobile ? undefined : "ledger-export__fields"} wrap>{available.map(item => <Checkbox key={item.key} disabled={pending}
        checked={selectedKeys.has(item.key)}
        onChange={e => change(e.target.checked ? [...fields, item] : fields.filter(field => field.key !== item.key))}>{item.label}</Checkbox>)}</Space>
      {mobile ? columnEditors : fields.length > 0 && <section className="ledger-export__columns">
        <div className="ledger-export__row ledger-export__header"><span>系统字段</span><span>导出列名</span><span>调整顺序</span></div>
        {columnEditors}
      </section>}
    </div>
  </Drawer></>;
}
