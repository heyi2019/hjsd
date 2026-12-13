import { PermissionButton, Select } from "@/shared/ui";
import { useEffect, useState } from "react";
import { Alert, Input, Space } from "antd";
import { artworkSettings as request, type Connection, type Device, type ModelConfig, type Settings, type Usage } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useSession } from "@/shared/state/session";

export function ArtworkSettings() {
  const { can, dataOwnerKey } = useSession();
  return <div className="ui-stack" key={dataOwnerKey}>
    {can("artwork.configure") && <Configuration />}
    {can("artwork.configure") && <PendingCalls />}
    {can("artwork.usage.read") && <Meter />}
  </div>;
}

function Configuration() {
  const [settings, setSettings] = useState<Settings>();
  const [devices, setDevices] = useState<Device[]>([]);
  const [mode, setMode] = useState<ModelConfig["mode"]>("CLOUD");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const session = useRequestSession("config");
  const { run, pending, error } = useAsyncAction();

  function load() {
    const token = session.start();
    void run(async () => {
      const [config, list] = await Promise.all([request<Settings>("configuration"), request<Device[]>("devices")]);
      if (!session.isCurrent(token)) return;
      setSettings(config);
      setMode(config.mode);
      setDevices(list);
    });
  }
  useEffect(() => {
    let live = true;
    queueMicrotask(() => { if (live) load(); });
    return () => { live = false; };
  }, [session, run]);

  function update(path: string, data: object) {
    const token = session.start();
    void run(async () => {
      setMessage("");
      setCode("");
      const result = await request<{ code?: string; id?: number }>(path, data);
      if (!session.isCurrent(token)) return;
      if (path === "tests") {
        for (let n = 0; n < 60; n++) {
          await new Promise(resolve => setTimeout(resolve, 2000));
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
      if (session.isCurrent(token)) setDevices(list);
    });
  }
  return <div className="ui-stack">
    <Space wrap><strong>执行方式</strong>
      <Select value={mode} disabled={pending} onChange={value => { setMode(value); setMessage(""); }} options={[
        { label: "云端服务器", value: "CLOUD" }, { label: "本地电脑", value: "LOCAL" },
      ]} />
      <PermissionButton permission="artwork.configure" disabled={pending} onClick={load}>刷新配置与设备</PermissionButton>
    </Space>
    {settings && <ConfigForm key={mode + settings.revision} mode={mode} devices={devices} settings={settings}
      onSaved={value => { setSettings(value); setMessage("保存成功"); }} />}
    <PermissionButton permission="artwork.configure" disabled={!settings?.revision || settings.mode !== mode} loading={pending} onClick={() => update("tests", {})}>测试已保存的连接</PermissionButton>
    {message && <Alert message={message} />}
    {mode === "LOCAL" && <>
      <h3>执行电脑</h3>
      {devices.map(device => <Space key={device.id}>{device.name} · {device.online ? "在线" : device.paired ? "离线" : "待配对"}
        <PermissionButton permission="artwork.configure" disabled={pending} onClick={() => update("devices/" + device.id + "/revoke", {})}>撤销授权</PermissionButton></Space>)}
      <Input placeholder="电脑名称" value={name} onChange={e => setName(e.target.value)} />
      <PermissionButton permission="artwork.configure" loading={pending} disabled={!name.trim()} onClick={() => update("devices", { name })}>生成配对码</PermissionButton>
      {code && <Alert message="十分钟内在执行电脑上输入配对码" description={code} />}
    </>}
    {error && <Alert type="error" message={error.message} />}
  </div>;
}

function ConfigForm({ settings, mode, devices, onSaved }: {
  settings: Settings; mode: ModelConfig["mode"]; devices: Device[]; onSaved: (value: Settings) => void;
}) {
  const existing = settings[mode];
  const [endpoint, setEndpoint] = useState(existing?.endpoint ?? Object.keys(settings.providers)[0]);
  const [model, setModel] = useState(existing?.model ?? "");
  const [image, setImage] = useState(existing?.image_model ?? "");
  const [key, setKey] = useState("");
  const [device, setDevice] = useState(existing?.device_id);
  const session = useRequestSession(mode);
  const action = useAsyncAction();
  return <div className="ui-stack">
    <Select aria-label="服务商" value={endpoint} onChange={v => { setKey(""); setEndpoint(v); }} options={
      Object.entries(settings.providers).map(([value, label]) => ({ value, label }))} />
    <small>{endpoint}</small>
    <Input placeholder="视觉模型名称" value={model} onChange={e => setModel(e.target.value)} />
    <Input placeholder="背景生图模型（选填）" value={image} onChange={e => setImage(e.target.value)} />
    {mode === "LOCAL" ? <>
      <Select placeholder="选择已配对电脑" value={device} onChange={setDevice} options={devices.filter(d => d.paired).map(d => ({ value: d.id, label: d.name }))} />
      <small>本地密钥由执行电脑保管。</small>
    </> : <Input.Password autoComplete="new-password" value={key} onChange={e => setKey(e.target.value)}
      placeholder={existing?.has_api_key && existing.endpoint === endpoint ? "已配置密钥，留空保留" : "请输入 API Key"} />}
    <small>保存并启用后，待配置的学习样图将发给所选模型。请先确认图片可外发。</small>
    {action.error && <Alert type="error" message={action.error.message} />}
    <PermissionButton permission="artwork.configure" type="primary" loading={action.pending} disabled={!model.trim()} onClick={() => void action.run(async () => {
      const token = session.start();
      const result = await request<Settings>("configuration", { mode, endpoint, expected_revision: settings.revision,
        model, image_model: image, device_id: device, api_key: key || undefined }, "PUT");
      if (session.isCurrent(token)) onSaved(result);
    })}>保存并启用</PermissionButton>
  </div>;
}

function Meter() {
  type UsagePage = {items: Usage[]; unknown: number; totals: Record<string, string>};
  const [rows, setRows] = useState<UsagePage>();
  const session = useRequestSession("usage");
  const action = useAsyncAction();
  return <div className="ui-stack">
    <PermissionButton permission="artwork.usage.read" loading={action.pending} onClick={() => void action.run(async () => {
      const token = session.start();
      const result = await request<UsagePage>("usage");
      if (session.isCurrent(token)) setRows(result);
    })}>查看最近 50 次调用</PermissionButton>
    {action.error && <Alert type="error" message={action.error.message} />}
    {rows && <div>共 {rows.items.length} 次 · {rows.unknown} 次费用未知
      {Object.entries(rows.totals).map(([group, value]) => <span key={group}> · {group} {value}</span>)}</div>}
    {rows?.items.map((r, i) => <div key={i}>#{r.job_id} · {r.kind === "TEST" ? "连接测试" : r.kind === "LEARN" ? "样图学习" : r.kind === "DESCRIBE" ? "AI描述" : "作图"} · {r.mode === "LOCAL" ? "本地" : "云端"} · {r.model} · {r.usage.total_tokens ?? "未知"} tokens · {r.usage.cost ? r.usage.source + " " + r.usage.cost + " " + r.usage.currency : "费用未知"}</div>)}
  </div>;
}

interface PendingJob {
  id: number; revision: number; error: string; calls: { id: number; model: string; status: string; created: string }[];
}

function PendingCalls() {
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
  return <div className="ui-stack">
    <PermissionButton permission="artwork.configure" loading={action.pending} onClick={() => check()}>核对中断的模型调用</PermissionButton>
    {action.error && <Alert type="error" message={action.error.message} />}
    {rows?.length === 0 && <span>暂无待核对记录</span>}
    {rows?.map(row => <div key={row.id} className="ui-stack">
      <strong>任务 #{row.id} · {row.error}</strong>
      {row.calls.map(call => <div key={call.id}>{call.model} · {call.created} · {call.status}</div>)}
      <Input placeholder="请核实服务商账单和执行结果，填写核对依据" value={reasons[row.id] ?? ""}
        onChange={event => setReasons({ ...reasons, [row.id]: event.target.value })} />
      <PermissionButton permission="artwork.configure" loading={action.pending} disabled={(reasons[row.id]?.trim().length ?? 0) < 2}
        onClick={() => check(row)}>确认未执行，允许手动重试</PermissionButton>
    </div>)}
  </div>;
}
