import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../frontend");
const execFileAsync = promisify(execFile);

// 子进程仍逐次读取变更与源码，只在本文件运行期间共享 Node 编译缓存。
let compileCache: string;
beforeAll(() => { compileCache = mkdtempSync(path.join(tmpdir(), "test-changed-compile-")); });
afterAll(() => { if (compileCache) rmSync(compileCache, { recursive: true, force: true }); });

async function selected(paths: string, ...args: string[]): Promise<string> {
  const envCI = args.includes("CI=true");
  const command = ["scripts/testing/test-changed.mjs", "--list", ...args.filter(arg => arg !== "CI=true" && arg !== "--release-test")];
  const { stdout } = await execFileAsync(process.execPath, command, {
    cwd: frontend,
    encoding: "utf8",
    env: { ...process.env, ERP_RELEASE_GATE: args.includes("--release-test") ? "1" : "0", NODE_COMPILE_CACHE: compileCache, CI: String(envCI), TEST_CHANGED_PATHS_FILE: undefined, TEST_CHANGED_PATHS: paths },
  });
  return stdout;
}

describe("前端变更选测", () => {
  it("从 JSON 读取完整变更路径，保留分隔字符并选择大清单末尾的业务板块", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "frontend-changed-paths-"));
    try {
      const file = path.join(folder, "changed paths.json");
      const paths = Array.from({ length: 2500 }, (_, index) => `docs/${"release-".repeat(16)}${index}.md`);
      paths.push("docs/发布,\nfrontend/src/shared/lib/money.ts", "frontend/src/customers/");
      writeFileSync(file, JSON.stringify(paths), "utf8");
      expect(statSync(file).size).toBeGreaterThan(256_000);
      const { stdout } = await execFileAsync(process.execPath, ["scripts/testing/test-changed.mjs", "--list"], {
        cwd: frontend,
        encoding: "utf8",
        env: { ...process.env, NODE_COMPILE_CACHE: compileCache, CI: "true", TEST_CHANGED_PATHS: undefined, TEST_CHANGED_PATHS_FILE: file },
      });
      expect(stdout).toContain("tests/frontend/module/customers");
      expect(stdout).not.toContain("npm run test:full:all");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("拒绝无效的 JSON 路径文件和同时指定两个变更来源", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "frontend-changed-paths-"));
    try {
      const file = path.join(folder, "changed paths.json");
      const execute = (paths?: string) => execFileAsync(process.execPath, ["scripts/testing/test-changed.mjs", "--list"], {
        cwd: frontend,
        encoding: "utf8",
        env: { ...process.env, TEST_CHANGED_PATHS: paths, TEST_CHANGED_PATHS_FILE: file },
      });
      for (const invalid of ["[]", "[123]", '[""]', '["../outside.ts"]', '["/absolute.ts"]', "not json"]) {
        writeFileSync(file, invalid, "utf8");
        await expect(execute()).rejects.toMatchObject({ stderr: expect.stringContaining("无法读取变更路径") });
      }
      writeFileSync(file, '["VERSION"]', "utf8");
      await expect(execute("VERSION")).rejects.toMatchObject({ stderr: expect.stringContaining("只能指定一个") });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it.each(["package.json", "package-lock.json", "patches/rc-field-form+2.7.1.patch"])(
    "%s 影响工作区依赖，选择完整前端回归",
    async (changed) => {
      expect(await selected(changed)).toContain("npm run test:full:all");
      expect(await selected(changed, "--ci")).toContain("npm run test:full:all");
    },
  );

  it("启动入口改动选中恢复测试，共享重连策略仍选完整回归", async () => {
    for (const args of [[], ["--ci"]]) {
      for (const entry of ["index.html", "public/boot-recovery.js", "public/sw.js"]) {
        expect(await selected(`frontend/${entry}`, ...args)).toContain("tests/frontend/unit/shared/ServiceWorker.test.ts");
      }
      expect(await selected("frontend/src/shared/reload/recoveryPolicy.ts", ...args)).toContain("npm run test:full:all");
    }
  });

  it("CI 选测保留发布契约，文档仍跑 quick，扩大到全量时不额外执行", async () => {
    const contract = "tests/frontend/unit/system/release-workflow.test.ts";
    for (const file of [contract, "backend/app/customers/shared/list_filters.py", "docs/example.md"]) {
      const command = (await selected(file, "--ci")).split("将执行：").pop()!;
      expect(command.split(contract)).toHaveLength(2);
      if (file.startsWith("docs/")) expect(command).toContain("LoginPage.test.tsx");
    }
    const full = await selected("frontend/package.json", "--ci");
    expect(full).toContain("npm run test:full:all");
    expect(full).not.toContain(contract);
  });

  it("纯后端逻辑跳过前端测试，接口契约变更回退全量", async () => {
    for (const args of [[], ["--ci"]]) {
      expect(await selected("backend/app/customers/shared/list_filters.py", ...args)).toContain("无需跑板块测试");
      for (const path of ["backend/app/main.py", "backend/app/customers/router.py", "backend/app/customers/schemas.py"]) {
        expect(await selected(path, ...args)).toContain("test:full:all");
      }
    }
  });

  it("仅修改测试文件时，只运行这些文件，包括 CI 选测", async () => {
    const reports = "tests/frontend/module/operations/reports/ReportsPage.deep.test.tsx";
    const workbench = "tests/frontend/module/workbench/WorkbenchPage.deep.test.tsx";
    for (const args of [[], ["--ci"]]) {
      const output = await selected(`${reports},${workbench}`, ...args);
      expect(output).toContain(reports);
      expect(output).toContain(workbench);
      expect(output).not.toMatch(/tests\/frontend\/(?:unit|module)\/(?:operations|workbench)(?:\s|$)/m);
      expect(output).not.toContain("npm run test:quick");
    }
    expect(await selected("tests/frontend/module/finance/removed.test.tsx"))
      .toContain("tests/frontend/module/finance");
  });

  it("源码按区域选测时，其他区域的测试变更只增加对应文件", async () => {
    const workbench = "tests/frontend/module/workbench/WorkbenchPage.deep.test.tsx";
    const output = await selected(`frontend/src/operations/reports/DataCenterPanel.tsx,${workbench}`);
    expect(output).toContain("tests/frontend/module/operations");
    expect(output).toContain(workbench);
    expect(output).not.toMatch(/tests\/frontend\/(?:unit|module)\/workbench(?:\s|$)/m);
  });

  it("资金收支变更同时覆盖使用它的业务和资金测试", async () => {
    const output = await selected("frontend/src/finance/cashflow/CashflowModal.tsx");
    expect(output).toContain("tests/frontend/module/business");
    expect(output).toContain("tests/frontend/module/finance/cashflow/FinancePage.cashflow.test.tsx");
    expect(output).not.toMatch(/tests\/frontend\/module\/(business|finance)(?:\s|$)/m);
  });

  it("日常入口复用登录、会话和工作台，样式执行守卫及对应页面测试", async () => {
    const { stdout } = await execFileAsync(process.execPath, ["scripts/testing/test-changed.mjs", "--daily", "--list"], { cwd: frontend });
    for (const name of ["LoginPage.test.tsx", "session.test.tsx", "WorkbenchPage.test.tsx"]) expect(stdout).toContain(name);
    expect(stdout).not.toContain("test:quick");
    const style = await selected("frontend/src/finance/FinancePage.css");
    expect(style).toContain("npm run guard");
    expect(style).toContain("finance/FinancePage.test.tsx");
    expect(style).not.toContain("auth/LoginPage.test.tsx");
  }, 30000);

  it("登录认证影响全站，按全量前端测试选取", async () => {
    expect(await selected("frontend/src/settings/auth/LoginPage.tsx")).toContain("npm run test:full:all");
  });

  it("登录和用户权限变更即使混合普通页面也要全量", async () => {
    for (const path of ["src/settings/users/members/UsersPanel.tsx", "H5/settings/users/Team.tsx",
      "H5/settings/auth/Login.tsx", "src/shared/state/session.tsx", "src/settings/roles/Role.tsx"]) {
      expect(await selected("frontend/src/finance/FinancePage.tsx,frontend/" + path)).toContain("test:full:all");
    }
  });

  it.each([
    ["frontend/src/operations/reports/DataCenterPanel.tsx", "tests/frontend/module/operations"],
    ["frontend/src/settings/config_center/field_configuration/form_fields/OrderFormFieldsPanel.tsx", "tests/frontend/module/settings"],
  ])("%s 选择对应业务区域", async (changed, expected) => {
    const output = await selected(changed);
    expect(output).toContain(expected);
    expect(output).toContain("auth/LoginPage.test.tsx");
  });

  it.each([
    "frontend/src/shared/lib/money.ts",
    "frontend/src/unregistered/Example.tsx",
    "tests/fixtures/shared/render.tsx",
  ])("%s 影响范围不确定时执行所有前端测试", async (changed) => {
    expect(await selected(changed)).toContain("npm run test:full:all");
  });
});

describe("共享列表本地选测", () => {
  it("手机期间入口沿依赖选中经营与工作台，保留额外指定的用例", async () => {
    const extra = "tests/frontend/module/finance/FinancePage.test.tsx";
    const output = await selected(`frontend/H5/shared/ui/H5PeriodFilterBar.tsx,${extra}`);
    expect(output).toContain("shared/ui/lists/ListPanelCard.test.tsx");
    expect(output).toContain("operations/reports/DataCenterPanel.test.tsx");
    expect(output).toContain("workbench/WorkbenchPage.test.tsx");
    expect(output).toContain(extra);
    expect(output).not.toContain("module/business/");
    expect(output).not.toContain("test:full:all");
  }, 30000);

  it("列表基础卡片与筛选同时变更时跨域追踪并按文件去重", async () => {
    const output = await selected("frontend/src/shared/ui/lists/ListCard.tsx,frontend/src/shared/ui/toolbar/ListFilterBar.tsx");
    const command = output.split("将执行：").pop()!;
    expect(command).toContain("shared/ui/ui.atoms.test.tsx");
    expect(command).toContain("business/inventory/InventoryPanel.mobile-navigation.deep.test.tsx");
    expect(command).not.toContain("business/inventory/InventoryPanel.list.test.tsx");
    expect(command).toContain("settings/users/teams/TeamsPanel.test.tsx");
    expect(command).toContain("customers/CustomersPage.test.tsx");
    expect(command.match(/finance\/FinancePage\.test\.tsx/g)).toHaveLength(1);
    expect(command.match(/shared\/ui\/lists\/ListPanelCard\.test\.tsx/g)).toHaveLength(1);
    expect(command).not.toContain("test:full:all");
  }, 30000);

  it("H5 资料库样式通过设置页导入时能定位页面测试", async () => {
    const output = await selected("frontend/H5/settings/config_center/H5GameCatalog.css");
    expect(output).toContain("SettingsPage.test.tsx");
    expect(output).toContain("npm run guard");
    expect(output).not.toContain("test:full:all");
  }, 15000);

  it("CI、全局样式、未登记组件和选测规则变更仍跑全量", async () => {
    const card = "frontend/src/shared/ui/lists/ListCard.tsx";
    expect(await selected(card, "--ci")).toContain("npm run test:full:all");
    expect(await selected(card, "CI=true")).toContain("npm run test:full:all");
    for (const path of [
      "frontend/src/shared/ui/lists/ListPanelCard.css",
      "frontend/src/shared/ui/antd-adapter.css", "frontend/src/shared/ui/UnknownCard.tsx",
      "frontend/scripts/testing/shared-ui-impact.mjs",
    ]) {
      expect(await selected(`${card},${path}`)).toContain("npm run test:full:all");
    }
  }, 30000);
});

it("静态 UI 守卫变更执行守卫和系统专项回归", async () => {
  const plan = await selected("frontend/scripts/ui/component_guard.mjs,frontend/scripts/ui/guard_rules.mjs");
  expect(plan).toContain("npm run guard");
  expect(plan).toContain("tests/frontend/unit/system/ui-guards.test.ts");
  expect(plan).not.toContain("test:full");
});

it("浏览器边界巡检变更定位到模拟站冒烟，沿用 E2E 选测", async () => {
  for (const file of ["ux-boundaries.mjs", "ux-audit.mjs", "ux-accessibility.mjs", "ux-contrast-pixels.mjs", "ux-coverage.mjs"]) {
    const source = "frontend/scripts/ui/" + file;
    const { stdout } = await execFileAsync("python3", ["-c",
      "from scripts.ops.e2e_test_scope import select; import sys; print(select([sys.argv[1]], False))", source],
      { cwd: path.dirname(frontend) });
    expect(stdout).toContain("tests/e2e/system/smoke.spec.ts");
    const plan = await selected(source);
    expect(plan).toContain("ui-guards.test.ts");
    expect(plan).toContain("test:ui:audit");
    expect(plan).not.toContain("test:full");
  }
});

it("双端页面、样式和守卫变更自动执行一次静态及浏览器验收，普通逻辑不附加浏览器", async () => {
  for (const files of [
    "frontend/src/customers/CustomersPage.tsx",
    "frontend/H5/finance/overview/H5FundsOverview.css",
    "frontend/scripts/ui/form_guard.mjs,frontend/scripts/ui/ux-boundaries.mjs",
  ]) {
    const plan = await selected(files);
    expect(plan.match(/npm run guard/g)).toHaveLength(1);
    expect(plan.match(/test:ui:audit/g)).toHaveLength(1);
    expect(plan.indexOf("npm run guard")).toBeLessThan(plan.indexOf("test:ui:audit"));
  }
  expect(await selected("frontend/src/business/shared/businessSearch.ts")).not.toContain("test:ui:audit");
  expect(await selected("frontend/scripts/ui/form_guard.mjs", "--release-test")).not.toContain("test:ui:audit");
  expect(await selected("frontend/src/customers/CustomersPage.tsx", "--ci")).not.toContain("test:ui:audit");
}, 30000);

it("规范和标准表变更都校验验收矩阵，单改文档不启动浏览器", async () => {
  for (const file of ["docs/UI设计规范.md", "docs/UI设计规范变更记录.md", "docs/UI设计/经营中心.md", "docs/UI设计/H5/业务/测试.png"]) {
    const docs = await selected(file);
    expect(docs).toContain("npm run guard:docs");
    expect(docs).not.toContain("test:ui:audit");
  }
  for (const file of ["standards.mjs", "guard_rules.mjs"]) {
    const rules = await selected("frontend/scripts/ui/" + file);
    expect(rules).toContain("npm run guard:docs");
    expect(rules).toContain("test:ui:audit");
  }
});

it("视口逻辑与截图基线变更也触发界面验收且不重复启动", async () => {
  for (const item of ["tests/e2e/support/ui-matrix.ts","tests/ui/system/smoke.spec.ts","tests/e2e/support/ui-runtime.ts","frontend/src/app/useCenterReturn.ts","frontend/H5/shared/hooks/useH5Viewport.ts","frontend/H5/shared/hooks/useH5ModalViewport.ts",
    "frontend/src/shared/ui/toolbar/toolbarSizes.json", "frontend/src/shared/ui/toolbar/toolbarSelectionWidth.ts",
    "tests/ui/system/smoke.spec.ts-snapshots/pc-dark-validation-chromium-linux.png",
    "tests/ui/system/smoke.spec.ts-snapshots/pc-dark-validation-chromium-darwin.png"]) {
    const plan = await selected(item);
    expect.soft(plan.match(/test:ui:audit/g) ?? []).toHaveLength(1);
    expect.soft(plan).toContain("--update-snapshots=none");
    if (item.endsWith("toolbarSizes.json")) expect.soft(plan).toContain("guard:docs");
  }
}, 30000);
