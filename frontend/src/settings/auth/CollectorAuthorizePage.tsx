import { PermissionButton } from "@/shared/ui";
import { WechatOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Alert, Card, Typography } from "antd";
import { useLocation } from "react-router-dom";
import { wechatApi } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useSession } from "../../shared/state/session";
import "./CollectorAuthorizePage.css";

export function CollectorAuthorizePage({ onRedirect = (url) => window.location.assign(url) }: { onRedirect?: (url: string) => void }) {
  const { search } = useLocation();
  const mobile = useH5Viewport();
  const { username, can } = useSession();
  const action = useAsyncAction();
  const params = new URLSearchParams(search);
  const port = params.get("port") ?? ""; const challenge = params.get("challenge") ?? ""; const state = params.get("state") ?? "";
  const valid = /^\d{4,5}$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535
    && /^[A-Za-z0-9_-]{43}$/.test(challenge) && /^[A-Za-z0-9_-]{43}$/.test(state)
    && [...params.keys()].length === 3 && ["port", "challenge", "state"].every((key) => params.getAll(key).length === 1);
  const confirm = async () => {
    if (!valid || !can("wechat.read") || !can("wechat.manage")) return;
    await action.run(async () => {
      const result = await wechatApi.issueCollectorGrant(challenge);
      if (typeof result.code !== "string" || !result.code) throw new Error("授权结果无效，请重试");
      const callback = new URL(`http://127.0.0.1:${port}/callback`);
      callback.searchParams.set("code", result.code); callback.searchParams.set("state", state);
      onRedirect(callback.toString());
    });
  };
  const title = mobile ? "连接微信助手" : <h1><WechatOutlined aria-hidden />连接微信助手</h1>;
  return <main className={mobile ? "ui-page" : "desktop-center collector-authorize"}><Card title={title} className="glass">
    {!valid ? <Alert type="error" showIcon message="授权请求无效，请从微信助手重新发起。" /> : <div className="ui-stack">
      <Typography.Text>当前 ERP 账号：{username}</Typography.Text>
      <Typography.Text>确认后将为本机微信助手建立登录，不会向助手提供 ERP 密码。</Typography.Text>
      {(!can("wechat.read") || !can("wechat.manage")) && <Alert type="error" message="当前账号没有微信采集权限。" />}
      {action.error && <Alert type="error" showIcon message={action.error.message} />}
      <PermissionButton permission="wechat.manage" disabled={!can("wechat.read")} type="primary" loading={action.pending} onClick={() => void confirm()}>确认连接微信助手</PermissionButton>
    </div>}
  </Card></main>;
}
