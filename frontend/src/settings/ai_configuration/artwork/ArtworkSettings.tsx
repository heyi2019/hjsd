import { AiModelRow } from "../AiModelRow";
import { OpenAINetworkSettings } from "./OpenAINetworkSettings";
import { isAxiosError } from "axios";
import { DataTable, HelpHint, PermissionButton, Select } from "@/shared/ui";
import { useH5EditorFocus } from "@h5/shared/hooks/useH5EditorFocus";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { Alert, Checkbox, Input, Space } from "antd";
import { artworkSettings as request, type Connection, type Device, type ModelConfig, type Settings, type Usage } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useSession } from "@/shared/state/session";
import "./ArtworkSettings.css";

type ModelSettingsProps = { onChanged?: () => void; deepseekModel?: string };
const modelKey = (item: ModelConfig) => "model-" + (item.reference || item.id);

function modelField(mobile: boolean, label: string, control: ReactNode, help?: string) {
  return <label className={mobile ? "h5-settings-field" : "ai-model-field"}>{help ? <HelpHint label={label} text={label}>{help}</HelpHint> : <span>{label}</span>}{control}</label>;
}

export function ArtworkSettings(props: ModelSettingsProps) {
  const { can, dataOwnerKey } = useSession();
  return <div className="ui-stack" key={dataOwnerKey}>
    {can("artwork.configure") && <OpenAINetworkSettings />}
    {can("artwork.configure") && <Configuration {...props} />}
    {can("artwork.configure") && <PendingCalls />}
  </div>;
}

function Configuration({ onChanged, deepseekModel }: ModelSettingsProps) {
  const [settings, setSettings] = useState<Settings>();
  const [devices, setDevices] = useState<Device[]>([]);
  const [mode, setMode] = useState<ModelConfig["mode"]>("CLOUD");
  const [editing, setEditing] = useState<ModelConfig | "new">();
  const [changing, setChanging] = useState<number>();
  const [testing, setTesting] = useState<number>();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const session = useRequestSession("config");
  const cancelWait = useRef<(() => void) | null>(null);
  const { run, pending, error } = useAsyncAction();
  const { mobile, editorRef: editor, focusEditor } = useH5EditorFocus<HTMLDivElement>();
  const { triggerId } = useInlineEditorFocus(mobile, !editing ? null : editing === "new" ? "create" : modelKey(editing), pending, editor);

  function load() {
    const token = session.start();
    void run(async () => {
      const [config, list] = await Promise.all([request<Settings>("configuration"), request<Device[]>("devices")]);
      if (!session.isCurrent(token)) return;
      setSettings(config);
      setMode("CLOUD");
      setDevices(list);
    });
  }
  useEffect(() => {
    let live = true;
    queueMicrotask(() => { if (live) load(); });
    return () => {
      live = false;
      cancelWait.current?.();
    };
  }, [session, run]);

  function toggleModel(item: ModelConfig) {
    if (pending || editing) return;
    const token = session.start();
    void run(async () => {
      setMessage("");
      setTesting(undefined);
      setChanging(item.id);
      const next = await request<Settings>("models/" + item.id + "/status", { enabled: !item.enabled }, "PUT");
      if (!session.isCurrent(token)) return;
      setSettings(next);
      onChanged?.();
      setMessage(item.model + (item.enabled ? " 已停用" : " 已恢复"));
    });
  }

  function refreshDevices() {
    if (pending) return;
    const token = session.start();
    void run(async () => {
      const list = await request<Device[]>("devices");
      if (session.isCurrent(token)) setDevices(list);
    });
  }

  function update(path: string, data: object, model?: ModelConfig) {
    const token = session.start();
    void run(async () => {
      setMessage("");
      setCode("");
      setChanging(undefined);
      setTesting(model?.id);
      const result = await request<{ code?: string; id?: number }>(model ? "tests?config_id=" + model.id : path, data);
      if (!session.isCurrent(token)) return;
      if (path === "tests") {
        for (let n = 0; n < 60; n++) {
          await new Promise<void>(resolve => {
            const timer = window.setTimeout(resolve, 2000);
            cancelWait.current = () => { window.clearTimeout(timer); resolve(); };
          });
          cancelWait.current = null;
          if (!session.isCurrent(token)) return;
          const check = await request<Connection>("tests/" + result.id);
          if (!session.isCurrent(token)) return;
          if (check.status === "FAILED" || check.status === "SUCCEEDED") {
            setMessage(check.error || check.result.summary || "测试已结束"); return;
          }
        }
        setMessage("尚未收到执行端结果，请检查服务状态"); return;
      }
      if (result.code) setCode(result.code);
      const list = await request<Device[]>("devices");
      if (session.isCurrent(token)) { setDevices(list); onChanged?.(); }
    });
  }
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
    {!editing && <Space wrap>
      <PermissionButton permission="artwork.configure" id={triggerId("create")} disabled={!settings || pending}
        onClick={() => { setEditing("new"); setMessage(""); focusEditor(); }}>新增模型</PermissionButton>
    </Space>}
    {editing && <div ref={editor} tabIndex={mobile ? -1 : undefined} className="ui-stack ai-model-editor">
    {!mobile && <strong>{editing === "new" ? "新增模型" : "编辑模型"}</strong>}
    {editing === "new" && <Checkbox checked={mode === "LOCAL"} disabled={pending}
      onChange={event => { setMode(event.target.checked ? "LOCAL" : "CLOUD"); setMessage(""); setCode(""); }}>
      使用本地电脑执行
    </Checkbox>}
    {mode === "LOCAL" && <>
      <Space wrap>
        <strong>执行电脑</strong>
        <PermissionButton permission="artwork.configure" loading={pending} onClick={refreshDevices}>刷新设备</PermissionButton>
      </Space>
      {devices.map(device => <Space wrap={!mobile} key={device.id}>{device.name} · {device.online ? "在线" : device.paired ? "离线" : "待配对"}
        <PermissionButton permission="artwork.configure" disabled={pending} onClick={() => update("devices/" + device.id + "/revoke", {})}>撤销授权</PermissionButton></Space>)}
      {modelField(mobile, "电脑名称", <Input placeholder="电脑名称" value={name} onChange={e => setName(e.target.value)} />)}
      <PermissionButton permission="artwork.configure" loading={pending} disabled={!name.trim()} onClick={() => update("devices", { name })}>生成配对码</PermissionButton>
      {code && <Alert message="十分钟内在执行电脑上输入配对码" description={code} />}
    </>}
    {settings && <ConfigForm key={mode} mode={mode} mobile={mobile} devices={devices}
      settings={deepseekModel ? { ...settings, deepseek_model: deepseekModel } : settings}
      onRefresh={value => { setSettings(value); onChanged?.(); }}
      existing={editing === "new" ? undefined : editing}
      onCancel={() => { setEditing(undefined); setMode("CLOUD"); setCode(""); }}
      onSaved={value => { setSettings(value); setTesting(undefined); setEditing(undefined); setMode("CLOUD"); setCode(""); onChanged?.(); setMessage("保存成功"); }} />}
    </div>}
    {error && <Alert type="error" message={error.message} />}
  </div>;
}

function ConfigForm({ settings, mode, devices, mobile, onSaved, existing, onCancel, onRefresh }: {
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
  const [endpoint, setEndpoint] = useState(existing?.endpoint ?? Object.keys(settings.providers).find(url => settings.providers[url] === "OpenAI") ?? Object.keys(settings.providers)[0]);
  const [model, setModel] = useState(existing?.model ?? "");
  const [image, setImage] = useState(existing?.image_model ?? "");
  const [key, setKey] = useState("");
  const deepseek = settings.providers[endpoint] === "DeepSeek";
  const textOnly = deepseek && model === "deepseek-v4-pro";
  const [device, setDevice] = useState(existing?.device_id);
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

export function ArtworkUsage() {
  type UsagePage = {items: Usage[]; unknown: number; totals: Record<string, string>};
  const mobile = useH5Viewport();
  const [rows, setRows] = useState<UsagePage>();
  const session = useRequestSession("usage");
  const action = useAsyncAction();
  const kind = (r: Usage) => r.kind === "TEST" ? "连接测试" : r.kind === "LEARN" ? "样图学习" : r.kind === "DESCRIBE" ? "AI描述" : "作图";
  const cost = (r: Usage) => r.usage.cost ? r.usage.source + " " + r.usage.cost + " " + r.usage.currency : "费用未知";
  return <div className="ui-stack ai-model-usage">
    <PermissionButton permission="artwork.usage.read" loading={action.pending} onClick={() => void action.run(async () => {
      const token = session.start();
      const result = await request<UsagePage>("usage");
      if (session.isCurrent(token)) setRows(result);
    })}>查看最近 50 次调用</PermissionButton>
    {action.error && <Alert type="error" message={action.error.message} />}
    {rows && <div className="ai-model-usage__summary">共 {rows.items.length} 次 · {rows.unknown} 次费用未知
      {Object.entries(rows.totals).map(([group, value]) => <span key={group}> · {group} {value}</span>)}</div>}
    {mobile ? rows?.items.map((r, i) => <div key={i}>#{r.job_id} · {kind(r)} · {r.mode === "LOCAL" ? "本地" : "云端"} · {r.model} · {r.usage.total_tokens ?? "未知"} tokens · {cost(r)}</div>)
      : rows && <DataTable ariaLabel="作图与描述调用记录" rowKey="index" rows={rows.items.map((row, index) => ({ ...row, index }))}
        loading={action.pending} pagination={false}
        emptyText="暂无作图与描述调用记录" columns={[
          { title: "任务", key: "job", render: (_, row) => "#" + row.job_id },
          { title: "用途", key: "kind", render: (_, row) => kind(row) },
          { title: "执行方式", key: "mode", render: (_, row) => row.mode === "LOCAL" ? "本地" : "云端" },
          { title: "模型", key: "model", dataIndex: "model" },
          { title: "Token", key: "tokens", align: "right", render: (_, row) => row.usage.total_tokens?.toLocaleString("zh-CN") ?? "未知" },
          { title: "费用", key: "cost", align: "right", render: (_, row) => cost(row) },
        ]} />}
  </div>;
}

interface PendingJob {
  id: number; revision: number; error: string; calls: { id: number; model: string; status: string; created: string }[];
}

function PendingCalls() {
  const mobile = useH5Viewport();
  const [rows, setRows] = useState<PendingJob[]>();
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const action = useAsyncAction();
  const session = useRequestSession("reconcile");
  function check(row?: PendingJob) {
    void action.run(async () => {
      const token = session.start();
      if (row) {
        await request("jobs/" + row.id + "/reconcile", { expected_revision: row.revision, reason: reasons[row.id] });
        if (!session.isCurrent(token)) return;
      }
      const list = await request<PendingJob[]>("calls/pending");
      if (session.isCurrent(token)) setRows(list);
    });
  }
  return <div className="ui-stack ai-model-pending">
    <PermissionButton permission="artwork.configure" loading={action.pending} onClick={() => check()}>核对中断的模型调用</PermissionButton>
    {action.error && <Alert type="error" message={action.error.message} />}
    {rows?.length === 0 && <span>暂无待核对记录</span>}
    {rows?.map(row => <div key={row.id} className="ui-stack">
      <strong>任务 #{row.id} · {row.error}</strong>
      {row.calls.map(call => <div key={call.id}>{call.model} · {call.created} · {call.status}</div>)}
      {modelField(mobile, "核对依据", <Input placeholder="请核实服务商账单和执行结果，填写核对依据" value={reasons[row.id] ?? ""}
        onChange={event => setReasons({ ...reasons, [row.id]: event.target.value })} />)}
      <PermissionButton permission="artwork.configure" loading={action.pending} disabled={(reasons[row.id]?.trim().length ?? 0) < 2}
        onClick={() => check(row)}>确认未执行，允许手动重试</PermissionButton>
    </div>)}
  </div>;
}
