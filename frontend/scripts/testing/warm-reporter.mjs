import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

// 只接收取消前已结束的完整模块。取消中的 worker 即使退出成功也不签发整层通过。
export default class WarmReporter {
  passed = [];
  next = 0;
  onInit(ctx) {
    this.ctx = ctx;
    this.report = process.env.HEIJIN_WEB_REPORT;
    delete process.env.HEIJIN_WEB_REPORT;
    this.queue = JSON.parse(process.env.HEIJIN_WARM_QUEUE ?? "null");
    delete process.env.HEIJIN_WARM_QUEUE;
  }
  onTestModuleEnd(mod) {
    if (this.cancelled) return;
    const tests = [...mod.children.allTests()];
    if (mod.state() === "passed" && tests.length && tests.every(t => t.result().state === "passed")) {
      this.passed.push(relative(this.ctx.config.root, mod.moduleId));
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
    if (!errors.length && (reason !== "interrupted" || this.cancelled)) {
      writeFileSync(this.report, JSON.stringify(this.passed));
    }
  }
}
