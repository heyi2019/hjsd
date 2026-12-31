import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

// 只接收取消前已结束的完整模块。取消中的 worker 即使退出成功也不签发整层通过。
export default class WarmReporter {
  actual = [];
  passed = [];
  next = 0;
  cases = {};
  reused = 0;
  onInit(ctx) {
    this.ctx = ctx;
    this.plan = process.env.HEIJIN_VITEST_CASES;
    this.rows = this.plan ? JSON.parse(readFileSync(this.plan, "utf8")) : {};
    this.report = process.env.HEIJIN_WEB_REPORT;
    delete process.env.HEIJIN_WEB_REPORT;
    this.expected = JSON.parse(process.env.HEIJIN_WEB_EXPECTED ?? "null");
    delete process.env.HEIJIN_WEB_EXPECTED;
    this.queue = JSON.parse(process.env.HEIJIN_WARM_QUEUE ?? "null");
    delete process.env.HEIJIN_WARM_QUEUE;
  }
  verify(stage, files, partial = false) {
    const observed = new Set(files);
    const wanted = new Set(this.expected);
    const missing = partial ? [] : this.expected.filter(file => !observed.has(file));
    const extra = files.filter(file => !wanted.has(file));
    const duplicates = files.filter((file, i) => files.indexOf(file) !== i);
    if (missing.length || extra.length || duplicates.length || wanted.size !== this.expected.length) {
      this.invalid = true;
      throw new Error(`预热${stage}清单不符：计划 ${this.expected.length}，实际 ${files.length}，` +
        `缺少 [${missing}]，多出 [${extra}]，重复 [${duplicates}]`);
    }
  }
  onTestRunStart(specs) {
    if (this.expected) this.verify("收集", specs.map(spec => relative(this.ctx.config.root, spec.moduleId)));
  }
  onTestModuleEnd(mod) {
    if (this.cancelled) return;
    const file = relative(this.ctx.config.root, mod.moduleId);
    this.actual.push(file);
    const tests = [...mod.children.allTests()];
    const reused = new Set();
    const row = this.rows[file];
    if (row) {
      const key = createHash("sha256").update(file).digest("hex");
      const receipt = this.plan + "." + key;
      if (existsSync(receipt)) {
        const ids = JSON.parse(readFileSync(receipt, "utf8"));
        for (const test of tests) {
          if (ids.includes(test.id) && row.reuse.includes(test.name) && test.result().state === "skipped") {
            reused.add(test.id);
          }
        }
        if (ids.length !== reused.size || ids.length !== row.reuse.length) {
          this.invalid = true;
          throw new Error("前端用例复用与收集清单不符 " + file);
        }
        this.reused += reused.size;
        // 套件级钩子失败不能给其中的节点补签。
        const clean = !mod.errors().length && [...mod.children.allSuites()].every(suite => !suite.errors().length);
        this.cases[file] = clean
          ? tests.filter(t => reused.has(t.id) || t.result().state === "passed").map(t => t.name)
          : [];
      }
    }
    if (mod.state() === "passed" && tests.length &&
        tests.every(t => t.result().state === "passed" || reused.has(t.id))) {
      this.passed.push(file);
    }
    if (!this.queue || Date.now() < this.next) return;
    this.next = Date.now() + 1500;
    const [dir, commit, marker] = this.queue;
    try {
      if (JSON.parse(readFileSync(join(dir, "pending.json"), "utf8")).commit !== commit) {
        execFileSync("python3", [join(this.ctx.config.root, "scripts/ops/release/warm_scheduler.py")], {
          timeout: 15000, env: { ...process.env, HEIJIN_WARM_QUEUE: JSON.stringify(this.queue) },
        });
      }
    } catch { /* 队列不存在或正在更新时正常继续 */ }
    if (existsSync(marker)) {
      this.cancelled = true;
      void this.ctx.cancelCurrentRun("keyboard-input");
    }
  }
  onTestRunEnd(modules, errors, reason) {
    if (this.invalid) return;
    if (this.expected) {
      writeFileSync(this.report + ".actual.json", JSON.stringify(this.actual));
      this.verify("执行", this.actual, this.cancelled);
      if (reason === "passed" && !this.cancelled) this.verify("通过", this.passed);
      console.log(`预热清单核对：计划 ${this.expected.length}，执行 ${this.actual.length}，通过 ${this.passed.length}`);
    }
    if (!errors.length && (reason !== "interrupted" || this.cancelled)) {
      if (this.plan) {
        writeFileSync(this.report + ".cases", JSON.stringify(this.cases));
        console.log("前端文件内用例复用 " + this.reused + " 条");
      }
      writeFileSync(this.report, JSON.stringify(this.passed));
    }
  }
}
