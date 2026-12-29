import { H5DisclosureGroup } from "@h5/shared/ui/H5Disclosure";
import { DesktopOutlined, MobileOutlined } from "@ant-design/icons";
import { Segmented, Typography } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { ReleasePlatform } from "@/shared/api/versionHistory.api";
import { useVersionHistory } from "./useVersionHistory";
import "./VersionHistoryPanel.css";

const deviceIcons = { pc: DesktopOutlined, h5: MobileOutlined };
const featureName = /资金总览|资金账户|对账差异|订单详情|订单列表|统计卡|工作台|库存记录|收支明细|客户联系方式|更新通知|权限配置|工资明细|业务字典|分润规则|经营报表|发布记录/;

function updateKind(text: string) {
  if (/修复|修正|纠正|解决/.test(text)) return "修复";
  return /新增|首次支持|新上线|(?:^|[^不])支持/.test(text) ? "新增" : "优化";
}

function ReleaseDetail({ text }: { text: string }) {
  const kind = updateKind(text);
  const feature = featureName.exec(text);
  return <li>
    <span className="version-history__kind" data-kind={kind}>{kind}</span>
    <span>{feature ? <>
      {text.slice(0, feature.index)}<strong>{feature[0]}</strong>{text.slice(feature.index + feature[0].length)}
    </> : text}</span>
  </li>;
}

export function VersionHistoryPanel({ visible = true }: { visible?: boolean } = {}) {
  const mobile = useH5Viewport();
  const device = mobile ? "h5" : "pc";
  const [selection, setSelection] = useState<ReleasePlatform>();
  const view = selection ?? device;
  const { cards, records, awaitingConfirmation } = useVersionHistory(visible, view);
  const switcher = <Segmented<ReleasePlatform> aria-label="发布范围" block={mobile} value={view} onChange={setSelection}
    options={[{ label: "PC", value: "pc" }, { label: "H5", value: "h5" }]} />;

  return (
    <div className="ui-stack version-history">
      <ListCard className="settings-record-card" headingLevel={2} title="当前版本">
        <section className="version-history__current" aria-label="当前版本">
          {cards.map(({ id, title, version, updatedAt }) => {
            const Icon = deviceIcons[id];
            return <div key={id} className={`version-history__version version-history__version--${id}`}>
              <Icon aria-hidden className="version-device" />
              <div className="version-history__device">{title}{device === id && <b>当前设备</b>}</div>
              <strong>{version}</strong>
              <small title="更新时间">{updatedAt ? `${updatedAt}${mobile ? "" : " 更新"}` : "更新时间待确认"}</small>
            </div>;
          })}
        </section>
      </ListCard>
      <ListCard className="settings-record-card" headingLevel={2} title="发布记录" extra={mobile ? undefined : switcher}>
        {mobile && switcher}
        {awaitingConfirmation && <Typography.Text type="secondary">当前版本的发布记录尚未确认</Typography.Text>}
        {records.length ? <H5DisclosureGroup mobile={mobile} className="version-history__list"
          ghost desktopOpenKey={records[0].version}
          items={records.map((record, index) => ({
            key: record.version,
            label: <div className="version-history__record-title">
              <div className="version-history__record-version">
                <strong>{record.label}</strong>
                {index === 0 && !awaitingConfirmation && <span className="version-history__latest">最近发布</span>}
              </div>
              <time dateTime={`${record.date}T${record.time}+08:00`}>{record.date} {record.time.slice(0, 5)}</time>
            </div>,
            children: <ol className="version-history__details">{record.highlights.map((text, itemIndex) =>
              <ReleaseDetail key={itemIndex} text={text} />)}</ol>,
          }))}
        /> : <Typography.Text type="secondary">暂无已发布记录</Typography.Text>}
      </ListCard>
    </div>
  );
}
