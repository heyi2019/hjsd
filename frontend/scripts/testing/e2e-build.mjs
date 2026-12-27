/** 同一批 E2E 只编译一次。每个预览服务仍拥有自己的目录和助手端口。 */
import { constants, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const shared = resolve(process.env.ERP_E2E_SHARED_BUILD || ".");
if (basename(shared) !== "shared" || !basename(dirname(shared)).startsWith("heijin-e2e-shards-")) {
  throw new Error("缺少本批 E2E 临时目录");
}
const key = "__ERP_E2E_WECHAT_PORT__";
if (process.argv[2] === "build") {
  mkdirSync(shared);
  const { build } = await import("vite");
  await build({
    mode: "e2e",
    logLevel: "warn",
    define: { "import.meta.env.VITE_E2E_WECHAT_PORT": "globalThis." + key },
    build: { outDir: shared, emptyOutDir: false },
  });
} else if (process.argv[2] === "stage") {
  const target = resolve(process.env.ERP_E2E_BUILD_DIR || ".");
  const port = Number(process.env.VITE_E2E_WECHAT_PORT);
  if (dirname(target) !== dirname(shared) || !/^(build-\d+|retry-build)$/.test(basename(target))) {
    throw new Error("分片输出目录不属于本批 E2E");
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535 ||
      [28761, Number(process.env.ERP_E2E_BACKEND_PORT), Number(process.env.ERP_E2E_FRONTEND_PORT)].includes(port)) {
    throw new Error("分片助手端口无效");
  }
  mkdirSync(target);
  cpSync(shared, target, { recursive: true, mode: constants.COPYFILE_FICLONE });
  for (const file of ["index.html", "guest.html"]) {
    const path = join(target, file);
    const html = readFileSync(path, "utf8");
    if (!html.includes("<head>")) throw new Error("E2E 入口缺少 head");
    writeFileSync(path, html.replace("<head>", `<head><script>globalThis.${key}=${port};</script>`));
  }
} else {
  throw new Error("需要指定 build 或 stage");
}
