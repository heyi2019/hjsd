import { useFormDraft } from "./useFormDraft";
import { Alert, Input, Space } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createChangeListeners } from "../state/changeListeners";
import { useSession } from "../state/session";
import { ConfirmButton, FormField, PermissionButton, Select } from "../ui";
import { appMessage } from "../ui/appFeedback";
import "./NamedTemplatePicker.css";

const changes = createChangeListeners();

function subscribeTemplates(refresh: () => void) {
  const unsubscribe = changes.subscribe(refresh);
  window.addEventListener("storage", refresh);
  return () => {
    unsubscribe();
    window.removeEventListener("storage", refresh);
  };
}

type Props<T> = {
  onModified?: (modified: boolean) => void;
  kind: "导入" | "导出"; value: T; disabled?: boolean;
  apply: (value: T | null) => void;
  validate: (value: T) => string | undefined;
};

export function NamedTemplatePicker<T>(props: Props<T>) {
  const { dataOwnerKey } = useSession();
  const storageKey = "orders.templates.v1." + props.kind + "." + dataOwnerKey;
  return <TemplateList key={storageKey} {...props} storageKey={storageKey} />;
}

function TemplateList<T>({ storageKey, kind, value, disabled, apply, validate, onModified }: Props<T> & { storageKey: string }) {
  const mobile = useH5Viewport();
  const [name, setName] = useState("");
  const [standard] = useState(() => JSON.stringify(value));
  const [baseline, setBaseline] = useState({ name: "", data: standard });
  const modified = name.trim() !== baseline.name || JSON.stringify(value) !== baseline.data;
  useFormDraft("导入模板", kind === "导入" && modified);
  useLayoutEffect(() => { onModified?.(modified); }, [modified, onModified]);
  const [error, setError] = useState("");
  const raw = useSyncExternalStore(subscribeTemplates, () => {
    try { return localStorage.getItem(storageKey); } catch { return null; }
  });
  const items = useMemo<Array<{ name: string; data: T }> | null>(() => {
    try {
      const saved = JSON.parse(raw ?? "[]");
      return Array.isArray(saved) && saved.every(item => typeof item?.name === "string" && item.data) ? saved : null;
    } catch { return null; }
  }, [raw]);
  if (!items) return <Alert type="error" message="本地模板数据格式异常，已暂停写入以保留原数据。" />;
  const key = name.trim();
  const exists = items.some(item => item.name === key);
  const permission = kind === "导入" ? "order.create" : "order.export";
  const persist = (remove: boolean) => {
    try {
      const message = remove ? undefined : validate(value);
      if (message) return setError(message);
      if (localStorage.getItem(storageKey) !== raw) {
        changes.notify();
        return setError("模板列表已变化，请核对后重试。");
      }
      const next = items.filter(item => item.name !== key);
      if (!remove) next.push({ name: key, data: value });
      localStorage.setItem(storageKey, JSON.stringify(next));
      changes.notify();
      setError("");
      if (remove) setName("");
      setBaseline({ name: remove ? "" : key, data: JSON.stringify(value) });
      appMessage.success(remove ? "模板已删除" : "模板已保存到当前浏览器");
    } catch { setError("模板保存失败，请检查浏览器存储权限。"); }
  };
  const picker = <Select aria-label={"选择" + kind + "模板"} placeholder="载入模板" className={mobile ? "ui-control-width-180" : undefined}
    disabled={disabled} value={exists ? key : undefined} options={items.map(item => ({ value: item.name, label: item.name }))}
    onChange={selected => {
      const item = items.find(entry => entry.name === selected);
      if (!item) return;
      try {
        setName(item.name);
        const message = validate(item.data);
        if (message) return setError(message);
        apply(item.data);
        setBaseline({ name: item.name, data: JSON.stringify(item.data) });
        setError("");
      } catch { setError("模板已失效，请重新配置。"); }
    }} />;
  const templateName = <Input aria-label={kind + "模板名称"} placeholder="模板名称" maxLength={40} value={name} disabled={disabled}
    onChange={e => setName(e.target.value)} />;
  const actions = <>
    {exists ? <ConfirmButton permission={permission} disabled={disabled} title={"覆盖模板「" + key + "」？"}
      onConfirm={async () => persist(false)}>覆盖模板</ConfirmButton>
      : <PermissionButton permission={permission} disabled={disabled || !key} onClick={() => persist(false)}>保存模板</PermissionButton>}
    {exists && <ConfirmButton permission={permission} disabled={disabled} danger title={"删除模板「" + key + "」？"}
      description="只删除当前浏览器保存的模板。" onConfirm={async () => persist(true)}>删除模板</ConfirmButton>}
    <PermissionButton permission={permission} disabled={disabled} onClick={() => { apply(null); setName(""); setBaseline({ name: "", data: standard }); setError(""); }}>恢复标准模板</PermissionButton>
  </>;
  return <>
    {mobile ? <Space wrap>{picker}{templateName}{actions}</Space> : <div className="named-template-picker">
      <div className="form-cols-2">
        <FormField label="已有模板">{picker}</FormField>
        <FormField label="模板名称">{templateName}</FormField>
      </div>
      <Space wrap>{actions}</Space>
    </div>}
    {error && <Alert type="error" message={error} />}
  </>;
}
