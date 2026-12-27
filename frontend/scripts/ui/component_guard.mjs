import {
  DATE_OWNER, FILTER_TAGS, MODAL_OWNERS, POOL_OWNER, READ_ONLY_BUTTONS,
  REGISTRATION_OWNER, SEARCH_OWNER, SELECT_OWNER,
} from "./guard_exceptions.mjs";

/** 计数语义的 label：必须显式 kind: "count"，否则被 MoneyText 渲染成 "1.00"。 */
const countPatterns = [
  "资金池数量", "订单总数",
  "待处理", "TH 未闭环", "在库 / 分期中", "在库账号", "已售", "客户总数",
  "启用中", "已停用", "合约数", "逾期合约", "归集总数", "待结算", "订单数",
].map(label => [label, new RegExp(`label: "${label}",[\\s\\S]{0,160}?amount:`, "g")]);

// 规则 2~4：页面不得绕过组件库
const BANNED = [
  ["no-antd-statistic", (t) => t.includes("<Statistic"), "须用 StatCard / StatRow"],
  ["no-antd-tag", (t) => /<Tag[ >]/.test(t), "须用 StatusTag"],
  ["no-raw-button", (t) => /<Button(?![\w.])/.test(t), "写操作须用 PermissionButton 权限门控"],
  // 禁止裸 <Table>：注意「标签后紧跟空格/尖括号」的写法会被 JSX 多行排版绕过
  // （`<Table` 换行接属性时其后是换行符，旧正则 `[ >]` 不匹配）——2026-11 实测
  // 三处裸表因此从未被本规则拦到。改用「标签名后不得紧跟标识符字符」判定。
  ["no-raw-table", (t) => /<Table(?![\w.])/.test(t), "须用 DataTable 统一列表壳"],
];
const rawAntdSelectRe = /import\s*\{[^{}]*?\bSelect(?:\s+as\s+\w+)?\s*(?=,|\})[^{}]*\}\s*from\s*["']antd["']/;

export function checkComponents({ sources, pages, views, scripts }, fail) {
  // 弹窗必须通过共享入口分派端别，避免新业务窗口直接使用 antd Modal。
  for (const file of scripts) {
    if (!file.endsWith(".tsx") || file.endsWith(".test.tsx") || MODAL_OWNERS.has(file)) continue;
    const code = sources.get(file).replace(/\/\*[\s\S]*?\*\//g, "");
    if (file.startsWith("src/") && !file.startsWith("src/shared/ui/modals/")
      && /className\s*=\s*["'][^"']*\b(?:registration-design-summary|registration-summary|registration-history-title|registration-actions|business-registration-section__title)\b/.test(code)) {
      fail("registration-template", file + " → 使用 RegistrationSummary、RegistrationHistoryTitle、RegistrationActions 或 BusinessRegistrationSection");
    }
    if (/import\s*\{[^}]*\bModal\b[^}]*\}\s*from\s*["']antd["']/.test(code)) {
      fail("shared-modal", file + " → 使用 BusinessRegistrationModal、BusinessActionModal、FeatureModal 或 ConfirmDialog");
    }
  }

  // 规则 1：计数型指标必须显式 kind: "count"
  for (const file of pages) {
    const text = sources.get(file);
    for (const [label, pattern] of countPatterns) {
      for (const hit of text.matchAll(pattern)) {
        const segment = text.slice(hit.index, hit.index + hit[0].length);
        if (!/kind:\s*("count"|'count'|\{"count"\})/.test(segment)) {
          fail("count-kind", `${file} → label: "${label}" 缺 kind: "count"`);
        }
      }
    }
  }

  for (const [rule, probe, hint] of BANNED) {
    for (const file of pages) {
      let text = sources.get(file);
      if (rule === "no-raw-button") {
        for (const button of READ_ONLY_BUTTONS.get(file) ?? []) text = text.replace(button, "");
      }
      if (rule === "no-antd-tag") {
        for (const tag of FILTER_TAGS.get(file) ?? []) text = text.replace(tag, "");
      }
      if (probe(text)) {
        fail(rule, `${file} ${hint}`);
      }
    }
  }
  for (const file of views) {
    if (file === SELECT_OWNER) continue;
    const text = sources.get(file);
    if (file.startsWith("src/") && file !== SEARCH_OWNER
      && /<Input\.Search[\s/>]/.test(text.replace(/\/\*[\s\S]*?\*\//g, ""))) {
      fail("pc-toolbar-search", `${file} → 列表搜索须复用 shared/ui/filters/SearchInput，见 UI 设计规范 §0`);
    }
    if (rawAntdSelectRe.test(text)) {
      fail("no-raw-select", `${file} → 请从 shared/ui 引用 Select，不要直接引用 antd Select`);
    }
  }

  // 只检查可明确识别的重复写法。区间选择器和历史停用记录仍由调用方处理。
  for (const file of scripts) {
    const code = sources.get(file);
    if (file !== POOL_OWNER && /\.filter\(\(pool\) => pool\.status === "ACTIVE"\)/.test(code)) {
      fail("shared-pool", `${file} → 使用 shared/lib/referenceOptions 的 activePoolList`);
    }
    if (file !== DATE_OWNER && /<DatePicker[\s/>]/.test(code)) {
      fail("shared-date", `${file} → 单日期输入使用 DateField`);
    }
    if (file !== REGISTRATION_OWNER && /<BusinessActionModal\b[^]*?<BusinessRegistrationForm\b[^]*?<\/BusinessActionModal>/.test(code)) {
      fail("shared-registration", `${file} → 登记表弹窗使用 BusinessRegistrationModal`);
    }
  }
}
