import { Alert, Space, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { PermissionButton } from "../../shared/ui/PermissionButton";

type Platforms = { macos_arm64: boolean; windows_x64: boolean; macVersion: string; windowsVersion: string };

function displayVersion(value: unknown): string {
  return typeof value === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value) ? ` v${value}` : "";
}

export function WechatCollectorDownloads() {
  const [open, setOpen] = useState(false);
  const [platforms, setPlatforms] = useState<Platforms | null>(null);
  const action = useAsyncAction();
  const generation = useRef(0);
  useEffect(() => () => { generation.current += 1; }, []);
  const toggle = async () => {
    if (action.isPending()) return;
    if (open) { generation.current += 1; setOpen(false); return; }
    const version = ++generation.current;
    setOpen(true); setPlatforms(null);
    await action.run(async () => {
      const response = await fetch("/downloads/manifest.json", { cache: "no-store", credentials: "omit" });
      if (!response.ok) throw new Error("下载列表暂不可用，请稍后重试。");
      const data: unknown = await response.json();
      if (typeof data !== "object" || data === null || !("macos_arm64" in data) || !("windows_x64" in data)
          || typeof data.macos_arm64 !== "boolean" || typeof data.windows_x64 !== "boolean") throw new Error("下载列表无效，请联系管理员。");
      if (version === generation.current) setPlatforms({ macos_arm64: data.macos_arm64, windows_x64: data.windows_x64,
        macVersion: displayVersion("macos_arm64_version" in data ? data.macos_arm64_version : undefined),
        windowsVersion: displayVersion("windows_x64_version" in data ? data.windows_x64_version : undefined) });
    });
  };
  return <>
    <PermissionButton permission="wechat.manage" loading={action.pending} onClick={() => void toggle()}>下载采集助手</PermissionButton>
    {open && <div className="ui-stack" aria-label="选择电脑系统">
      <Typography.Text>请选择电脑系统：</Typography.Text>
      {action.error && <Alert type="error" message={action.error.message} />}
      {platforms && <Space wrap>
        {platforms.macos_arm64 ? <a href="/downloads/yiyouxuan-wechat-collector-macos-arm64.tar.xz" download>Mac（Apple 芯片）{platforms.macVersion}</a> : <Typography.Text type="secondary">Mac 版本尚未提供</Typography.Text>}
        {platforms.windows_x64 ? <a href="/downloads/yiyouxuan-wechat-collector-windows-x64.zip" download>Windows（64 位）{platforms.windowsVersion}</a> : <Typography.Text type="secondary">Windows 版本尚未提供</Typography.Text>}
      </Space>}
    </div>}
  </>;
}
