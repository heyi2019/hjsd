/** 仅排除新旧版本均为纯类型声明的 API 类型文件。无法证明时保留运行时检查。 */
import { readFileSync } from "node:fs";
import ts from "typescript";

function declarationsOnly(source) {
  const file = ts.createSourceFile("api.ts", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  return !file.parseDiagnostics.length && file.statements.length > 0 && file.statements.every(node =>
    ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)
    || (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly)
    || (ts.isExportDeclaration(node) && node.isTypeOnly));
}

const versions = JSON.parse(readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify(versions.map(pair => pair.every(declarationsOnly))));
