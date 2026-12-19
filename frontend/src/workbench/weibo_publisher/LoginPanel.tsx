// 第三方平台登录：全部在 ERP 内完成，执行器在后台代填/代取二维码，用户无需跳出浏览器。
import { Alert, Input, Tabs, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { weiboWorkbenchApi, type WeiboCommand } from "@/shared/api/weiboWorkbench.api";
import { RemoteLogin } from "./RemoteLogin";
import "./LoginPanel.css";

type Props = { open: boolean; close: () => void; onLoggedIn?: () => void };

const TERMINAL = new Set(["SUCCEEDED", "FAILED", "CANCELLED"]);

// 轮询单条命令直到终态；返回终态命令。
async function waitCommand(id: number, signal?: AbortSignal): Promise<WeiboCommand | null> {
  for (let i = 0; i < 120; i++) {
    if (signal?.aborted) return null;
    const list = await weiboWorkbenchApi.commands(signal);
    const cmd = list.find(c => c.id === id);
    if (cmd && TERMINAL.has(cmd.status)) return cmd;
    await new Promise(done => setTimeout(done, 500));
  }
  return null;
}

function MerchantLogin({ onLoggedIn }: { onLoggedIn?: () => void }) {
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const cdTimer = useRef<number | null>(null);
  const smsAction = useAsyncAction();
  const loginAction = useAsyncAction();

  useEffect(() => () => { if (cdTimer.current) window.clearInterval(cdTimer.current); }, []);

  const getSms = () => void smsAction.run(async () => {
    const cmd = await weiboWorkbenchApi.submit("sendSms", { phone });
    const done = await waitCommand(cmd.id);
    if (!done) throw new Error("执行器未响应，请确认执行器在线后重试。");
    if (done.status === "FAILED") throw new Error(done.error || "获取验证码失败。");
    setSent(true);
    // 官网短信有 60 秒重发间隔，倒计时防重复点（与原扩展 retryAt 一致）。
    setCountdown(60);
    if (cdTimer.current) window.clearInterval(cdTimer.current);
    cdTimer.current = window.setInterval(() => {
      setCountdown(c => {
        if (c <= 1) {
          if (cdTimer.current) window.clearInterval(cdTimer.current);
          cdTimer.current = null;
          return 0;
        }
        return c - 1;
      });
    }, 1000);
    return done;
  });

  const doLogin = () => void loginAction.run(async () => {
    const cmd = await weiboWorkbenchApi.submit("loginMerchant", { phone, otp });
    const done = await waitCommand(cmd.id);
    if (!done) throw new Error("执行器未响应，请确认执行器在线后重试。");
    if (done.status === "FAILED") throw new Error(done.error || "登录失败。");
    setOtp("");
    setSent(false);
    onLoggedIn?.();
    return done;
  });

  return <div className="weibo-login-form">
    <ErrorBanner error={smsAction.error || loginAction.error} />
    <label className="weibo-login-field">
      <span>手机号</span>
      <Input value={phone} onChange={e => setPhone(e.target.value)} maxLength={11}
        placeholder="11 位手机号" disabled={smsAction.pending || loginAction.pending} />
    </label>
    <div className="weibo-login-row">
      <label className="weibo-login-field">
        <span>短信验证码</span>
        <Input value={otp} onChange={e => setOtp(e.target.value)} maxLength={8}
          placeholder="短信中的数字验证码" disabled={!sent || loginAction.pending} />
      </label>
      <PermissionButton permission="weibo.use" onClick={getSms} loading={smsAction.pending}
        disabled={!phone || loginAction.pending || countdown > 0}>
        {countdown > 0 ? `${countdown} 秒后重发` : "获取验证码"}
      </PermissionButton>
    </div>
    <div className="weibo-login-actions">
      <PermissionButton permission="weibo.use" type="primary" onClick={doLogin}
        loading={loginAction.pending} disabled={!sent || !otp}>登录氪金联盟</PermissionButton>
    </div>
    <Typography.Text type="secondary">手机号和验证码仅用于本次登录，不写入 ERP 数据；验证码由官网短信发送到你的手机。</Typography.Text>
  </div>;
}

function WeiboLogin({ onLoggedIn }: { onLoggedIn?: () => void }) {
  const [qrUrl, setQrUrl] = useState("");
  const [message, setMessage] = useState("");
  const action = useAsyncAction();
  const timer = useRef<number | null>(null);
  const stop = useRef(false);

  const fetchQr = useCallback(async () => {
    const cmd = await weiboWorkbenchApi.submit("weiboQr", {});
    const done = await waitCommand(cmd.id);
    if (!done || done.status === "FAILED") throw new Error(done?.error || "获取二维码失败。");
    if (done.result?.loggedIn) { setMessage("已登录微博"); onLoggedIn?.(); return; }
    setQrUrl(String(done.result?.qrUrl || ""));
    setMessage("请用手机微博 App 扫码登录");
  }, [onLoggedIn]);

  useEffect(() => {
    stop.current = false;
    void action.run(fetchQr).then(() => {
      // 每 60 秒刷新二维码（防过期），并检测登录态。
      timer.current = window.setInterval(() => {
        if (stop.current) return;
        void fetchQr().catch(() => {});
      }, 60000);
    });
    return () => { stop.current = true; if (timer.current) window.clearInterval(timer.current); };
  }, [fetchQr]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div className="weibo-login-form weibo-login-qr">
    <ErrorBanner error={action.error} />
    {qrUrl ? <img className="weibo-login-qrimg" src={qrUrl} alt="微博登录二维码" /> :
      <div className="weibo-login-qrloading">正在获取二维码…</div>}
    <Typography.Text type="secondary">{message}</Typography.Text>
    <PermissionButton permission="weibo.use" onClick={() => void action.run(fetchQr)} loading={action.pending}>
      刷新二维码
    </PermissionButton>
  </div>;
}

export function LoginPanel({ open, close, onLoggedIn }: Props) {
  return <BusinessActionModal open={open} title="第三方平台登录" onCancel={close} footer={null} size="compact" destroyOnHidden>
    <Alert type="info" showIcon message="登录在 ERP 内完成，由本机执行器代填；无需跳出浏览器。" />
    <Tabs items={[
      { key: "merchant", label: "氪金联盟", children: <MerchantLogin onLoggedIn={onLoggedIn} /> },
      { key: "weibo", label: "微博", children: <WeiboLogin onLoggedIn={onLoggedIn} /> },
      { key: "remote", label: "远程画面（滑块验证）", children: <RemoteLogin /> },
    ]} />
  </BusinessActionModal>;
}
