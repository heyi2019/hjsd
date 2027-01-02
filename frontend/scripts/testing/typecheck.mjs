// 独立命令沿用原项目。批次内按生产配置检查应用，测试上下文只补查其余文件。
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const stage = process.argv[2];
if (!["check", "build"].includes(stage)) throw new Error("需要指定 check 或 build");
const batch = process.env.HEIJIN_UI_GUARD_DIR;
const app = "tsconfig.app.json";
const full = "tsconfig.json";
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
// 应用构建与批次检查共用这组约束，测试夹具仍按完整测试项目的配置检查。
const application = batch || stage === "build";
const args = ["-p", application ? app : full];
if (application) args.push("--noUnusedLocals", "--noUnusedParameters");
if (batch) args.push("--incremental", "--tsBuildInfoFile", path.join(batch, "app.tsbuildinfo"));
const result = spawnSync(process.execPath, [tsc, ...args], { stdio: "inherit" });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

if (batch && stage === "check") {
  const { default: ts } = await import("typescript");
  const parse = file => ts.getParsedCommandLineOfConfigFile(path.resolve(file), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(error) {
      throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
    },
  });
  const production = parse(app);
  const tests = parse(full);
  const program = ts.createProgram({ rootNames: tests.fileNames, options: tests.options });
  const diagnostics = [
    ...tests.errors, ...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics(),
    ...program.getSyntacticDiagnostics(),
  ];
  const checked = new Set(production.fileNames);
  for (const file of program.getSourceFiles()) {
    if (!checked.has(file.fileName)) diagnostics.push(...program.getSemanticDiagnostics(file));
  }
  if (diagnostics.length) {
    console.log(ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: name => name, getCurrentDirectory: process.cwd, getNewLine: () => "\n",
    }));
    process.exitCode = 1;
  }
}
