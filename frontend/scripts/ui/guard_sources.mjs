import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import postcss from "postcss";
import { version as cssTreeVersion } from "css-tree";
import { COMPONENT_ROOTS } from "./guard_owners.mjs";

export function loadSources() {
  const sources = new Map();
  const scripts = [];
  function visit(directory) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const file = directory + "/" + item.name;
      if (item.isDirectory()) visit(file);
      else if (/\.(css|tsx?)$/.test(file)) {
        sources.set(file, readFileSync(file, "utf8"));
        if (!file.endsWith(".css")) scripts.push(file);
      }
    }
  }
  visit("src");
  visit("H5");
  const toolbarFile = "src/shared/ui/toolbar/toolbarSizes.json";
  sources.set(toolbarFile, readFileSync(toolbarFile, "utf8"));
  const purposeFile = "src/shared/forms/fixedFormPurposes.json";
  sources.set(purposeFile, readFileSync(purposeFile, "utf8"));
  const fixedPurposes = new Set(Object.keys(JSON.parse(sources.get(purposeFile))));
  const jsx = scripts.filter(file => file.endsWith(".tsx") && !file.endsWith(".test.tsx"));
  return {
    sources, scripts, fixedPurposes,
    pages: jsx.filter(file => !COMPONENT_ROOTS.some(root => file.startsWith(root))),
    views: jsx.filter(file => !file.includes("src/test")),
    enums: readFileSync("../backend/app/domain/enums.py", "utf8"),
  };
}

// 独立命令不使用缓存。发布和 CI 只在自己的批次目录内共享无提示的通过结果。
export function guardReceipt({ sources, enums }) {
  const dir = process.env.HEIJIN_UI_GUARD_DIR;
  if (!dir) return;
  const hash = createHash("sha256");
  function add(name, text) {
    hash.update(JSON.stringify([name, text.length])).update(text);
  }
  add(process.cwd(), [process.version, postcss().version, cssTreeVersion, ts.version].join("/"));
  add("enums.py", enums);
  for (const [file, text] of sources) add(file, text);
  for (const name of readdirSync(import.meta.dirname).sort()) {
    if (name.endsWith(".mjs") && !name.startsWith("ux-")) {
      add(name, readFileSync(join(import.meta.dirname, name), "utf8"));
    }
  }
  const digest = hash.digest("hex");
  const file = join(dir, "ui-guard.sha256");
  return {
    matches: () => existsSync(file) && readFileSync(file, "utf8") === digest,
    save: () => writeFileSync(file, digest, { mode: 0o600 }),
  };
}
