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
    <Space wrap size="middle">
      {(["merchant", "weibo"] as const).map(platform => {
        const name = names[platform];
        const merchant = platform === "merchant";
        const result = results[platform];
        return <section key={platform} aria-label={name}>
          <Space wrap>
            <PermissionButton permission="weibo.settings" disabled={busy} aria-label={name + "助手登录"}
              icon={merchant ? <ShopOutlined /> : <WeiboOutlined />}
              loading={active?.target.platform === platform} onClick={() => start(platform)}>
              {merchant ? "氪金联盟登录" : "微博扫码登录"}
            </PermissionButton>
            {local && <>
              <PermissionButton permission="weibo.settings" disabled={busy}
                loading={opening === platform} aria-label={name + "用 Chrome 打开官网"}
                onClick={() => void openWebsite(platform)}>Chrome 打开官网</PermissionButton>
              <PermissionButton permission="weibo.settings" disabled={busy} loading={checking === platform}
                aria-label={"检查" + name + "登录状态"} onClick={() => void check(platform)}>检查状态</PermissionButton>
            </>}
            {result !== undefined && <span role="status">
              <StatusTag status={result ? "success" : "default"} label={result ? "已登录" : "未登录"} />
            </span>}
          </Space>
        </section>;
      })}
    </Space>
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
