import { useEffect } from "react";
import { getBackendVersion } from "../shared/api/client";
import { startConnectionRecovery } from "../shared/reload/connectionRecovery";
import { appMessage } from "../shared/ui/appFeedback";

const key = "erp-connection";

export function ConnectionNotice() {
  useEffect(() => {
    const stop = startConnectionRecovery(getBackendVersion, (state) => {
      if (state === "disconnected") {
        appMessage.open({ key, type: "warning", content: "连接中断，正在自动重连…", duration: 0 });
      } else {
        appMessage.open({ key, type: "success", content: "连接已恢复", duration: 2 });
      }
    });
    return () => {
      stop();
      appMessage.destroy(key);
    };
  }, []);
  return null;
}
