import { Card } from "antd";
import { useSession } from "@/shared/state/session";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { WorkbenchLayoutEditor } from "@/workbench/preferences/WorkbenchLayoutEditor";
import { useWorkbenchLayout } from "@/workbench/preferences/useWorkbenchLayout";

export function WorkbenchPreferences() {
  const { dataOwnerKey } = useSession();
  const mobile = useH5Viewport();
  const { layoutKey, layout, saveLayout } = useWorkbenchLayout(dataOwnerKey, mobile);
  return <Card className="glass" title={mobile ? undefined : "首页工作台"}>
    <p>调整当前账号在本浏览器的{mobile ? "手机" : "桌面"}版工作台指标顺序和快捷入口。</p>
    <WorkbenchLayoutEditor key={layoutKey} mobile={mobile} layout={layout} onSave={saveLayout} />
  </Card>;
}
