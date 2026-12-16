import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { PermissionButton } from "@/shared/ui";
import { Alert, Space, Typography } from "antd";
import { useEffect, useState } from "react";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";

type Platforms = { macos_arm64: boolean; windows_x64: boolean; macVersion: string; windowsVersion: string; macSigned: boolean; windowsSigned: boolean };

function displayVersion(value: unknown): string {
  return typeof value === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value) ? value : "";
}

function validSignature(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{128}$/.test(value);
}

async function loadPlatforms(): Promise<Platforms> {
  const response = await fetch("/downloads/manifest.json", { cache: "no-store", credentials: "omit" });
  if (!response.ok) throw new Error("下载列表暂不可用，请稍后重试。");
  const data: unknown = await response.json();
  if (typeof data !== "object" || data === null || !("macos_arm64" in data) || !("windows_x64" in data)
      || typeof data.macos_arm64 !== "boolean" || typeof data.windows_x64 !== "boolean") throw new Error("下载列表无效，请联系管理员。");
  return { macos_arm64: data.macos_arm64, windows_x64: data.windows_x64,
    macSigned: "macos_arm64_signature" in data && validSignature(data.macos_arm64_signature),
    windowsSigned: "windows_x64_signature" in data && validSignature(data.windows_x64_signature),
    macVersion: displayVersion("macos_arm64_version" in data ? data.macos_arm64_version : undefined),
    windowsVersion: displayVersion("windows_x64_version" in data ? data.windows_x64_version : undefined) };
}

export function WechatCollectorDownloads({ currentVersion, onUpdate, blocked }: {
  currentVersion: string; onUpdate?: (version: string) => Promise<void>; blocked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [platforms, setPlatforms] = useState<Platforms | null>(null);
  const action = useAsyncAction();
  const install = useAsyncAction();
  const [queued, setQueued] = useState(false);
  const generation = useLatestRequest();
  useEffect(() => () => { generation.invalidate(); }, []);
  useEffect(() => {
    if (!currentVersion) return;
    const request = generation.start();
    void loadPlatforms().then(result => {
      if (generation.isCurrent(request)) setPlatforms(result);
    }).catch(() => { /* 自动检查失败时仍可手动重试 */ });
  }, [currentVersion]);
  const windows = /^Win/.test(navigator.platform);
  const mac = /^Mac/.test(navigator.platform) && (navigator.maxTouchPoints ?? 0) <= 1;
  const latest = windows && platforms?.windows_x64 ? platforms.windowsVersion
    : mac && platforms?.macos_arm64 ? platforms.macVersion : "";
  const update = currentVersion && latest && latest.localeCompare(currentVersion, "en", { numeric: true }) > 0;
  const automatic = onUpdate && (windows ? platforms?.windowsSigned : platforms?.macSigned);
  const startUpdate = async () => {
    if (!automatic || !onUpdate || blocked || queued || install.isPending()) return;
    const request = generation.current();
    await install.run(async () => {
      await onUpdate(latest);
      if (generation.isCurrent(request)) setQueued(true);
    });
  };
  const toggle = async () => {
    if (action.isPending()) return;
    if (open) { generation.invalidate(); setOpen(false); return; }
    const version = generation.start();
    setOpen(true); setPlatforms(null);
    await action.run(async () => {
      const result = await loadPlatforms();
      if (generation.isCurrent(version)) setPlatforms(result);
    });
  };
  return <>
    <PermissionButton permission="wechat.manage" disabled={install.pending} loading={action.pending} onClick={() => void toggle()}>下载微信助手</PermissionButton>
    {update && !open && <Space wrap>
      {automatic && !queued && <PermissionButton permission="wechat.manage" disabled={blocked}
        loading={install.pending} onClick={() => void startUpdate()}>立即更新 v{latest}</PermissionButton>}
      {queued && <Typography.Text>请在助手查看更新进度，重启后点击「连接微信」。</Typography.Text>}
      {install.error && <Alert type="error" message={install.error.message} />}
      <a download href={windows ? "/downloads/yiyouxuan-wechat-collector-windows-x64.zip" : "/downloads/yiyouxuan-wechat-collector-macos-arm64.tar.xz"}>
        下载更新 v{latest}{mac ? "（Apple 芯片）" : ""}
      </a>
      <Typography.Text type="secondary">{windows ? "退出助手后解压，运行安装程序覆盖旧版" : "退出助手后解压，将应用拖到原目录并选择替换"}</Typography.Text>
    </Space>}
    {open && <div className="ui-stack" aria-label="选择电脑系统">
      <Typography.Text>请选择电脑系统：</Typography.Text>
      {action.error && <Alert type="error" message={action.error.message} />}
      {platforms && <Space wrap>
        {platforms.macos_arm64 ? <a href="/downloads/yiyouxuan-wechat-collector-macos-arm64.tar.xz" download>Mac（Apple 芯片）{platforms.macVersion && ` v${platforms.macVersion}`}</a> : <Typography.Text type="secondary">Mac 版本尚未提供</Typography.Text>}
        {platforms.windows_x64 ? <a href="/downloads/yiyouxuan-wechat-collector-windows-x64.zip" download>Windows（64 位）{platforms.windowsVersion && ` v${platforms.windowsVersion}`}</a> : <Typography.Text type="secondary">Windows 版本尚未提供</Typography.Text>}
      </Space>}
    </div>}
  </>;
}
