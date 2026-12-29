/** 在 frontend 运行 npm run guard。check、build 和样式选测共用此入口。 */
import { loadSources, guardReceipt } from "./guard_sources.mjs";
import { checkOwners } from "./guard_owners.mjs";
import { checkComponents } from "./component_guard.mjs";
import { checkContracts } from "./contract_guard.mjs";
import { checkForms } from "./form_guard.mjs";
import { checkStyles } from "./style_guard.mjs";
import { rules, uiRules, engineeringRules, createReport } from "./guard_rules.mjs";
import { parseScript } from "./guard_syntax.mjs";

function main() {
  const mode = process.argv[2] ?? "--all";
  if (!["--all", "--ui", "--engineering"].includes(mode)) throw Error("未知守卫参数 " + mode);
  const ui = mode !== "--engineering", engineering = mode !== "--ui";
  const input = loadSources();
  const receipt = mode === "--all" ? guardReceipt(input) : undefined;
  if (receipt?.matches()) {
    console.log(`UI 守卫通过：复用本次流程相同输入的检查结果（${input.pages.length} 个页面文件）。`);
    return;
  }

  const { failures, fail } = createReport();
  checkOwners(input, !ui ? engineeringRules : !engineering ? uiRules : rules, fail);
  const pages = new Set(input.pages);
  let wired = 0;
  for (const file of input.scripts) {
    if (file.endsWith(".test.tsx")) continue;
    const text = input.sources.get(file);
    if (file.endsWith(".ts") && file !== "src/shared/api/client.ts" && !text.includes("filter")) continue;
    const script = parseScript(file, text, fail);
    if (ui) checkComponents(script, pages.has(file));
    if (engineering) checkContracts(script, pages.has(file), input.enums);
    if (ui && file.endsWith(".tsx")) wired += checkForms(script, input.fixedPurposes);
  }
  if (ui && !wired) fail("form-scope", "src", 1, "未识别到已接线的表单，请检查配置识别规则");
  const required = ui ? ["src/main.tsx"] : [];
  if (engineering) required.push("src/shared/api/client.ts", "src/shared/ui/StatusTag.tsx");
  for (const file of required) {
    if (!input.sources.has(file)) fail("guard-input", file, 1, "缺少共享入口，请同步检查路径");
  }
  if (ui) checkStyles(input, fail);

  const order = new Intl.Collator("zh-CN", { numeric: true });
  failures.sort(order.compare);
  if (failures.length) {
    console.error(`${ui ? "UI 构建" : "工程"}守卫未通过（${failures.length} 项）：`);
    console.error(failures.join("\n"));
    process.exitCode = 1;
    return;
  }
  receipt?.save();
  if (ui) console.log(`UI 守卫通过：${input.pages.length} 个页面文件，${Object.keys(uiRules).length} 条规则。`);
  if (engineering) console.log(`工程守卫通过：${Object.keys(engineeringRules).length} 条规则。`);
}

main();
