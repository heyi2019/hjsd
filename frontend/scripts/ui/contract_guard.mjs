import ts from "typescript";
import { rules } from "./guard_rules.mjs";
import { literal, properties } from "./guard_syntax.mjs";

const statusEnums = ["OrderStatus", "InstallmentStatus", "AccountStatus", "PoolStatus", "DepositStatus"];

export function checkContracts(script, page, enums) {
  checkPool(script);
  const { file, imports, strings, declarations, calls, report } = script;
  if (file === "src/shared/api/client.ts") {
    const old = strings.find(n => n.text.includes("127.0.0.1:8000"));
    if (old) report("port", old, "开发端口请使用 8123，移除 8000");
    if (!strings.some(n => n.text.includes("127.0.0.1:8123"))) report("port", null, "补充开发环境 8123 兜底基址");
  }
  if (file === "src/shared/ui/StatusTag.tsx") {
    const labels = declarations.find(n => n.name?.text === "LABELS");
    const keys = properties(labels?.initializer?.properties ?? []);
    for (const name of statusEnums) {
      const block = enums.match(new RegExp('^class ' + name + '\\(StrEnum\\):([\\s\\S]*?)(?=\\n(?:class|def) |(?![\\s\\S]))', "m"));
      const values = [...(block?.[1] ?? "").matchAll(/^\s+[A-Z_0-9]+\s*=\s*["']([A-Z_0-9]+)["']/gm)];
      if (!values.length) report("status-label", labels, "核对后端枚举定义，无法解析 " + name);
      for (const [, value] of values) {
        if (!keys.has(value)) report("status-label", labels, "补充 " + name + "." + value + " 的中文标签");
      }
    }
  }
  if (!page) return;
  const local = declarations.find(n => n.name?.text === "normalizeError");
  if (local) report("normalize-error", local, "移除重复实现，从 shared/api/client 导入 normalizeError");
  else if (!imports.get("normalizeError")?.from.endsWith("shared/api/client")) {
    const call = calls.find(n => ts.isIdentifier(n.expression) && n.expression.text === "normalizeError");
    if (call) report("normalize-error", call, "从 shared/api/client 导入 normalizeError");
  }
}

function checkPool({ file, calls, report }) {
  if (file === rules["shared-pool"].owners) return;
  for (const { expression, arguments: args } of calls) {
    if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== "filter") continue;
    const fn = args[0];
    if (!fn || !ts.isArrowFunction(fn) || !ts.isBinaryExpression(fn.body)) continue;
    const { left, right, operatorToken } = fn.body;
    if (operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && literal(right) === "ACTIVE"
      && ts.isPropertyAccessExpression(left) && left.name.text === "status" && left.expression.getText() === fn.parameters[0]?.name.getText()
      && (left.expression.getText() === "pool" || /(?:\bpools|Pools)$/.test(expression.expression.getText()))) {
      report("shared-pool", expression, "使用 shared/lib/referenceOptions 的 activePoolList");
    }
  }
}
