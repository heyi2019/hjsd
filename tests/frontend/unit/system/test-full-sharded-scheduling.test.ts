import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runParallelJobs, watchTestProgress } from "../../../../frontend/scripts/testing/test-full-sharded-scheduling.mjs";
import { fastTests, quickTests } from "../../../../frontend/scripts/testing/test-layers.mjs";

describe("全量回归层调度", () => {
  it("仅用例进展能续期，静默、持续输出和正常退出均有边界", () => {
    vi.useFakeTimers();
    try {
      const expire = vi.fn();
      const idle = watchTestProgress(100, expire);
      vi.advanceTimersByTime(90);
      idle.output("··");
      vi.advanceTimersByTime(90);
      idle.output("普通·日志");
      expect(expire).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10);
      expect(expire).toHaveBeenCalledWith("无进展", 100);
      const busy = watchTestProgress(100, expire);
      for (let i = 0; i < 3; i++) {
        vi.advanceTimersByTime(90);
        busy.output("·");
      }
      vi.advanceTimersByTime(30);
      expect(expire).toHaveBeenLastCalledWith("总时长", 300);
      watchTestProgress(100, expire).stop();
      vi.advanceTimersByTime(500);
      expect(expire).toHaveBeenCalledTimes(2);
      const warm = watchTestProgress(100, expire, true);
      for (let i = 0; i < 6; i++) {
        vi.advanceTimersByTime(90);
        warm.output("·");
      }
      expect(expire).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(60);
      expect(expire).toHaveBeenLastCalledWith("总时长", 600);
      watchTestProgress(100, expire, true);
      vi.advanceTimersByTime(100);
      expect(expire).toHaveBeenLastCalledWith("无进展", 100);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fast 与 quick 同时启动，并保留各层完成结果", async () => {
    const events: string[] = [];
    const run = async (name: string, _args: string[], _timeout: number, options: { buffered?: boolean }) => {
      events.push(`${name}:start:${options.buffered ? "buffered" : "direct"}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push(`${name}:end`);
    };

    const failures = await runParallelJobs(
      [
        ["fast", ["fast"], 60_000],
        ["quick", ["quick"], 150_000],
      ],
      run,
    );

    expect(events.slice(0, 2)).toEqual(["fast:start:buffered", "quick:start:buffered"]);
    expect(events.slice(2)).toEqual(["fast:end", "quick:end"]);
    expect(failures).toEqual([]);
  });

  describe.skipIf(process.platform === "win32")("进程组调度", () => {
    it("React 预热只执行未命中文件，收集和完成清单须逐项一致", () => {
      const root = mkdtempSync(join(tmpdir(), "heijin-react-plan-"));
      try {
        const scripts = join(root, "frontend/scripts/testing");
        const bin = join(root, "bin");
        mkdirSync(scripts, { recursive: true });
        mkdirSync(bin);
        for (const file of ["test-full-sharded.mjs", "test-full-sharded-scheduling.mjs", "test-layers.mjs", "warm-reporter.mjs"]) {
          copyFileSync(fileURLToPath(new URL(`../../../../frontend/scripts/testing/${file}`, import.meta.url)), join(scripts, file));
        }
        const react = Array.from({ length: 124 }, (_, i) => `tests/frontend/module/React${i}.test.tsx`);
        for (const path of [fastTests[0], quickTests[0], ...react]) {
          mkdirSync(dirname(join(root, path)), { recursive: true });
          writeFileSync(join(root, path), "");
        }
        const plan = join(root, "plan.json");
        const report = join(root, "react.json");
        writeFileSync(plan, JSON.stringify({ directory: root, hits: [fastTests[0], quickTests[0], ...react.slice(0, 111)] }));
        writeFileSync(join(bin, "npm"), '#!/bin/sh\nexec "$TEST_NODE" scripts/testing/mock-run.mjs "$@"\n', { mode: 0o755 });
        writeFileSync(join(scripts, "mock-run.mjs"), `
          import Reporter from "./warm-reporter.mjs";
          import { resolve } from "node:path";
          const reporter = new Reporter();
          reporter.onInit({config:{root:resolve("..")}});
          const modules = process.argv.slice(2).filter(p => p.startsWith("tests/")).map(path => ({
            moduleId:resolve("..", path), state:() => "passed",
            children:{ allTests:() => [{result:() => ({state:"passed"})}] }
          }));
          const wrong = {...modules[0], moduleId:resolve("../tests/frontend/module/React0.test.tsx")};
          if (process.env.SCENARIO === "extra") modules.push(wrong);
          reporter.onTestRunStart(modules);
          if (process.env.SCENARIO === "swap") modules[0] = wrong;
          if (process.env.SCENARIO === "duplicate") modules[0] = modules[1];
          if (process.env.SCENARIO === "missing") modules.pop();
          for (const mod of modules.reverse()) reporter.onTestModuleEnd(mod);
          reporter.onTestRunEnd(modules, [], "passed");
        `);
        const run = (scenario: string) => spawnSync(process.execPath, [join(scripts, "test-full-sharded.mjs"), "--all"], {
          cwd: join(root, "frontend"), encoding: "utf8", timeout: 10_000,
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_NODE: process.execPath, SCENARIO: scenario,
            HEIJIN_COMMIT_WARMUP: "1", HEIJIN_WEB_PLAN: plan, HEIJIN_WARM_QUEUE: undefined },
        });
        for (const scenario of ["extra", "swap", "duplicate", "missing"]) {
          const failed = run(scenario);
          expect(failed.status).toBe(1);
          expect(failed.stderr).toContain(scenario === "extra" ? "收集清单不符" : "执行清单不符");
          expect(existsSync(report)).toBe(false);
        }
        const result = run("ok");
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(readFileSync(report, "utf8")).sort()).toEqual(react.slice(111).sort());
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 30_000);

    it.each(["test:fast", "test:react"])("%s 失败后跳过后续重型层", (failedJob) => {
      const root = mkdtempSync(join(tmpdir(), "heijin-test-scheduling-"));
      try {
        const scripts = join(root, "frontend/scripts/testing");
        const bin = join(root, "bin");
        mkdirSync(scripts, { recursive: true });
        mkdirSync(bin);
        for (const file of ["test-full-sharded.mjs", "test-full-sharded-scheduling.mjs", "test-layers.mjs"]) {
          copyFileSync(fileURLToPath(new URL(`../../../../frontend/scripts/testing/${file}`, import.meta.url)), join(scripts, file));
        }
        for (const file of [fastTests[0], quickTests[0]]) {
          mkdirSync(dirname(join(root, file)), { recursive: true });
          writeFileSync(join(root, file), "");
        }
        const npm = join(bin, "npm");
        writeFileSync(npm, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$JOB_LOG"\ncase "$*" in *"$FAILED_JOB"*) exit 1;; esac\nprintf "Test Files  1 passed (1)\\n Tests  2 passed (2)\\n"\n');
        chmodSync(npm, 0o755);
        const log = join(root, "jobs.log");
        const result = spawnSync(process.execPath, [join(scripts, "test-full-sharded.mjs"), "--all"], {
          cwd: join(root, "frontend"),
          env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, JOB_LOG: log, FAILED_JOB: failedJob, HEIJIN_COMMIT_WARMUP: "0" },
          encoding: "utf8",
          timeout: 10_000,
        });
        expect(result.status).toBe(1);
        const jobs = readFileSync(log, "utf8");
        expect(jobs).toContain("test:fast");
        expect(jobs).toContain("test:quick");
        if (failedJob === "test:fast") expect(jobs).not.toContain("test:react");
        else expect(jobs).toContain("test:react");
        expect(jobs).not.toContain("test:react-deep");
        expect(result.stderr).toContain("跳过");
        const warmLog = join(root, "warm.log");
        const warm = spawnSync(process.execPath, [join(scripts, "test-full-sharded.mjs"), "--all"], {
          cwd: join(root, "frontend"), encoding: "utf8", timeout: 10_000,
          env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, JOB_LOG: warmLog,
            FAILED_JOB: failedJob, HEIJIN_COMMIT_WARMUP: "1" },
        });
        expect(warm.status).toBe(1);
        const continued = readFileSync(warmLog, "utf8");
        expect(warm.stdout).toContain("预热各层串行");
        expect(continued.indexOf("test:fast")).toBeLessThan(continued.indexOf("test:quick"));
        expect(continued).toContain("test:react ");
        expect(continued).toContain("test:react-deep");
        expect(warm.stderr).not.toContain("跳过");
        if (failedJob === "test:react") {
          expect(result.stdout).toContain("==> 前端分层 fast files=1 tests=2");
          expect(result.stdout).not.toContain("==> 前端分层 react ");
          const head = "a".repeat(40);
          const git = join(bin, "git");
          writeFileSync(git, `#!/bin/sh\necho ${head}\n`);
          chmodSync(git, 0o755);
          const report = join(root, "report.md");
          const output = join(root, "gate.log");
          const evidence = join(root, "layers.json");
          const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
          writeFileSync(report, "| 前端分层 fast | 通过 |");
          writeFileSync(output, result.stdout);
          writeFileSync(evidence, JSON.stringify({ fast: {
            stage: "前端分层 fast", context: { commit: head }, report, log: output,
            log_sha256: sha(output), report_sha256: sha(report),
          } }));
          const resume = () => spawnSync(process.execPath, [
            join(scripts, "test-full-sharded.mjs"), "--all", "--layer-evidence=" + evidence,
          ], {
            cwd: join(root, "frontend"), encoding: "utf8", timeout: 10_000,
            env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, JOB_LOG: log, FAILED_JOB: "none" },
          });
          writeFileSync(log, "");
          expect(resume().status).toBe(0);
          const resumed = readFileSync(log, "utf8");
          expect(resumed).not.toContain("test:fast");
          expect(resumed).toContain("test:quick");
          expect(resumed).toContain("test:react-deep");
          writeFileSync(output, "changed");
          expect(resume().stderr).toContain("分层证据已变化");
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it.each(["timeout", "signal"])("测试层 %s 后连同子进程结束", async (reason) => {
      const root = mkdtempSync(join(tmpdir(), "heijin-test-timeout-"));
      const pidFile = join(root, "worker.pid");
      let workerPid = 0;
      let controller: ChildProcess | undefined;
      const alive = (pid: number) => {
        try { process.kill(pid, 0); return true; } catch { return false; }
      };
      try {
        const scripts = join(root, "frontend/scripts/testing");
        const bin = join(root, "bin");
        mkdirSync(scripts, { recursive: true });
        mkdirSync(bin);
        for (const file of ["test-full-sharded.mjs", "test-full-sharded-scheduling.mjs", "test-layers.mjs"]) {
          const source = fileURLToPath(new URL(`../../../../frontend/scripts/testing/${file}`, import.meta.url));
          if (file === "test-full-sharded.mjs") {
            writeFileSync(join(scripts, file), readFileSync(source, "utf8").replace("quick: 150_000", "quick: 1_200"));
          } else copyFileSync(source, join(scripts, file));
        }
        for (const file of [fastTests[0], quickTests[0]]) {
          mkdirSync(dirname(join(root, file)), { recursive: true });
          writeFileSync(join(root, file), "");
        }
        const npm = join(bin, "npm");
        writeFileSync(npm, `#!/bin/sh
  case "$*" in *test:quick*)
    "$TEST_NODE" -e 'require("fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)' "$PID_FILE" >/dev/null 2>&1
    ;;
  esac
  `);
        chmodSync(npm, 0o755);
        let stderr = "";
        controller = spawn(process.execPath, [join(scripts, "test-full-sharded.mjs"), "--all"], {
          cwd: join(root, "frontend"),
          env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, PID_FILE: pidFile, TEST_NODE: process.execPath },
          stdio: ["ignore", "ignore", "pipe"],
        });
        controller.stderr!.on("data", (chunk) => { stderr += chunk.toString(); });
        const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
          controller!.on("close", (code, signal) => resolve({ code, signal }));
        });
        for (let retry = 0; retry < 100 && !existsSync(pidFile); retry++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        workerPid = Number(readFileSync(pidFile, "utf8"));
        if (reason === "signal") controller.kill("SIGTERM");
        const result = await done;
        expect(result.code, stderr).toBe(reason === "timeout" ? 1 : 143);
        for (let retry = 0; retry < 40 && alive(workerPid); retry++) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(alive(workerPid)).toBe(false);
      } finally {
        if (controller && controller.exitCode === null && controller.signalCode === null) controller.kill("SIGKILL");
        if (workerPid && alive(workerPid)) process.kill(workerPid, "SIGKILL");
        rmSync(root, { recursive: true, force: true });
      }
    }, 10_000);
  });
});

describe("测试耗时诊断", () => {
  it.skipIf(process.platform === "win32")("仅对指定提交以来变更的前端测试计时", () => {
    const root = mkdtempSync(join(tmpdir(), "heijin-since-timing-"));
    try {
      const frontend = join(root, "frontend");
      const source = join(frontend, "src/index.ts");
      const changed = join(root, "tests/frontend/unit/system/example.test.ts");
      const bin = join(root, "bin");
      mkdirSync(dirname(source), { recursive: true });
      mkdirSync(dirname(changed), { recursive: true });
      mkdirSync(bin);
      writeFileSync(source, "original\n");
      writeFileSync(changed, "original\n");
      const git = (...args: string[]) => {
        const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
      };
      git("init", "-q");
      git("add", "frontend/src/index.ts", "tests/frontend/unit/system/example.test.ts");
      git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "initial");
      writeFileSync(changed, "changed\n");
      const fake = join(root, "vitest.cjs");
      writeFileSync(fake, `
const fs = require('node:fs');
fs.writeFileSync(process.env.TIMING_ARGS, process.argv.join('\\n'));
const output = process.argv.find((arg) => arg.startsWith('--outputFile.json=')).split('=')[1];
fs.writeFileSync(output, JSON.stringify({ testResults: [{ name: 'sample.test.ts', startTime: 1000, endTime: 1001, assertionResults: [{ title: 'sample', duration: 1, status: 'passed' }] }] }));
`);
      const npx = join(bin, "npx");
      writeFileSync(npx, '#!/bin/sh\nexec "$TEST_NODE" "$FAKE_VITEST" "$@"\n');
      chmodSync(npx, 0o755);
      const log = join(root, "args");
      const script = fileURLToPath(new URL("../../../../frontend/scripts/testing/test-timing.mjs", import.meta.url));
      const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, TEST_NODE: process.execPath,
        FAKE_VITEST: fake, TIMING_ARGS: log, TMPDIR: root };
      const run = (commit: string) => spawnSync(process.execPath, [script, "--project", "fast", "--since", commit],
        { cwd: frontend, env, encoding: "utf8", timeout: 10_000 });
      const selected = run("HEAD");
      expect(selected.status, selected.stderr).toBe(0);
      expect(readFileSync(log, "utf8")).toContain("tests/frontend/unit/system/example.test.ts");

      writeFileSync(changed, "original\n");
      writeFileSync(source, "changed\n");
      rmSync(log);
      const noTests = run("HEAD");
      expect(noTests.status, noTests.stderr).toBe(0);
      expect(noTests.stdout).toContain("没有更改的前端测试文件");
      expect(existsSync(log)).toBe(false);
      const invalid = run("not-a-commit");
      expect(invalid.status).not.toBe(0);
      expect(invalid.stderr).toContain("无法获取变更");
      expect(existsSync(log)).toBe(false);

      rmSync(changed);
      const deleted = run("HEAD");
      expect(deleted.status, deleted.stderr).toBe(0);
      expect(deleted.stdout).toContain("没有更改的前端测试文件");
      expect(existsSync(log)).toBe(false);
      const untracked = join(root, "tests/frontend/unit/system/new.test.ts");
      writeFileSync(untracked, "new\n");
      const added = run("HEAD");
      expect(added.status, added.stderr).toBe(0);
      expect(readFileSync(log, "utf8")).toContain("tests/frontend/unit/system/new.test.ts");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("分析已有报告时保留原始报告和计时信息", () => {
    const root = mkdtempSync(join(tmpdir(), "heijin-existing-timing-"));
    try {
      const script = fileURLToPath(new URL("../../../../frontend/scripts/testing/test-timing.mjs", import.meta.url));
      const report = JSON.stringify({ testResults: [{ name: "sample.test.ts", startTime: 1000, endTime: 1010,
        assertionResults: [{ title: "sample", duration: 10, status: "passed" }] }] });
      const withoutExtension = join(root, "report");
      writeFileSync(withoutExtension, report);
      const first = spawnSync(process.execPath, [script, "--from", withoutExtension], { encoding: "utf8" });
      expect(first.status, first.stderr).toBe(0);
      expect(readFileSync(withoutExtension, "utf8")).toBe(report);
      expect(existsSync(`${withoutExtension}.summary.json`)).toBe(false);

      const withExtension = join(root, "report.json");
      const summary = join(root, "report.summary.json");
      const originalSummary = JSON.stringify({ project: "quick", wallSeconds: 42, cpuSeconds: 12 });
      writeFileSync(withExtension, report);
      writeFileSync(summary, originalSummary);
      const second = spawnSync(process.execPath, [script, "--from", withExtension], { encoding: "utf8" });
      expect(second.status, second.stderr).toBe(0);
      expect(second.stdout).toContain("project=quick");
      expect(second.stdout).toContain("wall=42.0");
      expect(second.stdout).toContain("cpu=12.0");
      expect(readFileSync(summary, "utf8")).toBe(originalSummary);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "darwin")("测试成功时不把系统资源统计错误当作测试失败", () => {
    const root = mkdtempSync(join(tmpdir(), "heijin-test-timing-"));
    try {
      const bin = join(root, "bin");
      mkdirSync(bin);
      const fake = join(root, "vitest.cjs");
      writeFileSync(fake, `
const fs = require('node:fs');
const output = process.argv.find((arg) => arg.startsWith('--outputFile.json=')).split('=')[1];
fs.writeFileSync(output, JSON.stringify({ testResults: [{ name: 'sample.test.ts', startTime: 1000, endTime: 1001, assertionResults: [{ title: 'sample', duration: 1, status: 'passed' }] }] }));
`);
      const npx = join(bin, "npx");
      writeFileSync(npx, '#!/bin/sh\nexec "$TEST_NODE" "$FAKE_VITEST" "$@"\n');
      chmodSync(npx, 0o755);
      const script = fileURLToPath(new URL("../../../../frontend/scripts/testing/test-timing.mjs", import.meta.url));
      const result = spawnSync(process.execPath, [script, "--project", "fast"], {
        cwd: root,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, TEST_NODE: process.execPath, FAKE_VITEST: fake, TMPDIR: root },
        encoding: "utf8",
        timeout: 10_000,
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("TIMING_TOTAL files=1 tests=1");
      expect(result.stderr).not.toContain("vitest 退出码");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
