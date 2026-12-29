import { FixedForm, IdentitySubmitButton } from "@/shared/ui/FixedForm";
import { Card, Form, Input } from "antd";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  checkBackendHealth,
  errorMessage,
} from "../../shared/api/client";
import { useSession } from "../../shared/state/session";
import { LoginAside } from "./LoginAside";
import { useLoginBackground } from "./useLoginBackground";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import h5Version from "@h5/VERSION?raw";
import projectVersion from "../../../../VERSION?raw";

/** 登录页只提供账号密码登录；账号需先在「设置-用户」中由管理员创建。 */
export function LoginPage() {
  const version = useH5Viewport() ? h5Version : projectVersion;
  const { period, imageUrl } = useLoginBackground();
  const loginShell = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const style = loginShell.current?.style;
    if (imageUrl) style?.setProperty("--login-scene-image", `url("${imageUrl}")`);
    else style?.removeProperty("--login-scene-image");
  }, [imageUrl]);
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

  const errorText = error || sessionError;
  const errorId = errorText ? "login-error" : undefined;
  return (
    <main ref={loginShell} className="login-shell login-shell--scene" data-lake={period}>
      <div className="login-layout">
        <LoginAside scene />
        <Card className="login-card" variant="borderless">
          <div className="login-card-head">
            <h1>登录工作台</h1>
            <p className="login-sub">使用管理员分配的账号登录</p>
          </div>
          {errorText && <div id={errorId} className="error" role="alert">{errorText}</div>}
          <div className="login-actions">
            <FixedForm fixedPurpose="identity" layout="vertical" requiredMark={false} onFinish={submit}>
              <Form.Item name="username" label="用户名" rules={[{ required: true, message: "请输入用户名" }]}>
                <Input autoComplete="username" aria-describedby={errorId} />
              </Form.Item>
              <Form.Item
                name="password"
                label="密码"
                rules={[{ required: !import.meta.env.DEV, message: "请输入密码" }]}
              >
                <Input.Password autoComplete="current-password" aria-describedby={errorId} />
              </Form.Item>
              <IdentitySubmitButton block loading={submitting}>登录</IdentitySubmitButton>
            </FixedForm>
          </div>
          <div className="login-card-foot"><p><a href="/guest.html">游客体验</a> · 如需帮助，请联系管理员</p><span>V{version.trim()}</span></div>
        </Card>
      </div>
    </main>
  );
}
