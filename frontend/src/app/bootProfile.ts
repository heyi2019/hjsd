import { prepareSummaryEntry } from "../workbench/overview/summaryEntry";
import { optionSetsApi } from "../shared/api/options.api";
import { prepareInitialProfile } from "../shared/state/initialProfile";

// 入口与提前执行的模块共用浏览器模块实例，只交接一次首次身份读取。
export const initialProfile = prepareInitialProfile(() => {
  if (window.location.hash !== "#/workbench") return;
  prepareSummaryEntry();
  // 期间配置与统计并行。仅预读同一工作室的 GET，仍由词典和期间组件校验、恢复。
  if (document.querySelector("script[data-workbench-expanded]")) {
    void optionSetsApi.list().catch(() => undefined);
  }
});

// 已登录的桌面根地址最终由 AppShell 跳到工作台。提前统一地址，让身份完成时即可交接当期汇总。
if (initialProfile && (!location.hash || location.hash === "#/") &&
    window.matchMedia("(min-width: 961px) and (min-height: 501px)").matches) {
  try {
    history.replaceState(history.state, "", "#/workbench");
  } catch {
    // 受限浏览器仍走 AppShell 原有的默认路由。
  }
}
