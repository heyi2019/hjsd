import { captureApiSession, normalizeError } from "../api/client";
import { downloadBlob } from "../api/download";
import { appMessage } from "../ui/appFeedback";
import { useAsyncAction } from "./useAsyncAction";
import { useMountedRef } from "./useMountedRef";

type ExportResult = Blob | { blob: Blob; onDownloaded: () => void };

/** 下载和反馈只属于发起导出的用户、团队及挂载周期。 */
export function useFileExport() {
  const action = useAsyncAction();
  const mounted = useMountedRef();

  async function downloadExport(request: () => Promise<ExportResult>, filename: () => string, inline = false) {
    if (!mounted.current) return;
    if (action.isPending()) return "正在导出，请稍候";
    const current = captureApiSession();
    return action.run(async () => {
      try {
        const result = await request();
        if (!mounted.current || !current()) return;
        const file = result && "blob" in result ? result.blob : result;
        if (!file?.size) throw new Error("导出文件为空，请重试");
        downloadBlob(file, filename());
        if ("onDownloaded" in result) result.onDownloaded();
      } catch (error) {
        if (!mounted.current || !current()) return;
        const message = normalizeError(error).message;
        if (inline) return message;
        appMessage.error(message);
      }
    });
  }

  return { downloadExport, exporting: action.pending };
}
