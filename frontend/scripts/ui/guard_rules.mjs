import {
  CONFIRM_BUTTON_OWNER, CONFIRM_API_OWNER, DATE_OWNER, FORM_OWNER, MODAL_OWNERS,
  POOL_OWNER, REGISTRATION_OWNER, SEARCH_OWNER, SELECT_OWNER,
} from "./guard_owners.mjs";

// 所有规则统一阻断。页面、视图和脚本的边界见 guard_sources，样式按文件和端别分派。
const block = (scope, section, owners) => ({ scope, section, owners, level: "error" });
export const engineeringRules = {
  "shared-pool": block("脚本", "5", POOL_OWNER),
  "normalize-error": block("页面", "8.1"),
  port: block("API 客户端", "8.1"),
  "status-label": block("StatusTag 与后端枚举", "5"),
};
export const uiRules = {
  "shared-confirm": block("脚本", "9", new Set([CONFIRM_BUTTON_OWNER, CONFIRM_API_OWNER])),
  "loading-feedback": block("视图", "5"),
  "shared-modal": block("视图", "0.3", MODAL_OWNERS),
  "registration-template": block("PC 业务视图", "0.3"),
  "shared-registration": block("视图", "0.3", REGISTRATION_OWNER),
  "shared-date": block("视图", "5", DATE_OWNER),
  "count-kind": block("页面", "3"),
  "pc-toolbar-search": block("PC 视图", "5", SEARCH_OWNER),
  "no-antd-statistic": block("页面", "5"),
  "no-antd-tag": block("页面", "5"),
  "keyboard-button": block("视图", "8"),
  "no-raw-button": block("页面", "5"),
  "no-raw-table": block("页面", "5"),
  "no-raw-select": block("视图", "5", SELECT_OWNER),
  "no-inline-style": block("视图", "10", SELECT_OWNER),
  "form-scope": block("视图", "0.3", FORM_OWNER),
  "css-media": block("双端 CSS", "0.2"),
  "css-token": block("双端 CSS", "10"),
  "css-keyframes": block("双端 CSS", "7"),
  "style-alias": block("双端 CSS", "2"),
  "responsive-fallback": block("前端入口", "0.1"),
  "guard-input": block("共享入口和基础定义", "8.1"),
  "font-standard": block("双端字号基准", "3"),
  "size-standard": block("双端间距和控件尺寸", "4"),
  "layout-gap": block("双端布局令牌", "4"),
  "stack-gap": block("共享堆叠布局", "4"),
  "pc-toolbar-layout": block("PC 工具栏", "5"),
  "pc-token-owner": block("PC CSS", "0.1"),
  "pc-font-token": block("PC CSS", "3"),
  "pc-font-size": block("PC CSS", "3"),
  "h5-font-size": block("H5 CSS", "0.2"),
  "h5-font-token": block("H5 CSS", "3"),
  "h5-desktop-token": block("H5 CSS", "0.2"),
  "h5-spacing": block("H5 CSS", "4"),
  "h5-row-actions": block("H5 行操作", "0.2"),
  "h5-layout": block("H5 导航和双列布局", "0.2"),
  "h5-viewport": block("响应式导航", "0.2"),
};

export const rules = { ...uiRules, ...engineeringRules };

export function createReport() {
  const failures = [];
  function fail(id, file, line, message) {
    const rule = Object.hasOwn(rules, id) ? rules[id] : block("未登记规则", "8.1");
    failures.push(`  [${id}] ${file}:${line} → ${message}（${rule.scope}，UI设计规范.md §${rule.section}）`);
  }
  return { failures, fail };
}
