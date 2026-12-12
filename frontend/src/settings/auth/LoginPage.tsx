import { Button, Card, Form, Input } from "antd";
import { useEffect, useRef, useState } from "react";
import {
  checkBackendHealth,
  errorMessage,
} from "../../shared/api/client";
import { useSession } from "../../shared/state/session";
import { LoginAside } from "./LoginAside";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import h5Version from "@h5/VERSION?raw";
import projectVersion from "../../../../VERSION?raw";

/** 登录页只提供账号密码登录；账号需先在「设置-用户」中由管理员创建。 */
export function LoginPage() {
  const version = useH5Viewport() ? h5Version : projectVersion;
  const { login, sessionError } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // 用户提交后，以登录请求的结果为准，忽略首屏连接检查的迟到响应。
  const loginAttempted = useRef(false);
  useEffect(() => {
    let active = true;
    void checkBackendHealth().catch((err) => {
      if (active && !loginAttempted.current) setError(errorMessage(err));
    });
    return () => {
      active = false;
    };
  }, []);

  const submitInFlight = useRef(false);
  const submit = async (values: { username: string; password: string }) => {
    if (submitInFlight.current) return;
    loginAttempted.current = true;
    submitInFlight.current = true;
    try {
      setError(null);
      setSubmitting(true);
      await login(values.username, values.password);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      submitInFlight.current = false;
      setSubmitting(false);
    }
  };

  return (
    <main className="login-shell">
      <LoginAside />
      <Card className="login-card" variant="borderless">
        <div className="login-card-head">
          <p className="login-kicker">欢迎回来</p>
          <h2>登录工作台</h2>
          <p className="login-sub">请输入账号和密码，开始今天的工作。</p>
        </div>
        {error || sessionError ? <div id="login-error" className="error" role="alert">{error || sessionError}</div> : null}
        <div className="login-actions">
              <Form layout="vertical" onFinish={submit}>
                <Form.Item name="username" label="用户名" rules={[{ required: true, message: "请输入用户名" }]}>
                  <Input autoComplete="username" placeholder="请输入用户名" aria-describedby={error || sessionError ? "login-error" : undefined} />
                </Form.Item>
                <Form.Item
                  name="password"
                  label="密码"
                  rules={[{ required: !import.meta.env.DEV, message: "请输入密码" }]}
                >
                  <Input.Password autoComplete="current-password" placeholder="请输入密码" aria-describedby={error || sessionError ? "login-error" : undefined} />
                </Form.Item>
                <Button type="primary" htmlType="submit" block loading={submitting}>登录</Button>
              </Form>
        </div>

        <div className="login-card-foot"><p>账号由管理员创建，如需帮助请联系管理员</p><span>V{version.trim()}</span></div>
      </Card>
    </main>
  );
}
