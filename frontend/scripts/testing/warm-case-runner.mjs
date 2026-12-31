import { TestRunner } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { createHash } from "node:crypto";

// 先核对实际收集的完整集合，再将有通过记录的唯一节点标为跳过。
export default class WarmCaseRunner extends TestRunner {
  onCollected(files) {
    const plan = process.env.HEIJIN_VITEST_CASES;
    const rows = JSON.parse(readFileSync(plan, "utf8"));
    const flatten = suite => suite.tasks.flatMap(t => t.type === "suite" ? flatten(t) : [t]);
    for (const file of files) {
      const path = relative(this.config.root, file.filepath);
      const row = rows[path];
      if (!row) continue;
      const tests = flatten(file);
      if (tests.length !== Object.keys(row.keys).length ||
          new Set(tests.map(t => t.name)).size !== tests.length ||
          tests.some(t => t.mode !== "run" || !Object.hasOwn(row.keys, t.name))) continue;
      const reused = tests.filter(t => row.reuse.includes(t.name));
      for (const test of reused) {
        test.mode = "skip";
        test.result = { state: "skip" };
      }
      const key = createHash("sha256").update(path).digest("hex");
      writeFileSync(plan + "." + key, JSON.stringify(reused.map(t => t.id)));
    }
  }
}
