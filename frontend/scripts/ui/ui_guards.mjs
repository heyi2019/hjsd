/** 在 frontend 运行 npm run guard。check、build 和样式选测共用此入口。 */
import { loadSources, guardReceipt } from "./guard_sources.mjs";
import { checkExceptions } from "./guard_exceptions.mjs";
import { checkComponents } from "./component_guard.mjs";
import { checkContracts } from "./contract_guard.mjs";
import { checkForms } from "./form_guard.mjs";
import { checkStyles } from "./style_guard.mjs";

// 只有这里登记的规则可降为提示。新增或拼写未知的规则默认阻断。
const advisoryRules = new Set([
  "no-antd-statistic", "no-antd-tag", "no-raw-button", "no-raw-table", "no-raw-select",
  "normalize-error", "stack-gap", "no-inline-style", "style-alias", "responsive-fallback", "form-scope",
]);

function main() {
  const input = loadSources();
  const receipt = guardReceipt(input);
  if (receipt?.matches()) {
    console.log(`UI 守卫通过：复用本次流程相同输入的检查结果（${input.pages.length} 个页面文件）。`);
    return;
  }

  const failures = [];
  const advisories = [];
  function fail(rule, detail) {
    const target = advisoryRules.has(rule) ? advisories : failures;
    target.push(`  [${rule}] ${detail}`);
  }
  for (const check of [checkExceptions, checkComponents, checkContracts, checkStyles, checkForms]) {
    check(input, fail);
  }

  if (advisories.length) {
    console.warn(`UI 守卫提示（${advisories.length} 项，不阻断构建）：`);
    console.warn(advisories.join("\n"));
  }
  if (failures.length) {
    console.error(`UI 构建守卫未通过（${failures.length} 项）：`);
    console.error(failures.join("\n"));
    process.exitCode = 1;
    return;
  }
  if (!advisories.length) receipt?.save();
  console.log(`UI 守卫通过：${input.pages.length} 个页面文件，构建阻断规则与规范提示规则均完成检查。`);
}

main();
