import { DetailLoading } from "@/shared/ui/PageLoading";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { UsergroupAddOutlined } from "@ant-design/icons";
import { Alert, Flex, Typography } from "antd";
import { useEffect, useState } from "react";
import { publicInvite, type PublicInvite } from "@/shared/api/guestInvitation.api";
import { teamsApi } from "@/shared/api/org.api";
import type { Team } from "@/shared/api/types/org";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useSession } from "@/shared/state/session";
import { useBranding } from "@/shared/state/branding";
import { ConfirmButton, PermissionButton, Select } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { GUEST_EXPERIENCE_URL, GUEST_ORIGIN } from "@/shared/lib/guestOrigin";

const origin = GUEST_ORIGIN;
const url = GUEST_EXPERIENCE_URL;

export function GuestInvitation() {
  const [open, setOpen] = useState(false);
  const show = () => {
    if (window.location.origin !== origin) {
      window.open(origin + "/#/guest-invitation", "_blank", "noopener,noreferrer");
    } else {
      setOpen(true);
    }
  };
  return <>
    <PermissionButton permission="team.create" onClick={show}>游客邀请</PermissionButton>
    {open && <InvitationDialog close={() => setOpen(false)} />}
  </>;
}

export function InvitationDialog({ close }: { close: () => void }) {
  const { name } = useBranding();
  const { role } = useSession();
  const action = useAsyncAction();
  const session = useRequestSession("public-invitation");
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamId, setTeamId] = useState<number>();
  const [result, setResult] = useState<PublicInvite>();
  const [loadError, setLoadError] = useState("");
  const team = teams.find(row => row.id === teamId);
  useEffect(() => {
    if ((role !== "admin" && role !== "custom_super_admin") || window.location.origin !== origin) return;
    const token = session.start();
    setLoadError("");
    setResult(undefined);
    void (async () => {
      try {
        if (!teamId) {
          const list = await teamsApi.list({ fresh: true });
          if (!session.isCurrent(token)) return;
          setTeams(list);
          if (!list.length) setLoadError("请先创建工作室");
          else setTeamId((list.find(item => item.is_active) ?? list[0]).id);
          return;
        }
        const status = await publicInvite(teamId);
        if (session.isCurrent(token)) setResult(status);
      } catch {
        if (session.isCurrent(token)) setLoadError("读取公网邀请码状态失败，请重新打开");
      }
    })();
    return () => session.invalidate();
  }, [teamId, role, session]);
  const change = async (enabled: boolean) => {
    if (!teamId || !result || action.isPending()) return;
    const token = session.start();
    const next = await action.run(() => publicInvite(teamId, { enabled, revision: result.revision }));
    if (!session.isCurrent(token)) return;
    setResult(next);
    if (!next) setLoadError("请重新打开，核对公网邀请码的最新状态。");
  };
  const expires = result?.expires ? new Date(result.expires * 1000).toLocaleString("zh-CN") : "";
  const invitation = result?.code && expires
    ? "欢迎体验" + name + "\n" + url + "\n邀请码 " + result.code + "\n有效至 " + expires
    : "";
  return <BusinessActionModal open title="公网游客邀请"
    desktopPresentation={{ icon: <UsergroupAddOutlined aria-hidden /> }} width={520}
    footer={null} onCancel={() => { if (!action.isPending()) close(); }}>
    <Flex vertical gap="middle">
      {(role !== "admin" && role !== "custom_super_admin") || window.location.origin !== origin ?
        <Alert type="warning" message="请使用线上员工 ERP 的管理员账号" /> : <>
        <Select aria-label="工作室" value={teamId} disabled={action.pending || teams.length < 2}
          options={teams.map(t => ({ value: t.id, label: t.name + (t.is_active ? "" : "（停用）") }))}
          onChange={id => { action.clearError(); setResult(undefined); setTeamId(Number(id)); }} />
        <Alert type="info" showIcon message="仅展示模拟数据，游客无法登录员工系统"
          description="每个工作室一个公网码，可重复使用 24 小时。关闭窗口后无法查看原码，请先复制。" />
        {action.error && <Alert type="error" message={action.error.message} />}
        {loadError && <Alert type="error" message={loadError} />}
        {result ? <div>
          {invitation && <Typography.Title level={3}>{result.code}</Typography.Title>}
          <Typography.Paragraph copyable={{ text: invitation || url }}>{invitation ? "复制邀请信息（含链接和邀请码）" : "复制游客网址"}</Typography.Paragraph>
          <Typography.Text type="secondary">{url}</Typography.Text>
          <div>{expires ? "使用中 · " + expires + " 到期" : "暂无有效邀请码"}</div>
        </div> : !loadError && <DetailLoading compact message="正在核对公网状态…" />}
      </>}
      <Flex gap="small" wrap>
        {result && (expires ? <>
          <ConfirmButton permission="team.create" title="重新生成公网邀请码？" disabled={action.pending || !team?.is_active}
            description="旧码将立即失效，已发出的邀请需要重新发送。" okText="重新生成" onConfirm={() => change(true)}>重新生成</ConfirmButton>
          <ConfirmButton permission="team.create" title="停用当前工作室的公网邀请码？" danger disabled={action.pending}
            description="旧码不能再次进入。已打开的模拟快照可查看至本次体验结束。" okText="停用"
            onConfirm={() => change(false)}>停用邀请码</ConfirmButton>
        </> : <PermissionButton permission="team.create" type="primary" loading={action.pending} disabled={!team?.is_active}
          onClick={() => void change(true)}>生成邀请码</PermissionButton>)}
        <LocalActionButton disabled={action.pending} onDismiss={close}>关闭</LocalActionButton>
      </Flex>
    </Flex>
  </BusinessActionModal>;
}
