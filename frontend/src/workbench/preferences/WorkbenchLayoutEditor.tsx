import { HelpHint } from "@/shared/ui/HelpHint";
import { moveAdjacent } from "@/shared/lib/moveAdjacent";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { ArrowDownOutlined, ArrowUpOutlined, SettingOutlined } from "@ant-design/icons";
import { Alert, Checkbox, Drawer, Space, Typography } from "antd";
import { ShortcutIcon } from "../quick-access/ShortcutIcon";
import { useState, type ReactNode } from "react";
import { useSession } from "../../shared/state/session";
import { defaultLayout, defaultMobileLayout, orderedMetrics, shortcutGroups, type WorkbenchLayout } from "./workbenchLayout";
import "./WorkbenchLayoutEditor.css";

export function WorkbenchLayoutEditor({ layout, mobile, onSave }: {
  layout: WorkbenchLayout; mobile: boolean; onSave: (next: WorkbenchLayout) => void;
}) {
  const { can } = useSession();
  // 首次打开前不构造抽屉，关闭时保留 null 让抽屉完成动画和焦点恢复。
  const [draft, setDraft] = useState<WorkbenchLayout | null>();
  const [error, setError] = useState("");
  const trigger = <button type="button" className="workbench-layout-button" aria-label="自定义工作台"
      title="自定义工作台" aria-haspopup="dialog" aria-expanded={!!draft}
      onClick={() => { setError(""); setDraft(layout); }}>
      <SettingOutlined aria-hidden />{!mobile && <span className="workbench-layout-label"> 自定义工作台</span>}
    </button>;
  if (draft === undefined) return trigger;
  const current = draft ?? layout;
  const allMetrics = orderedMetrics(current, mobile, can("report.read"));
  const metrics = allMetrics.filter(item => !item.id.includes("overdue"));
  const exceptions = allMetrics.filter(item => item.id.includes("overdue"));
  const groups = shortcutGroups(can, mobile, current);
  const visibleCount = (items: { id: string }[]) => items.filter(item => !current.hidden.includes(item.id)).length;
  const shortcuts = groups.flatMap(group => group.items);
  const move = (index: number, delta: -1 | 1) => {
    const ids = moveAdjacent(metrics.map(item => item.id), index, delta);
    if (ids) setDraft({ ...current, metrics: [...ids, ...exceptions.map(item => item.id)] });
  };
  const toggle = ({ id, label }: { id: string; label: string }, icon?: ReactNode) => (
    <Checkbox key={id} checked={!current.hidden.includes(id)} onChange={event => setDraft({
      ...current, hidden: event.target.checked ? current.hidden.filter(key => key !== id) : [...current.hidden, id],
    })}>{icon}{label}</Checkbox>
  );
  const arrows = (items: { id: string; label: string }[], index: number, field: "groups" | "shortcuts") =>
    <Space>{([-1, 1] as const).map(delta => <button key={delta} type="button" className="workbench-layout-button"
      disabled={!items[index + delta]} aria-label={(delta < 0 ? "上移" : "下移") + items[index].label + (field === "groups" ? "分组" : "入口")}
      onClick={() => {
        const ids = moveAdjacent(items.map(entry => entry.id), index, delta);
        if (!ids) return;
        const order = field === "groups" ? ids : groups.flatMap(group =>
          group.items === items ? ids : group.items.map(item => item.id));
        setDraft({ ...current, [field]: order });
      }}>
      {delta < 0 ? <ArrowUpOutlined aria-hidden /> : <ArrowDownOutlined aria-hidden />}
    </button>)}</Space>;
  const save = () => {
    try {
      onSave(current);
      setDraft(null);
    } catch {
      setError("无法保存工作台布局，请检查浏览器的本地存储权限。");
    }
  };
  return <>
    {trigger}
    <Drawer title={<OverlayTitle icon={<SettingOutlined />}><HelpHint label="自定义工作台" text="自定义工作台">布局仅保存在当前浏览器，按账号区分。手机和桌面独立保存。</HelpHint></OverlayTitle>} rootClassName={mobile ? undefined : "desktop-layout-editor"}
      width={mobile ? undefined : 480} open={!!draft} onClose={() => setDraft(null)} destroyOnClose
      footer={<div className="workbench-layout-line">
        <button type="button" className="workbench-layout-button" onClick={() => setDraft(mobile ? defaultMobileLayout : defaultLayout)}>恢复默认</button>
        <Space>
          <button type="button" className="workbench-layout-button" onClick={() => setDraft(null)}>取消</button>
          <button type="button" className="workbench-layout-button workbench-layout-save" onClick={save}>保存布局</button>
        </Space>
      </div>}>
      {error && <Alert type="error" message={error} />}
      {!mobile && <Typography.Text type="secondary">勾选要显示的项目，用箭头调整指标、快捷分组和入口顺序。</Typography.Text>}
      <Typography.Title level={5}>{mobile ? <HelpHint label="业务总览" text="业务总览">前两项直接展示，其余指标折叠显示。</HelpHint> : "业务总览"}{!mobile && <span className="layout-count">显示 {visibleCount(metrics)}/{metrics.length}</span>}</Typography.Title>
      {metrics.map((item, index) => <div className={mobile ? "workbench-layout-line" : "workbench-layout-line layout-metric"} key={item.id}>
        {!mobile && <span className="layout-index" aria-hidden>{String(index + 1).padStart(2, "0")}</span>}
        {toggle(item)}
        <Space>
          {([-1, 1] as const).map(delta => <button key={delta} type="button" className="workbench-layout-button"
            disabled={!metrics[index + delta]} aria-label={(delta < 0 ? "上移" : "下移") + item.label}
            onClick={() => move(index, delta)}>
            {delta < 0 ? <ArrowUpOutlined aria-hidden /> : <ArrowDownOutlined aria-hidden />}
          </button>)}
        </Space>
      </div>)}
      {!!exceptions.length && <Typography.Title level={5}>异常概览</Typography.Title>}
      {exceptions.map(item => <div className="workbench-layout-line" key={item.id}>{toggle(item)}</div>)}
      {!!groups.length && <Typography.Title level={5}>快捷入口{!mobile && <span className="layout-count">显示 {visibleCount(shortcuts)}/{shortcuts.length}</span>}</Typography.Title>}
      {groups.map((group, index) => <div key={group.id} className="layout-shortcut-group">
        <div className="workbench-layout-line"><Typography.Text type="secondary">{group.label}</Typography.Text>{arrows(groups, index, "groups")}</div>
        {group.items.map((item, i) => <div className="workbench-layout-line" key={item.id}>
          {toggle(item, <ShortcutIcon id={item.id} mobile={mobile} />)}
          {group.items.length > 1 && arrows(group.items, i, "shortcuts")}
        </div>)}
      </div>)}
    </Drawer>
  </>;
}
