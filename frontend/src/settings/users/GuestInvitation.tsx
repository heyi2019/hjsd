import { Alert, Button, Flex, Typography } from "antd";
import { useState } from "react";
import { changeGuestInvitation } from "@/shared/api/org.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useSession } from "@/shared/state/session";
import { ConfirmButton, PermissionButton } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";

export function GuestInvitation() {
  const [open, setOpen] = useState(false);
  const { teamScope } = useSession();
  return <>
    <PermissionButton permission="team.create" onClick={() => setOpen(true)}>游客邀请</PermissionButton>
    {open && <InvitationDialog team={teamScope?.selected?.name} close={() => setOpen(false)} />}
  </>;
}

function InvitationDialog({ team, close }: { team?: string; close: () => void }) {
  const action = useAsyncAction();
  const session = useRequestSession(team);
  const [result, setResult] = useState<Awaited<ReturnType<typeof changeGuestInvitation>>>();
  const url = new URL("/guest.html", window.location.origin).href;
  const change = (enabled: boolean) => action.run(async () => {
    const token = session.start();
    const next = await changeGuestInvitation(enabled);
    if (session.isCurrent(token)) setResult(next);
  });
  const invitation = result?.code && result.expires
    ? "宜游轩 ERP 游客体验\n" + url + "\n邀请码 " + result.code + "\n有效至 " + new Date(result.expires * 1000).toLocaleString("zh-CN")
    : "";
  return <BusinessActionModal open title={team ? team + " · 游客邀请" : "游客邀请"} width={520}
    footer={null} onCancel={() => { if (!action.isPending()) close(); }}>
    <Flex vertical gap="middle">
      <Alert type="info" showIcon message="仅展示模拟数据，游客无法登录员工系统"
        description="邀请码可重复使用，有效期 24 小时。每次生成都会替换当前工作室的旧码。请在关闭前复制，关闭后无法查看原码。" />
      {action.error && <Alert type="error" message={action.error.message} />}
      {result && (invitation ? <div>
        <Typography.Title level={3}>{result.code}</Typography.Title>
        <Typography.Paragraph copyable={{ text: invitation }}>复制邀请信息（含链接和邀请码）</Typography.Paragraph>
        <Typography.Text type="secondary">{url} · {new Date(result.expires! * 1000).toLocaleString("zh-CN")} 到期</Typography.Text>
      </div> : <Alert type="success" message="已停用，旧码无法再次进入" />)}
      <Flex gap="small" wrap>
        <PermissionButton permission="team.create" type="primary" loading={action.pending}
          onClick={() => void change(true)}>生成邀请码</PermissionButton>
        <ConfirmButton permission="team.create" title="停用当前工作室的邀请码？" danger disabled={action.pending}
          description="旧码不能再次进入。已打开的模拟快照可查看至本次体验结束。" okText="停用"
          onConfirm={async () => { await change(false); }}>停用邀请码</ConfirmButton>
        <Button disabled={action.pending} onClick={close}>关闭</Button>
      </Flex>
    </Flex>
  </BusinessActionModal>;
}
