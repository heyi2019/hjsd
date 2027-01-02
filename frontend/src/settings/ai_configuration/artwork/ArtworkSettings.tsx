import { AiModelRow } from "../AiModelRow";
import { OpenAINetworkSettings } from "./OpenAINetworkSettings";
import { PermissionButton } from "@/shared/ui";
import { useH5EditorFocus } from "@h5/shared/hooks/useH5EditorFocus";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useContext, useLayoutEffect, useState } from "react";
import { SettingsListPreviews } from "../../shared/useSettingsListPreview";
import { captureReadScope } from "@/shared/api/client";
import { Alert, Checkbox, Skeleton, Space } from "antd";
import { type ModelConfig } from "@/shared/api/artwork.api";
import { useSession } from "@/shared/state/session";
import { useArtworkConfiguration } from "./useArtworkConfiguration";
import { PendingCalls } from "./PendingCalls";
import { ArtworkDevices } from "./ArtworkDevices";
import { ArtworkModelForm } from "./ArtworkModelForm";
import "./ArtworkSettings.css";

type ModelSettingsProps = { onChanged?: () => void; deepseekModel?: string };
const modelKey = (item: ModelConfig) => "model-" + (item.reference || item.id);

export function ArtworkSettings(props: ModelSettingsProps) {
  const { can, dataOwnerKey } = useSession();
  return <div className="ui-stack" key={dataOwnerKey}>
    {can("artwork.configure") && <OpenAINetworkSettings />}
    {can("artwork.configure") && <Configuration {...props} />}
    {can("artwork.configure") && <PendingCalls />}
  </div>;
}

type ModelPreview = { current: () => boolean; names: string[] };

// 设置页上下文按工作室和权限隔离，只保留展示名。回访消费一次，刷新完成前不提供操作。
function useModelPreview({ settings, pending, error }: ReturnType<typeof useArtworkConfiguration>) {
  const cache = useContext(SettingsListPreviews);
  const [initial] = useState(() => cache?.get("artworkModels") as ModelPreview | undefined);
  useLayoutEffect(() => {
    if (!cache) return;
    if (!settings || pending || error) cache.delete("artworkModels");
    else cache.set("artworkModels", {
      current: captureReadScope(),
      names: (settings.models ?? []).map(item => item.model),
    } satisfies ModelPreview);
  }, [cache, settings, pending, error]);
  return !settings && !error && initial?.current() ? initial.names : undefined;
}

function Configuration({ onChanged, deepseekModel }: ModelSettingsProps) {
  const state = useArtworkConfiguration(onChanged);
  const preview = useModelPreview(state);
  const {
    settings, setSettings, devices, mode, setMode, editing, setEditing, changing, testing, setTesting,
    setCode, message, setMessage, pending, error, toggleModel, update
  } = state;
  const { mobile, editorRef: editor, focusEditor } = useH5EditorFocus<HTMLDivElement>();
  const {
    triggerId
  } = useInlineEditorFocus(mobile, !editing ? null : editing === "new" ? "create" : modelKey(editing), pending, editor);
  return <div className="ui-stack">
    {settings?.models?.map(item => <AiModelRow key={item.id} mobile={mobile}
      provider={settings.providers[item.endpoint]}
      model={<>{item.model}{item.image_model && " · 背景 " + item.image_model}
        {item.device_id && " · " + devices.find(device => device.id === item.device_id)?.name}</>}
      status={!item.enabled ? "已停用" : item.id === settings.default_id ? "作图与描述默认" : "已配置"}
      edit={<PermissionButton permission="artwork.configure" id={triggerId(modelKey(item))} disabled={pending || !!editing || !item.enabled}
        onClick={() => { setEditing(item); setMode(item.mode); setMessage(""); focusEditor(); }}>编辑</PermissionButton>}
      test={<PermissionButton permission="artwork.configure" disabled={pending || !!editing || !item.enabled}
        loading={pending && testing === item.id} onClick={() => update("tests", {}, item)}>测试连接</PermissionButton>}
      testPermission="artwork.configure"
      helpLabel={item.model + " 测试连接"}
      help="测试连接会调用所选模型，可能产生费用。"
      toggle={item.id !== settings.default_id && <PermissionButton permission="artwork.configure"
        loading={pending && changing === item.id} disabled={pending || !!editing}
        onClick={() => toggleModel(item)}>{item.enabled ? "停用" : "恢复"}</PermissionButton>}
    />)}
    {message && <Alert message={[settings?.models?.find(item => item.id === testing)?.model, message].filter(Boolean).join(" · ")} />}
    {!settings && !error && (preview
      ? <div className="ui-stack" role="status" aria-label="上次模型列表">
        <span className="muted">上次配置 · 只读预览{!preview.length && " · 暂无模型"}</span>
        {preview.map((name, index) => <span className="ai-model-row" key={index}>{name}</span>)}
      </div>
      : <div role="status" aria-label="正在加载模型列表"><Skeleton active title={false} paragraph={{ rows: 2 }} /></div>)}
    {settings && !editing && <Space wrap>
      <PermissionButton permission="artwork.configure" id={triggerId("create")} disabled={pending}
        onClick={() => { setEditing("new"); setMessage(""); focusEditor(); }}>新增模型</PermissionButton>
    </Space>}
    {editing && <div ref={editor} tabIndex={mobile ? -1 : undefined} className="ui-stack ai-model-editor">
    {!mobile && <strong>{editing === "new" ? "新增模型" : "编辑模型"}</strong>}
    {editing === "new" && <Checkbox checked={mode === "LOCAL"} disabled={pending}
      onChange={event => { setMode(event.target.checked ? "LOCAL" : "CLOUD"); setMessage(""); setCode(""); }}>
      使用本地电脑执行
    </Checkbox>}
    {mode === "LOCAL" && <ArtworkDevices {...state} mobile={mobile} />}
    {settings && <ArtworkModelForm key={mode} mode={mode} mobile={mobile} devices={devices}
      settings={deepseekModel ? { ...settings, deepseek_model: deepseekModel } : settings}
      onRefresh={value => { setSettings(value); onChanged?.(); }}
      existing={editing === "new" ? undefined : editing}
      onCancel={() => { setEditing(undefined); setMode("CLOUD"); setCode(""); }}
      onSaved={value => { setSettings(value); setTesting(undefined); setEditing(undefined); setMode("CLOUD"); setCode(""); onChanged?.(); setMessage("保存成功"); }} />}
    </div>}
    {error && <Alert type="error" message={error.message} />}
  </div>;
}
