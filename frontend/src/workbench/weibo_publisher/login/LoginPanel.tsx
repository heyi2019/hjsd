import { HelpHint } from "@/shared/ui/HelpHint";
import { ShopOutlined, WeiboOutlined } from "@ant-design/icons";
import { Alert, Space } from "antd";
import { createPortal } from "react-dom";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { StatusTag } from "@/shared/ui/StatusTag";
import { OfficialWindow } from "./OfficialWindow";
import { names, useOfficialLogin } from "./useOfficialLogin";
import "./LoginPanel.css";

export function LoginPanel() {
  const { active, blocked, checking, error, image, local, opening, openWebsite, ready, results, start, check } = useOfficialLogin();
  const busy = !!active || !!checking || !!opening;
  return <div className="weibo-login">
    {!local && <Alert type="info" showIcon message="请在电脑上启动微博助手，登录当前 ERP 账号并选择相同工作室。采集和发布由这台电脑执行，定时采集期间请保持助手在线。" />}
    <div className="weibo-login__accounts">
      {(["merchant", "weibo"] as const).map(platform => {
        const name = names[platform];
        const merchant = platform === "merchant";
        const running = active?.target.platform === platform;
        const result = results[platform];
        const status = checking === platform ? "检查中" : running ? (ready ? "等待验证" : "连接中")
          : result === undefined ? "未检查" : result ? "已登录" : "未登录";
        return <section key={platform} className="weibo-login__account" aria-label={name}>
          <div className="weibo-login__identity">
            {merchant ? <ShopOutlined aria-hidden /> : <WeiboOutlined aria-hidden />}
            <strong>{name}</strong>
            <span aria-live="polite">助手 <StatusTag status={status} label={status}
              color={running || checking === platform ? "processing" : result ? "success" : "default"} /></span>
          </div>
          <span className="weibo-login__scope">{merchant ? <><HelpHint label="助手登录" text="助手登录">自动采集使用此登录。</HelpHint>供本机助手执行采集</> : "登录保存在运行微博助手的电脑上，请用本人微博扫码"}</span>
          <Space wrap>
            {local ? <PermissionButton permission="weibo.settings" disabled={busy}
              loading={opening === platform} aria-label={name + "用 Chrome 打开官网"}
              onClick={() => void openWebsite(platform)}>Chrome 打开官网</PermissionButton> :
              <PermissionButton permission="weibo.settings" href={merchant ? "https://kejinlianmeng.com/panel" : "https://weibo.com/"}
                target="_blank" rel="noopener noreferrer" aria-label={name + "打开官网"}>打开官网</PermissionButton>}
            <PermissionButton permission="weibo.settings" type="primary" disabled={busy} aria-label={name + "助手登录"}
              loading={running} onClick={() => start(platform)}>助手登录</PermissionButton>
            <PermissionButton permission="weibo.settings" disabled={busy} loading={checking === platform}
              aria-label={"检查" + name + "登录状态"} onClick={() => void check(platform)}>检查状态</PermissionButton>
          </Space>
        </section>;
      })}
    </div>
    {active && <div className="weibo-login__progress">
      <span role="status">{names[active.target.platform]} · {!ready ? "正在连接官网" : active.popup ? "请在助手窗口完成验证"
        : "请在下方官网完成验证"}，窗口有效期 5 分钟。</span>
      <Space wrap>
        {active.popup && <PermissionButton permission="weibo.settings" onClick={active.showHere}>在本页继续验证</PermissionButton>}
        <PermissionButton permission="weibo.settings" onClick={() => active.stop()}>关闭登录窗口</PermissionButton>
      </Space>
    </div>}
    {error && <Alert type="warning" showIcon message={error} action={blocked && !active ?
      <PermissionButton permission="weibo.settings" onClick={() => start(blocked, true)}>在本页打开{names[blocked]}官网</PermissionButton> : undefined} />}
    {active && !active.popup && <OfficialWindow platform={active.target.platform} image={image} send={active.send} />}
    {active?.popup && createPortal(<OfficialWindow platform={active.target.platform} image={image}
      send={active.send} />, active.popup.document.body)}
  </div>;
}
