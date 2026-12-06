import { appMessage } from "../../shared/ui/appFeedback";

/** 资金写入已成功，刷新失败只提示刷新，不误报写入失败。 */
export async function refreshAfterFinanceWrite(load: () => Promise<void>, message = "资金操作已保存，但刷新失败，请手动刷新"): Promise<void> {
  try {
    await load();
  } catch {
    appMessage.warning(message);
  }
}
