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
