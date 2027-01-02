import { orderedMetrics, shortcutGroups } from "@/workbench/preferences/workbenchLayout";
import { HelpHint } from "@/shared/ui/HelpHint";
import { Card } from "antd";
import { useSession } from "@/shared/state/session";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { WorkbenchLayoutEditor } from "@/workbench/preferences/WorkbenchLayoutEditor";
import { useWorkbenchLayout } from "@/workbench/preferences/useWorkbenchLayout";

export function WorkbenchPreferences() {
  const { dataOwnerKey, can } = useSession();
  const mobile = useH5Viewport();
  const { layoutKey, layout, saveLayout } = useWorkbenchLayout(dataOwnerKey, mobile);
  const metrics = orderedMetrics(layout, mobile, can("report.read"));
  const shortcuts = shortcutGroups(can, mobile).flatMap(group => group.items);
  const count = (items: { id: string }[]) => items.filter(item => !layout.hidden.includes(item.id)).length;
  return <Card className="glass ui-list-card--summary ui-card-heading-gap-14" title={<><HelpHint label="首页工作台" text="首页工作台">布局按账号保存在当前浏览器，手机和桌面分别生效。</HelpHint></>}>
    <p role="status">{mobile ? "手机端" : "电脑端"}已显示 {count(metrics)} / {metrics.length} 个指标、{count(shortcuts)} / {shortcuts.length} 个快捷入口。</p>
    <WorkbenchLayoutEditor key={layoutKey} mobile={mobile} layout={layout} onSave={saveLayout} />
  </Card>;
}
