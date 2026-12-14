import { SettingOutlined } from "@ant-design/icons";
import { Alert, Checkbox, Drawer, Space, Typography } from "antd";
import { useState } from "react";
import { useSession } from "../../shared/state/session";
import { defaultLayout, orderedMetrics, shortcutGroups, type WorkbenchLayout } from "./workbenchLayout";
import "./WorkbenchLayoutEditor.css";

export function WorkbenchLayoutEditor({ layout, mobile, onSave }: {
  layout: WorkbenchLayout; mobile: boolean; onSave: (next: WorkbenchLayout) => void;
}) {
  const { can } = useSession();
  const [draft, setDraft] = useState<WorkbenchLayout | null>(null);
  const [error, setError] = useState("");
  const current = draft ?? layout;
  const metrics = orderedMetrics(current, mobile, can("report.read"));
  const groups = shortcutGroups(can, mobile);
  const move = (index: number, delta: number) => {
    const ids = metrics.map(item => item.id);
    const target = index + delta;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    setDraft({ ...current, metrics: ids });
  };
  const toggle = ({ id, label }: { id: string; label: string }) => (
    <Checkbox key={id} checked={!current.hidden.includes(id)} onChange={event => setDraft({
      ...current, hidden: event.target.checked ? current.hidden.filter(key => key !== id) : [...current.hidden, id],
    })}>{label}</Checkbox>
  );
  const save = () => {
    try {
      onSave(current);
      setDraft(null);
    } catch {
      setError("无法保存工作台布局，请检查浏览器的本地存储权限。");
    }
  };
  return <>
    <button type="button" className="workbench-layout-button" onClick={() => { setError(""); setDraft(layout); }}>{!mobile && <SettingOutlined aria-hidden />} 自定义工作台</button>
    <Drawer title="自定义工作台" open={!!draft} onClose={() => setDraft(null)} destroyOnClose
      footer={<div className="workbench-layout-line">
        <button type="button" className="workbench-layout-button" onClick={() => setDraft(defaultLayout)}>恢复默认</button>
        <Space>
          <button type="button" className="workbench-layout-button" onClick={() => setDraft(null)}>取消</button>
          <button type="button" className="workbench-layout-button workbench-layout-save" onClick={save}>保存布局</button>
        </Space>
      </div>}>
      {error && <Alert type="error" message={error} />}
      <Typography.Text type="secondary">仅保存在当前浏览器，按账号区分。手机和桌面布局独立保存。</Typography.Text>
      <Typography.Title level={5}>业务总览</Typography.Title>
      {mobile && <p>前两项直接展示，其余指标折叠显示。</p>}
      {metrics.map((item, index) => <div className="workbench-layout-line" key={item.id}>
        {toggle(item)}
        <Space>
          {[-1, 1].map(delta => <button key={delta} type="button" className="workbench-layout-button"
            disabled={!metrics[index + delta]} aria-label={(delta < 0 ? "上移" : "下移") + item.label}
            onClick={() => move(index, delta)}>{delta < 0 ? "↑" : "↓"}</button>)}
        </Space>
      </div>)}
      {!!groups.length && <Typography.Title level={5}>快捷入口</Typography.Title>}
      {groups.map(group => <div key={group.id} className="workbench-layout-line">
        <Typography.Text type="secondary">{group.label}</Typography.Text>
        <Space wrap>{group.items.map(toggle)}</Space>
      </div>)}
    </Drawer>
  </>;
}
