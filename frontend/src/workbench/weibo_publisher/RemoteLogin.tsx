// 远程登录画面：执行器把第三方登录页实时截图投到 ERP，真人在此点滑块/拖拽，
// 操作经后端代理转发给执行器，登录态留在执行器 profile，登录完即可采集。
import { Alert, Input, Space, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { weiboWorkbenchApi } from "@/shared/api/weiboWorkbench.api";
import "./RemoteLogin.css";

type Platform = "merchant" | "weibo";
type Tab = { tabKey: string; width: number; height: number; url: string };

export function RemoteLogin() {
  const [platform, setPlatform] = useState<Platform>("merchant");
  const [tab, setTab] = useState<Tab | null>(null);
  const [image, setImage] = useState("");
  const [text, setText] = useState("");
  const [loggedIn, setLoggedIn] = useState(false);
  const action = useAsyncAction();
  const drag = useRef<{ x: number; y: number } | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const poll = useRef<number | null>(null);

  const refresh = useCallback(async (key: string) => {
    const snap = await weiboWorkbenchApi.captchaSnapshot(key);
    setImage(`data:image/jpeg;base64,${snap.image}`);
    setTab(t => t ? { ...t, url: snap.url } : t);
    // 登录成功：页面离开登录页。
    const stillLogin = /kejinlianmeng\.com\/u\/login|passport\.weibo\.com\/sso\/signin/.test(snap.url);
    if (!stillLogin) setLoggedIn(true);
  }, []);

  const open = () => void action.run(async () => {
    const t = await weiboWorkbenchApi.captchaOpen(platform);
    setTab(t);
    setLoggedIn(false);
    await refresh(t.tabKey);
    if (poll.current) window.clearInterval(poll.current);
    poll.current = window.setInterval(() => { void refresh(t.tabKey).catch(() => {}); }, 1500);
  });

  useEffect(() => () => { if (poll.current) window.clearInterval(poll.current); }, []);

  // 把显示坐标换算为执行器页面坐标。
  const toPage = (e: React.MouseEvent): { x: number; y: number } => {
    const el = imgRef.current;
    if (!el || !tab) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return {
      x: Math.round((e.clientX - r.left) / r.width * tab.width),
      y: Math.round((e.clientY - r.top) / r.height * tab.height),
    };
  };

  const onDown = (e: React.MouseEvent) => { drag.current = toPage(e); };
  const onUp = async (e: React.MouseEvent) => {
    if (!tab) return;
    const start = drag.current;
    drag.current = null;
    const end = toPage(e);
    if (!start) return;
    const moved = Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
    if (moved < 4) {
      await weiboWorkbenchApi.captchaAction(tab.tabKey, { type: "click", x: end.x, y: end.y });
    } else {
      await weiboWorkbenchApi.captchaAction(tab.tabKey,
        { type: "drag", x: start.x, y: start.y, toX: end.x, toY: end.y });
    }
    await refresh(tab.tabKey).catch(() => {});
  };

  const sendText = () => void action.run(async () => {
    if (!tab || !text) return;
    await weiboWorkbenchApi.captchaAction(tab.tabKey, { type: "type", text });
    setText("");
  });

  return <div className="weibo-remote">
    <ErrorBanner error={action.error} />
    <Space wrap>
      <PermissionButton permission="weibo.use" onClick={() => setPlatform("merchant")}
        type={platform === "merchant" ? "primary" : "default"}>氪金联盟</PermissionButton>
      <PermissionButton permission="weibo.use" onClick={() => setPlatform("weibo")}
        type={platform === "weibo" ? "primary" : "default"}>微博</PermissionButton>
      <PermissionButton permission="weibo.use" onClick={open} loading={action.pending}>打开登录画面</PermissionButton>
    </Space>
    {loggedIn && <Alert type="success" showIcon message="已登录，可以关闭弹窗开始采集。" />}
    <Alert type="info" showIcon message="下面是执行器浏览器的实时画面，直接在此拖拽滑块、点击和输入；账号密码不经过 ERP。" />
    {image ? <img ref={imgRef} className="weibo-remote-screen" src={image} alt="执行器登录画面"
      onMouseDown={onDown} onMouseUp={e => void onUp(e)} /> :
      <div className="weibo-remote-placeholder">点「打开登录画面」加载</div>}
    <div className="weibo-remote-input">
      <Input value={text} onChange={e => setText(e.target.value)} placeholder="输入手机号 / 验证码 / 账号"
        disabled={!tab || action.pending} onPressEnter={sendText} />
      <PermissionButton permission="weibo.use" onClick={sendText} disabled={!tab || !text}>输入</PermissionButton>
    </div>
    <Typography.Text type="secondary">画面每 1.5 秒刷新。滑块请按住拖动，系统会按真人轨迹转发给执行器。</Typography.Text>
  </div>;
}
