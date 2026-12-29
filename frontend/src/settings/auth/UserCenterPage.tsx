import { FixedForm, IdentitySubmitButton } from "@/shared/ui/FixedForm";
import { groupPermissions } from "../shared/permissionGroups";
import { CompactPanelHeading } from "@/shared/ui/CompactPanelHeading";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import "./UserCenterPage.css";
import { Card, Form, Input } from "antd";
import { EyeInvisibleOutlined, EyeOutlined, IdcardOutlined, SafetyCertificateFilled } from "@ant-design/icons";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { PERMISSION_LABEL } from "../../shared/lib/labels";
import { DEV_ROLES, useSession } from "../../shared/state/session";
import { ErrorBanner } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";

const passwordIcon = (disabled: boolean) => (visible: boolean) => (
  <button type="button" aria-label={visible ? "隐藏密码" : "显示密码"} disabled={disabled}>
    {visible ? <EyeOutlined aria-hidden="true" /> : <EyeInvisibleOutlined aria-hidden="true" />}
  </button>
);

function AccountInfo({ standalone }: { standalone: boolean }) {
  const { username, role, roleName, permissions: granted } = useSession();
  const roleLabel = roleName ?? DEV_ROLES.find((item) => item.value === role)?.label ?? "未设置角色";
  const permissions = [...granted];

  const permissionItem = (permission: string) => (
    <li key={permission}>{PERMISSION_LABEL[permission] ?? "其他权限"}</li>
  );

  return (
    <Card title={standalone ? <><IdcardOutlined aria-hidden />账号信息</> : <CompactPanelHeading as="span">账号信息</CompactPanelHeading>} className="user-center__card">
      <dl className="user-center__meta">
        {standalone && <div>
          <dt>当前用户名</dt>
          <dd>{username}</dd>
        </div>}
        <div>
          <dt>当前角色</dt>
          <dd>{standalone ? <span className="h5-profile__role"><SafetyCertificateFilled aria-hidden />{roleLabel}</span> : roleLabel}</dd>
        </div>
        {!standalone && <div>
          <dt>权限范围</dt>
          <dd>{permissions.length} 个权限点</dd>
        </div>}
      </dl>
      {standalone ? (
        <H5Disclosure className="user-center__permission-details" summary={<>权限范围<span>{permissions.length} 项权限</span></>}>
          <ul className="user-center__perms h5-detail-panel" aria-label="权限点列表">{permissions.map(permissionItem)}</ul>
        </H5Disclosure>
      ) : (
        <div className="user-center__groups" role="list" aria-label="权限点列表">
          {groupPermissions(permissions).filter(group => group.codes.length).map(({ name, codes }) => (
            <details key={name}>
              <summary>{name}<span>{codes.length} 项</span></summary>
              <ul className="user-center__perms">{codes.map(permissionItem)}</ul>
            </details>
          ))}
        </div>
      )}
    </Card>
  );
}

function UsernameForm({ title }: { title?: string }) {
  const { username, changeUsername } = useSession();
  const [form] = Form.useForm();
  const action = useAsyncAction();
  const session = useRequestSession(username);
  const submit = (values: { username: string; current_password: string }) => action.run(async () => {
    const token = session.start();
    try {
      await changeUsername(values.username.trim(), values.current_password);
    } catch (error) {
      if (!session.isCurrent(token)) return;
      throw error;
    }
    if (!session.isCurrent(token)) return;
    form.resetFields();
    appMessage.success("用户名已更新");
  });

  return (
    <Card title={title && <CompactPanelHeading as="span">{title}</CompactPanelHeading>} className="user-center__card">
      <ErrorBanner error={action.error} />
      <FixedForm fixedPurpose="identity" name="change-username" form={form} layout="vertical" className="user-center__form" onFinish={submit} disabled={action.pending}>
        <Form.Item label="当前用户名">
          <span className="user-center__username">{username}</span>
        </Form.Item>
        <Form.Item name="username" label="更改用户名" rules={[
          { required: true, whitespace: true, message: "请输入新用户名" },
          { min: 2, max: 64, transform: (value: string | undefined) => value?.trim(), message: "用户名须为 2 至 64 个字符" },
        ]}>
          <Input autoComplete="username" />
        </Form.Item>
        <Form.Item name="current_password" label="当前密码" rules={[{ required: true }]}>
          <Input.Password autoComplete="current-password" iconRender={passwordIcon(action.pending)} />
        </Form.Item>
        <IdentitySubmitButton loading={action.pending}>修改用户名</IdentitySubmitButton>
      </FixedForm>
    </Card>
  );
}

function PasswordForm({ title }: { title?: string }) {
  const { username, changePassword } = useSession();
  const [form] = Form.useForm();
  const action = useAsyncAction();
  const session = useRequestSession(username);
  const submit = (values: { old_password: string; new_password: string; confirm_password: string }) => action.run(async () => {
    if (values.new_password !== values.confirm_password) throw new Error("两次输入的新密码不一致");
    const token = session.start();
    try {
      await changePassword(values.old_password, values.new_password);
    } catch (error) {
      if (!session.isCurrent(token)) return;
      throw error;
    }
    if (!session.isCurrent(token)) return;
    form.resetFields();
    appMessage.success("密码已更新");
  });

  return (
    <Card title={title && <CompactPanelHeading as="span">{title}</CompactPanelHeading>} className="user-center__card">
      <ErrorBanner error={action.error} />
      <FixedForm fixedPurpose="identity" form={form} layout="vertical" className="user-center__form" onFinish={submit} disabled={action.pending}>
        <Form.Item name="old_password" label="当前密码" rules={[{ required: true }]}>
          <Input.Password autoComplete="current-password" iconRender={passwordIcon(action.pending)} />
        </Form.Item>
        <Form.Item
          name="new_password"
          label="新密码"
          extra="密码长度为 8 至 128 位"
          rules={[{ required: true, min: 8, message: "密码至少 8 位" }]}
        >
          <Input.Password autoComplete="new-password" iconRender={passwordIcon(action.pending)} />
        </Form.Item>
        <Form.Item name="confirm_password" label="确认新密码" rules={[{ required: true }]}>
          <Input.Password autoComplete="new-password" iconRender={passwordIcon(action.pending)} />
        </Form.Item>
        <IdentitySubmitButton loading={action.pending}>修改密码</IdentitySubmitButton>
      </FixedForm>
    </Card>
  );
}

export function UserCenterPage({ section }: { section?: "account" | "username" | "password" } = {}) {
  return (
    <div className="user-center">
      {(!section || section === "account") && <AccountInfo standalone={section === "account"} />}
      {(!section || section === "username") && <UsernameForm title={section ? undefined : "修改用户名"} />}
      {(!section || section === "password") && <PasswordForm title={section ? undefined : "修改密码"} />}
    </div>
  );
}
