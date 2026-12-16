import { Alert, Checkbox, Space, Typography } from "antd";
import { useState } from "react";
import { artworkSettings, type OpenAINetwork } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { PermissionButton, Select } from "@/shared/ui";

const modes = [
  { value: "AUTO", label: "自动选择" },
  { value: "CLOUD", label: "仅云端" },
  { value: "DEVICE", label: "仅授权电脑" },
];

export function OpenAINetworkSettings() {
  const [state, setState] = useState<OpenAINetwork>();
  const [message, setMessage] = useState("");
  const session = useRequestSession("openai-network");
  const { run, pending, error, isPending } = useAsyncAction();

  function sync(save: boolean) {
    if (isPending()) return;
    const token = session.start();
    setMessage("");
    void run(async () => {
      const changes = save && state ? {
        mode: state.mode, revision: state.revision,
        devices: state.devices.filter(device => device.approved).map(device => device.id),
      } : undefined;
      const result = await artworkSettings<OpenAINetwork>("openai-network", changes, save ? "PUT" : "GET");
      if (!session.isCurrent(token)) return;
      setState(result);
      if (save) setMessage("OpenAI 网络设置已保存");
    });
  }

  return <div className="ui-stack ai-network-settings">
    <Space wrap>
      <strong>OpenAI 网络</strong>
      <PermissionButton permission="artwork.configure" loading={pending} onClick={() => sync(false)}>
        {state ? "刷新联网电脑" : "管理联网电脑"}
      </PermissionButton>
    </Space>
    {error && <Alert type="error" message={error.message} showIcon />}
    {state && <>
      <Typography.Text type="secondary">
        在 Windows 或 Mac 微信助手中登录，在高级设置中允许 OpenAI 连接，再刷新并勾选可信电脑。仅转发加密流量，API 密钥保留在服务器。
      </Typography.Text>
      <Space wrap>
        <Select aria-label="OpenAI 网络模式" value={state.mode} options={modes} disabled={pending}
          onChange={mode => { setState({ ...state, mode: mode as OpenAINetwork["mode"] }); setMessage(""); }} />
        <Typography.Text type="secondary">{state.mode === "AUTO" ? "优先使用已授权的在线电脑，连接失败时尝试其他电脑，最后由云端直连。"
          : state.mode === "DEVICE" ? "无可用电脑时停止调用。" : "所有 OpenAI 请求由云端直连。"}</Typography.Text>
      </Space>
      {state.devices.length === 0 && <Typography.Text type="secondary">暂无联网电脑</Typography.Text>}
      {state.devices.map(device => <Checkbox key={device.id} checked={device.approved} disabled={pending}
        onChange={event => {
          setMessage("");
          setState({ ...state, devices: state.devices.map(item => item.id === device.id ? { ...item, approved: event.target.checked } : item) });
        }}>{device.name} · {device.online ? "在线" : "离线"}</Checkbox>)}
      <Space wrap>
        <PermissionButton permission="artwork.configure" loading={pending} onClick={() => sync(true)}>保存网络设置</PermissionButton>
        {message && <Typography.Text type="success">{message}</Typography.Text>}
      </Space>
    </>}
  </div>;
}
