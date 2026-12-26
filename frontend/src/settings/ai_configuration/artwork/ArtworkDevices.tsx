import { PermissionButton } from "@/shared/ui";
import { Alert, Input, Space } from "antd";
import { modelField } from "./modelField";
import type { useArtworkConfiguration } from "./useArtworkConfiguration";

type Props = Pick<ReturnType<typeof useArtworkConfiguration>,
  "devices" | "name" | "setName" | "code" | "refreshDevices" | "update" | "pending"> & { mobile: boolean };

export function ArtworkDevices({ devices, name, setName, code, refreshDevices, update, pending, mobile }: Props) {
  return <>
    <Space wrap>
      <strong>执行电脑</strong>
      <PermissionButton permission="artwork.configure" loading={pending} onClick={refreshDevices}>刷新设备</PermissionButton>
    </Space>
    {devices.map(device => <Space wrap={!mobile} key={device.id}>{device.name} · {device.online ? "在线" : device.paired ? "离线" : "待配对"}
      <PermissionButton permission="artwork.configure" disabled={pending} onClick={() => update("devices/" + device.id + "/revoke", {})}>撤销授权</PermissionButton></Space>)}
    {modelField(mobile, "电脑名称", <Input placeholder="电脑名称" value={name} onChange={e => setName(e.target.value)} />)}
    <PermissionButton permission="artwork.configure" loading={pending} disabled={!name.trim()} onClick={() => update("devices", { name })}>生成配对码</PermissionButton>
    {code && <Alert message="十分钟内在执行电脑上输入配对码" description={code} />}
  </>;
}
