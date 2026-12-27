import MagicString from "magic-string";
import { parseAst, type Plugin } from "vite";

// 在 Vite 去掉 TS 和 JSX 后处理静态具名导入。保留真实组件及其依赖，避免每个隔离环境求值整个图标库。
export function directIconImports(code: string) {
  if (!code.includes("@ant-design/icons")) return;
  const output = new MagicString(code);
  for (const node of parseAst(code).body) {
    if (node.type !== "ImportDeclaration" || node.source.value !== "@ant-design/icons"
      || node.attributes?.length || !node.specifiers.length) continue;
    const imports: string[] = [];
    for (const spec of node.specifiers) {
      if (spec.type !== "ImportSpecifier" || spec.imported.type !== "Identifier"
        || !/^[A-Z][A-Za-z0-9]*(Outlined|Filled|TwoTone)$/.test(spec.imported.name)) break;
      imports.push(`import ${spec.local.name} from "@ant-design/icons/es/icons/${spec.imported.name}";`);
    }
    // 混合导入、命名空间和工具方法保持包入口的原有语义。
    if (imports.length !== node.specifiers.length) continue;
    const { start, end } = node as typeof node & { start: number; end: number };
    output.overwrite(start, end, imports.join("\n"));
  }
  if (output.hasChanged()) return { code: output.toString(), map: output.generateMap({ hires: true }) };
}

export function iconImportsPlugin(): Plugin {
  return {
    name: "test-direct-icon-imports",
    transform(code, id) {
      if (/\/frontend\/(src|H5)\/.*\.[jt]sx?$/.test(id)) return directIconImports(code);
    },
  };
}
