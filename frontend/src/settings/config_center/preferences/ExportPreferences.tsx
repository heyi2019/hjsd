import { HelpHint } from "@/shared/ui/HelpHint";
import { Card } from "antd";
import { useSession } from "@/shared/state/session";
import { useState } from "react";
import { PermissionButton } from "@/shared/ui";
import { LedgerExportTemplate } from "@/business/orders/ledger/exporting/LedgerExportTemplate";

export function ExportPreferences() {
  const [open, setOpen] = useState(false);
  const { dataOwnerKey } = useSession();
  return <Card className="glass ui-list-card--summary ui-card-heading-gap-14" title={<><HelpHint label="导出模板" text="导出模板">模板保存在当前浏览器，按账号区分。</HelpHint></>}>
    <p>设置订单台账 CSV 的列名、顺序及文件名前缀。</p>
    <PermissionButton permission="order.export" onClick={() => setOpen(true)}>管理导出模板</PermissionButton>
    {open && <LedgerExportTemplate key={dataOwnerKey} pending={false} onClose={() => setOpen(false)} />}
  </Card>;
}
