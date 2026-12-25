import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Card } from "antd";
import { useSession } from "@/shared/state/session";
import { useState } from "react";
import { PermissionButton } from "@/shared/ui";
import { LedgerExportTemplate } from "@/business/orders/ledger/LedgerExportTemplate";

export function ExportPreferences() {
  const mobile = useH5Viewport();
  const [open, setOpen] = useState(false);
  const { dataOwnerKey } = useSession();
  return <Card className="glass" title={mobile ? undefined : "导出模板"}>
    <p>设置订单台账 CSV 的列名、顺序及文件名前缀。模板保存在当前浏览器，按账号区分。</p>
    <PermissionButton permission="order.export" onClick={() => setOpen(true)}>管理导出模板</PermissionButton>
    {open && <LedgerExportTemplate key={dataOwnerKey} pending={false} close={() => setOpen(false)} />}
  </Card>;
}
