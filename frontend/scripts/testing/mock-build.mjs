import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, loadEnv, preview, version } from "vite";

const root = fileURLToPath(new URL("../../", import.meta.url));
const inputs = [
  "src", "H5", "public", "index.html", "guest.html", "vite.config.ts", "tsconfig.json", "tsconfig.app.json",
  "scripts/versionHistoryPlugin.ts", "scripts/loginStylesPlugin.ts", "scripts/bootAssetsPlugin.ts", "scripts/testing/mock-build.mjs", "package.json", "../package.json",
  "../package-lock.json", "../node_modules/.package-lock.json", "../patches", "../VERSION", "../docs/版本管理.md",
  "../desktop/workbench/weibo_publisher", ".env", ".env.local", ".env.e2e", ".env.e2e.local",
];

// 按内容核对，覆盖未提交修改和新增、删除、重命名。清单不写入环境变量原文。
export function digest(base, paths, settings = {}) {
  const sum = createHash("sha256").update(JSON.stringify(settings));
  function visit(path) {
    const file = join(base, path);
    sum.update(JSON.stringify(path));
    if (!existsSync(file)) return void sum.update("absent");
    const info = lstatSync(file);
    if (info.isDirectory()) {
      sum.update("directory");
      for (const entry of readdirSync(file).sort()) visit(join(path, entry));
    } else {
      if (!info.isFile()) throw new Error("构建输入不是普通文件 " + path);
      sum.update(createHash("sha256").update(readFileSync(file)).digest());
    }
  }
  paths.forEach(visit);
  return sum.digest("hex");
}

function fingerprint() {
  const env = loadEnv("e2e", root);
  return digest(root, inputs, {
    node: process.version, platform: process.platform, arch: process.arch, vite: version,
    mode: process.env.NODE_ENV, env: Object.entries(env).sort(),
  });
}

export function validBuild(dir, key) {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    return manifest.key === key && existsSync(join(dir, "site/index.html"))
      && manifest.output === digest(dir, ["site"]);
  } catch {
    return false;
  }
}

async function prepare() {
  const parent = resolve(root, "../outputs/mock-ui-cache");
  mkdirSync(parent, { recursive: true });
  const key = fingerprint();
  const dir = join(parent, key);
  if (validBuild(dir, key)) {
    console.log("Mock 构建缓存命中", key.slice(0, 12));
    return dir;
  }
  const tmp = mkdtempSync(join(parent, ".building-"));
  try {
    console.log("Mock 重新构建", key.slice(0, 12));
    await build({ root, mode: "e2e", logLevel: "error", build: { outDir: join(tmp, "site"), emptyOutDir: true } });
    if (fingerprint() !== key) throw new Error("构建期间源文件发生变化，请重试");
    const entry = join(tmp, "site/index.html");
    writeFileSync(entry, readFileSync(entry,"utf8").replace("</head>", '<meta name="erp-ui-build" content="' + key + '"></head>'));
    writeFileSync(join(tmp, "manifest.json"), JSON.stringify({ key, output: digest(tmp, ["site"]) }));
    if (existsSync(dir)) {
      if (validBuild(dir, key)) return dir;
      renameSync(dir, join(tmp, "invalid"));
      rmSync(join(tmp, "invalid"), { recursive: true });
    }
    try {
      renameSync(tmp, dir);
    } catch (error) {
      if (!validBuild(dir, key)) throw error;
    }
    return dir;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.env.VITE_API_BASE = "/api";
  process.env.NODE_ENV ||= "production";
  const dir = await prepare();
  // 不加载业务 Vite 代理配置。缓存仅供 Mock 预览，不供生产构建或数据库联调使用。
  await preview({ configFile: false, root, build: { outDir: join(dir, "site") },
    preview: { host: "127.0.0.1", port: Number(process.argv[2]), strictPort: true } });
}
