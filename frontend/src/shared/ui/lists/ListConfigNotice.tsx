import { Alert, Button } from "antd";
import { useState } from "react";
import { useListConfigStatus } from "@/shared/lib/lists/listColumns";

/** 多张表共用一次配置请求，桌面端只提示一次。 */
export function ListConfigNotice() {
  const { failed, retry } = useListConfigStatus();
  const [pending, setPending] = useState(false);
  if (!failed) return null;
  return <Alert type="warning" showIcon role="alert" className="ui-error-banner"
    message="列表配置加载失败，暂用上次配置或默认列。"
    action={<Button type="link" size="small" loading={pending} onClick={() => {
      setPending(true);
      void retry().finally(() => setPending(false));
    }}>重新加载配置</Button>} />;
}
