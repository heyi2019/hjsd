import { Card, Collapse, Typography } from "antd";
import projectVersion from "../../../../VERSION?raw";
import h5Version from "@h5/VERSION?raw";
import publishedVersions from "virtual:version-history";
import "./VersionHistoryPanel.css";

const displayVersion = (version: string) => `V${version.trim().replace(/^v/i, "")}`;

export function VersionHistoryPanel() {
  return (
    <div className="ui-stack version-history">
      <Card className="glass" title={<h2 className="ui-card-heading">当前版本</h2>}>
        <section className="version-history__current" aria-label="当前版本">
          <div className="version-history__version">
            <span>ERP 系统</span>
            <strong>{displayVersion(projectVersion)}</strong>
            <small>电脑端版本</small>
          </div>
          <div className="version-history__version">
            <span>H5 手机端</span>
            <strong>{displayVersion(h5Version)}</strong>
            <small>手机端独立版本</small>
          </div>
        </section>
      </Card>
      <Card className="glass" title={<h2 className="ui-card-heading">发布记录</h2>}>
        {publishedVersions.length ? <Collapse
          className="version-history__list"
          ghost
          defaultActiveKey={[publishedVersions[0].version]}
          items={publishedVersions.map((record, index) => ({
            key: record.version,
            label: <div className="version-history__record-title">
              <div className="version-history__record-version">
                <strong>{record.version}</strong>
                {index === 0 && <span className="version-history__latest">最近发布</span>}
                {record.h5Version && <span className="version-history__h5">H5 {record.h5Version}</span>}
              </div>
              <time dateTime={`${record.date}T${record.time}+08:00`}>{record.date} {record.time.slice(0, 5)}</time>
            </div>,
            children: record.highlights.length
              ? <ul className="version-history__details">{record.highlights.map((item, itemIndex) => <li key={`${record.version}-${itemIndex}`}>{item}</li>)}</ul>
              : <Typography.Text type="secondary">暂无更新说明</Typography.Text>,
          }))}
        /> : <Typography.Text type="secondary">暂无已发布记录</Typography.Text>}
      </Card>
    </div>
  );
}
