import { FixedForm, IdentitySubmitButton, IdentityLogoutButton } from "@/shared/ui/FixedForm";
import { Card, Form, Input } from "antd";
import { useRef, useState } from "react";
import { errorMessage } from "../../shared/api/client";
import { useSession } from "../../shared/state/session";
import { BrandMark } from "@/shared/ui/TopbarBrand";
import { LoginAside } from "./LoginAside";
import { useLogoutToWorkbench } from "./useLogoutToWorkbench";

type ChangePasswordFormValues = {
  old_password: string;
  new_password: string;
  confirm_password: string;
};

export function ChangePasswordPage() {
  const { changePassword } = useSession();
  const logout = useLogoutToWorkbench();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submitInFlight = useRef(false);
  const submit = async (values: ChangePasswordFormValues) => {
    if (submitInFlight.current) return;
    if (values.new_password !== values.confirm_password) {
      setError("两次输入的新密码不一致");
      return;
    }

    submitInFlight.current = true;
    try {
      setError(null);
      setSubmitting(true);
      await changePassword(values.old_password, values.new_password);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      submitInFlight.current = false;
      setSubmitting(false);
    }
  };
  return (
    <main className="login-shell">
      <LoginAside primaryHeading={false} />
      <Card className="login-card" variant="borderless">
        <div className="login-hero">
          <BrandMark className="login-brand-mark" />
          <h1>首次登录设置密码</h1>
        </div>
        <p className="login-sub">
          为了保护账号安全，请先修改管理员设置的初始密码。
        </p>
        {error ? (
          <div id="change-password-error" className="error" role="alert">
            {error}
          </div>
        ) : null}
        <FixedForm fixedPurpose="identity" layout="vertical" onFinish={submit}>
          <Form.Item
            name="old_password"
            label="当前密码"
            rules={[{ required: true, message: "请输入当前密码" }]}
          >
            <Input.Password
              disabled={submitting}
              autoComplete="current-password"
              aria-describedby={error ? "change-password-error" : undefined}
            />
          </Form.Item>
          <Form.Item
            name="new_password"
            label="新密码"
            rules={[{ required: true, min: 8, message: "密码至少 8 位" }]}
          >
            <Input.Password
              disabled={submitting}
              autoComplete="new-password"
              aria-describedby={error ? "change-password-error" : undefined}
            />
          </Form.Item>
          <Form.Item
            name="confirm_password"
            label="确认新密码"
            rules={[{ required: true, message: "请再次输入新密码" }]}
          >
            <Input.Password
              disabled={submitting}
              autoComplete="new-password"
              aria-describedby={error ? "change-password-error" : undefined}
            />
          </Form.Item>
          <IdentitySubmitButton block loading={submitting}>
            保存新密码
          </IdentitySubmitButton>
          <IdentityLogoutButton onLogout={() => void logout()} />
        </FixedForm>
      </Card>
    </main>
  );
}
