import { OverlayTitle } from "@/shared/ui/OverlayTitle";
import { ExportOutlined } from "@ant-design/icons";
import { Alert, Checkbox, Drawer, Input, Space, Typography } from "antd";
import { useState } from "react";
import { NamedTemplatePicker } from "../../../shared/forms/NamedTemplatePicker";
import { useSession } from "../../../shared/state/session";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useListViewColumns } from "../../../shared/lib/listColumns";
import { PermissionButton } from "../../../shared/ui";

type Preset = { filename: string; fields: { key: string; label: string }[] };

export function LedgerExportTemplate({ close, pending, download }: {
  close: () => void; pending: boolean; download?: (preset: Preset) => Promise<string | undefined>;
}) {
  const { dataOwnerKey } = useSession();
  const session = useRequestSession(dataOwnerKey);
  const { columns, ready } = useListViewColumns("LEDGER");
  const available = (columns ?? []).filter(col => col.is_visible && col.key !== "actions")
    .sort((a, b) => a.sort_order - b.sort_order).map(({ key, label }) => ({ key, label }));
  const [draft, setDraft] = useState<Preset | null>(null);
  const [error, setError] = useState("");
  const preset = draft ?? { filename: "订单台账", fields: available };
  const { fields } = preset;
  const validate = (value: Preset) => {
    if (!value.filename?.trim() || /[\\/:*?"<>|]/.test(value.filename)) return "请填写有效的文件名前缀";
    if (!Array.isArray(value.fields) || !value.fields.length) return "请至少选择一个导出字段";
    if (new Set(value.fields.map(field => field.key)).size !== value.fields.length) return "导出字段不能重复";
    if (value.fields.some(field => !available.some(item => item.key === field.key))) return "模板包含已隐藏或已失效的列，请重新配置";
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
  return <Drawer title={<OverlayTitle icon={<ExportOutlined />}>自定义导出模板（CSV）</OverlayTitle>} open width={620} onClose={close} closable={!pending}
    maskClosable={!pending} keyboard={!pending} footer={<Space wrap>
      <PermissionButton permission="report.export" disabled={pending || !ready} onClick={() => change(available)}>全选</PermissionButton>
      <PermissionButton permission="report.export" disabled={pending} onClick={() => change([])}>清空选择</PermissionButton>
      {download && <PermissionButton permission="report.export" type="primary" disabled={!ready || pending} loading={pending}
        onClick={async () => {
          const problem = validate(preset);
          if (problem) return setError(problem);
          const token = session.current();
          const failure = await download({ filename: preset.filename.trim(), fields: fields.map(field => ({ key: field.key, label: field.label.trim() })) });
          if (!session.isCurrent(token)) return;
          if (failure) setError(failure);
          else close();
        }}>导出所选列（{fields.length}）</PermissionButton>}
    </Space>}>
    <div className="ui-stack">
      <Typography.Text type="secondary">{download ? "使用当前筛选和台账可见列。文件名自动追加日期，完整回流请用原导出菜单。" : "保存后可在订单台账导出菜单中载入模板。"}</Typography.Text>
      <NamedTemplatePicker kind="导出" validate={validate} value={preset} disabled={pending || !ready}
        apply={value => { setDraft(value); setError(""); }} />
      <Input prefix="文件名前缀" aria-label="文件名前缀" disabled={pending} value={preset.filename}
        maxLength={60} onChange={e => setDraft({ ...preset, filename: e.target.value })} />
      {!ready && <Alert type="info" message="尚未获取台账列配置，请稍后重试。" />}
      {error && <Alert type="error" message={error} />}
      <Space wrap>{available.map(item => <Checkbox key={item.key} disabled={pending}
        checked={fields.some(field => field.key === item.key)}
        onChange={e => change(e.target.checked ? [...fields, item] : fields.filter(field => field.key !== item.key))}>{item.label}</Checkbox>)}</Space>
      {fields.map((field, index) => {
        const original = available.find(item => item.key === field.key)?.label ?? "失效列";
        return <Space key={field.key} wrap>
          <Input disabled={pending} prefix={original} aria-label={original + "导出列名"} maxLength={64} value={field.label}
            onChange={e => change(fields.map(item => item.key === field.key ? { ...item, label: e.target.value } : item))} />
          {[-1, 1].map(delta => <PermissionButton key={delta} permission="report.export"
            disabled={pending || !fields[index + delta]} aria-label={(delta < 0 ? "上移" : "下移") + original}
            onClick={() => move(index, delta)}>{delta < 0 ? "↑" : "↓"}</PermissionButton>)}
        </Space>;
      })}
    </div>
  </Drawer>;
}
