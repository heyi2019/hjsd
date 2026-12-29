import { useAiDraft } from "../AiDraftGuard";
import { isAxiosError } from "axios";
import { HelpHint, PermissionButton, Select } from "@/shared/ui";
import { useState } from "react";
import { Alert, Checkbox, Input, Space } from "antd";
import { artworkSettings as request, type Device, type ModelConfig, type Settings } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { modelField } from "./modelField";

export function ArtworkModelForm({ settings, mode, devices, mobile, onSaved, existing, onCancel, onRefresh }: {
  mobile: boolean;
  existing?: ModelConfig; onCancel: () => void; onRefresh: (value: Settings) => void;
  settings: Settings; mode: ModelConfig["mode"]; devices: Device[]; onSaved: (value: Settings) => void;
}) {
  const latest = existing && settings.models.find(item => existing.reference
    ? item.reference === existing.reference : item.id === existing.id);
  const unavailable = !!existing && !latest?.enabled;
  const [reviewedId, setReviewedId] = useState(existing?.id);
  const [refreshed, setRefreshed] = useState(false);
  const review = !!latest && latest.id !== reviewedId;
  const isDefault = !settings.default_id || latest?.id === settings.default_id;
  const [activate, setActivate] = useState(isDefault);
  const [initialEndpoint] = useState(() => existing?.endpoint ?? Object.keys(settings.providers).find(url => settings.providers[url] === "OpenAI") ?? Object.keys(settings.providers)[0]);
  const [endpoint, setEndpoint] = useState(initialEndpoint);
  const [model, setModel] = useState(existing?.model ?? "");
  const [image, setImage] = useState(existing?.image_model ?? "");
  const [key, setKey] = useState("");
  const deepseek = settings.providers[endpoint] === "DeepSeek";
  const textOnly = deepseek && model === "deepseek-v4-pro";
  const [device, setDevice] = useState(existing?.device_id);
  useAiDraft("作图模型", !!key || endpoint !== initialEndpoint || model !== (existing?.model ?? "") ||
    image !== (existing?.image_model ?? "") || device !== existing?.device_id || activate !== isDefault ||
    (!existing && mode === "LOCAL"));
  const session = useRequestSession(mode);
  const action = useAsyncAction();
  const fields = <>
    {modelField(mobile, "服务商", <Select disabled={!!existing || action.pending} aria-label="服务商" value={endpoint}
      onChange={v => { setKey(""); setImage(""); setModel(""); setEndpoint(v); }} options={
        Object.entries(settings.providers).map(([value, label]) => {
          const needsKey = label === "DeepSeek" && !settings.deepseek_model && mode === "CLOUD" && !existing;
          return { value, label: needsKey ? "DeepSeek（请先编辑列表中的 DeepSeek）" : label, disabled: needsKey };
        })} />)}
    {mobile ? <small>{endpoint}</small> : <div className="ai-model-field"><span>接口地址</span><span>{endpoint}</span></div>}
    {deepseek ? modelField(mobile, "DeepSeek 模型", <Select aria-label="DeepSeek 模型" placeholder="请选择模型" disabled={action.pending} value={model || undefined}
      options={["deepseek-flash", "deepseek-v4-pro"].map(value => ({ value, label: value,
        disabled: (mode === "CLOUD" && value === settings.deepseek_model && existing?.model !== value)
          || (value === "deepseek-v4-pro" && latest?.id === settings.default_id && !!latest) }))}
      onChange={setModel} />) : <>
      {modelField(mobile, "视觉模型", <Input disabled={action.pending} placeholder="视觉模型名称" value={model} onChange={e => setModel(e.target.value)} />)}
      {modelField(mobile, "背景生图模型", <Input disabled={action.pending} placeholder="背景生图模型（选填）" value={image} onChange={e => setImage(e.target.value)} />)}
    </>}
    {mode === "LOCAL" ? <>
      {modelField(mobile, "执行电脑", <Select placeholder="选择已配对电脑" value={device} onChange={setDevice} options={devices.filter(d => d.paired).map(d => ({ value: d.id, label: d.name }))} />, "本地密钥由执行电脑保管。")}
    </> : modelField(mobile, "接口密钥", <Input.Password disabled={action.pending} autoComplete="new-password" value={key} onChange={e => setKey(e.target.value)}
      placeholder={(deepseek && settings.deepseek_model) || settings.models?.some(item => item.enabled && item.endpoint === endpoint && item.has_api_key) ? "留空复用该服务商的密钥" : "请输入 API Key"} />)}
  </>;
  const save = () => void action.run(async () => {
    const token = session.start();
    try {
      const result = await request<Settings>("configuration", { mode, endpoint, expected_revision: settings.revision,
        model, activate: !textOnly && (isDefault || activate), edit_id: latest?.id, image_model: image, device_id: device, api_key: key || undefined }, "PUT");
      if (session.isCurrent(token)) onSaved(result);
    } catch (cause) {
      if (!session.isCurrent(token)) return;
      if (!isAxiosError(cause) || cause.response?.status !== 409) throw cause;
      const next = await request<Settings>("configuration");
      if (!session.isCurrent(token)) return;
      if (next.default_id !== settings.default_id) setActivate(false);
      setRefreshed(true);
      onRefresh(next);
    }
  });
  const saveButton = <PermissionButton permission="artwork.configure" type="primary" loading={action.pending}
    disabled={!model.trim() || review || unavailable} onClick={save}>保存模型</PermissionButton>;
  const cancel = <PermissionButton permission="artwork.configure" disabled={action.pending} onClick={onCancel}>取消</PermissionButton>;
  return <div className="ui-stack ai-model-form">
    {unavailable ? <Alert type="warning" message="该模型已停用或无法使用。请取消编辑并检查模型列表。" />
      : review ? <Alert type="warning" message="该模型已被修改，请核对最新配置"
        description={<div className="ui-stack">
          <span>最新模型 {latest.model} · 背景 {latest.image_model || "未配置"} · {latest.id === settings.default_id ? "默认模型" : "非默认模型"}</span>
          <span>保留草稿后仍需手动保存。密钥留空会沿用最新密钥。</span>
          <Space wrap>
            <PermissionButton permission="artwork.configure" onClick={() => {
              setModel(latest.model); setImage(latest.image_model); setDevice(latest.device_id);
              setKey(""); setActivate(isDefault); setReviewedId(latest.id); setRefreshed(false);
            }}>采用最新配置</PermissionButton>
            <PermissionButton permission="artwork.configure" onClick={() => setReviewedId(latest.id)}>保留我的草稿</PermissionButton>
          </Space>
        </div>} />
      : refreshed && <Alert type="info" message="模型列表已刷新，草稿已保留。请核对后再保存。" />}
    {mobile ? fields : <div className="form-cols-2 ai-model-fields">{fields}</div>}
    {textOnly ? <span><HelpHint label="纯文本模型" text="纯文本模型">纯文本模型可用于获客分析和找号。</HelpHint></span> : <Checkbox checked={isDefault || activate} disabled={isDefault || action.pending} onChange={e => setActivate(e.target.checked)}>设为作图和描述默认模型</Checkbox>}
    <small>编辑会同步更新使用该模型的功能，历史任务保留原配置。请先确认图片可外发。</small>
    {action.error && <Alert type="error" message={action.error.message} />}
    {mobile ? <>{saveButton}{cancel}</> : <Space wrap>{cancel}{saveButton}</Space>}
  </div>;
}
