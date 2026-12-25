import { HelpHint } from "@/shared/ui/HelpHint";
import { Card } from "antd";
import { useSession } from "@/shared/state/session";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { WorkbenchLayoutEditor } from "@/workbench/preferences/WorkbenchLayoutEditor";
import { useWorkbenchLayout } from "@/workbench/preferences/useWorkbenchLayout";

export function WorkbenchPreferences() {
  const { dataOwnerKey } = useSession();
  const mobile = useH5Viewport();
  const { layoutKey, layout, saveLayout } = useWorkbenchLayout(dataOwnerKey, mobile);
  return <Card className="glass" title={<><HelpHint label="首页工作台" text="首页工作台">布局按账号保存在当前浏览器，手机和桌面分别生效。</HelpHint></>}>
    <p>调整工作台指标顺序和快捷入口。</p>
    <WorkbenchLayoutEditor key={layoutKey} mobile={mobile} layout={layout} onSave={saveLayout} />
  </Card>;
}
