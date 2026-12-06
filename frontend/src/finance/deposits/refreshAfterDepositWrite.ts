import { appMessage } from "../../shared/ui/appFeedback";

/** 押金写入已成功，刷新失败只提示刷新，不误报写入失败。 */
export async function refreshAfterDepositWrite(load: () => Promise<void>): Promise<void> {
  try {
    await load();
  } catch {
    appMessage.warning("押金已保存，但刷新失败，请手动刷新");
  }
}
