import { describe, expect, it } from "vitest";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// HERE = <repo>/tests/frontend/unit/system
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

describe("响应式断点", () => {
  it("样式不使用未配置转换的自定义媒体查询", () => {
    withGuard((frontend, run) => {
      const css = path.join(frontend, "H5/GuardMedia.css");
      writeFileSync(css, "/* @media (--mobile) */");
      expect(run().status).toBe(0);
      appendFileSync(css, "\n@media (--mobile) { .narrow { display: none } }");
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("[css-media] H5/GuardMedia.css");
    });
  });
});

describe("只读按钮守卫", () => {
  it("只放行查看和重试按钮，仍提示同页新增的写操作按钮", () => {
    withGuard((frontend, run) => {
      const files = [
        "src/operations/reports/commission/CommissionReport.tsx",
        "src/operations/reports/profit/OrderProfitReport.tsx",
        "src/settings/business_dictionary/BusinessDictionaryPanel.tsx",
        "src/finance/reconciliation/modals/ReconciliationModal.tsx",
        "src/business/orders/ledger/table/OrdersLedgerExpandedRow.tsx",
        "src/finance/shared/FundsActionModal.tsx",
        "src/business/installments/InstallmentsPanel.tsx",
        "src/business/orders/ledger/table/OrdersLedgerTable.tsx",
        "src/customers/counterparty/CounterpartyPanel.tsx",
        "src/customers/leads/CustomerLeadPanel.tsx",
        "src/customers/profiles/CustomerPanel.tsx",
        "src/operations/reports/shared.tsx",
        "src/settings/audit/AuditPanel.tsx",
        "src/business/profit_allocation/OrderAllocationModal.tsx",
        "src/business/shared/operations/profile-modal.tsx",
        "src/business/shared/order_detail/OrderDetailExecutionSection.tsx",
      ];
      const runGuard = () => {
        const result = run();
        expect(result.status, result.stderr).toBe(0);
        return result.stdout + result.stderr;
      };
      const before = runGuard();
      for (const file of files) expect(before).not.toContain(`[no-raw-button] ${file}`);
      for (const file of files) appendFileSync(path.join(frontend, file), "\n<Button\n onClick={save}>保存</Button>\n");
      const after = runGuard();
      for (const file of files) expect(after).toContain(`[no-raw-button] ${file}`);
      for (const file of files) {
        const target = path.join(frontend, file);
        writeFileSync(target, readFileSync(target, "utf8").replace("<Button\n onClick={save}>", "<Button onClick={save}>"));
      }
      const singleLine = runGuard();
      for (const file of files) expect(singleLine).toContain(`[no-raw-button] ${file}`);
      const tagFile = "src/business/orders/ledger/OrdersLedgerCard.tsx";
      expect(before).not.toContain(`[no-antd-tag] ${tagFile}`);
      appendFileSync(path.join(frontend, tagFile), "\n<Tag>状态</Tag>\n");
      expect(runGuard()).toContain(`[no-antd-tag] ${tagFile}`);
    });
  });
});

type RunGuard = (directory?: string) => { status: number | null; stderr: string; stdout: string };
const entry = path.join(REPO, "frontend/scripts/ui/ui_guards.mjs");
function withGuard(check: (frontend: string, run: RunGuard) => void) {
  const temp = mkdtempSync(path.join(tmpdir(), "ui-style-guard-"));
  try {
    const frontend = path.join(temp, "frontend");
    for (const name of ["src", "H5"]) {
      cpSync(path.join(REPO, "frontend", name), path.join(frontend, name), { recursive: true });
    }
    const domain = path.join(temp, "backend/app/domain");
    mkdirSync(domain, { recursive: true });
    cpSync(path.join(REPO, "backend/app/domain/enums.py"), path.join(domain, "enums.py"));
    const run = (directory?: string) => spawnSync(process.execPath, [entry], {
      cwd: frontend, encoding: "utf8", env: { ...process.env, HEIJIN_UI_GUARD_DIR: directory },
    });
    check(frontend, run);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

it("PC 工具栏守卫阻断时序与导出右移、分类行撑开和工具组拆行", () => {
  withGuard((frontend, run) => {
    const file = path.join(frontend, "src/shared/ui/toolbar/DesktopToolbar.css");
    const valid = run();
    expect(valid.status, valid.stderr).toBe(0);
    writeFileSync(file, readFileSync(file, "utf8").replace(", > .ui-export-button:only-child", ""));
    writeFileSync(path.join(frontend, "src/customers/GuardToolbar.css"), [
      ".profile-list .ui-toolbar-tools { margin-inline-start: auto; }",
      "@container (max-width: 1010px) { .orders-ledger-card .ledger-categories { display: grid; } }",
      ".ui-desktop-toolbar .ui-toolbar-tools { flex-wrap: wrap; gap: 16px; }",
    ].join("\n"));
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("[pc-toolbar-layout] src/shared/ui/toolbar/DesktopToolbar.css");
    for (const line of [1, 2, 3]) {
      expect(result.stderr).toContain("[pc-toolbar-layout] src/customers/GuardToolbar.css:" + line);
    }
  });
});

it("PC 样式守卫阻断硬编码字号、错误字体令牌与页面覆盖，忽略注释和 H5 独立文件", () => {
  withGuard((frontend, run) => {
    const file = path.join(frontend, "src/customers/GuardExample.css");
    writeFileSync(file, "/* font-size: 28px */ .name { font: var(--font-card-title); }");
    writeFileSync(path.join(frontend, "H5/GuardExample.css"), ".mobile { font-size: var(--fs-14); }");
    const valid = run();
    expect(valid.status, valid.stderr).toBe(0);
    appendFileSync(file, "\n.name { font: 600 22px/1.4 sans-serif; font-size: var(--font-card-title); --desk-shadow: none; }");
    const invalid = run();
    expect(invalid.status).toBe(1);
    for (const rule of ["pc-font-size", "pc-font-token", "pc-token-owner"]) {
      expect(invalid.stderr).toContain(`[${rule}] src/customers/GuardExample.css:2`);
    }
  });
});

it("H5 样式守卫阻断桌面令牌、错误字号、底栏安全区与双列布局回退", () => {
  withGuard((frontend, run) => {
    const replace = (file: string, before: string, after: string) => {
      const target = path.join(frontend, file);
      const original = readFileSync(target, "utf8");
      expect(original).toContain(before);
      writeFileSync(target, original.replace(before, after));
    };
    const responsive = "src/shared/styles/responsive.css";
    replace(responsive, "flex: 1 1 0;", "order: 1; flex: none;");
    replace(responsive, "var(--border-w) + env(safe-area-inset-bottom)", "var(--border-w)");
    replace("H5/workbench/H5Workbench.css", "repeat(2,", "repeat(3,");
    replace("H5/shared/ui/H5TableRecord.css", "repeat(2,", "repeat(1,");
    writeFileSync(path.join(frontend, "H5/MobileExample.css"),
      ".mobile { font-size: 30px; font-size: var(--font-card-title); box-shadow: var(--desk-shadow); }\n" +
      ".mobile .h5-record__actions { & .ant-btn { min-height: 36px; } }\n" +
      ".mobile td.h5-table-actions .ant-space { flex-flow: row wrap; }\n" +
      ".mobile .h5-record__controls .ant-btn { min-width: 56px; }");
    const invalid = run();
    expect(invalid.status).toBe(1);
    for (const rule of ["h5-font-size", "h5-font-token", "h5-desktop-token"]) {
      expect(invalid.stderr).toContain(`[${rule}] H5/MobileExample.css:1`);
    }
    expect(invalid.stderr).not.toContain("[pc-font-size]");
    expect(invalid.stderr).toContain("[h5-row-actions] H5/MobileExample.css:2");
    expect(invalid.stderr).toContain("[h5-row-actions] H5/MobileExample.css:3");
    expect(invalid.stderr).not.toContain("[h5-row-actions] H5/MobileExample.css:4");
    expect(invalid.stderr).toContain(".sidebar .nav-item 的 flex");
    expect(invalid.stderr).toContain("禁止通过 order 重排");
    expect(invalid.stderr).toContain(".page-content 的 padding-bottom");
    expect(invalid.stderr).toContain("[h5-layout] H5/workbench/H5Workbench.css");
    expect(invalid.stderr).toContain("[h5-layout] H5/shared/ui/H5TableRecord.css");
    replace(responsive, "(max-width: 640px)", "(max-width: 600px)");
    expect(run().stderr).toContain("[h5-viewport]");
  });
});

it("一次静态检查只读取每份源码一次，共享同一份响应式样式", () => {
  const probe = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import path from "node:path";
    import { pathToFileURL } from "node:url";
    const files = new Set(), read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      if (typeof file === "string") {
        const key = path.relative(process.cwd(), file).split(path.sep).join("/");
        if (key.startsWith("src/") || key.startsWith("H5/") || key.endsWith("/enums.py")) {
          if (files.has(key)) throw Error("重复读取 " + key);
          files.add(key);
        }
      }
      return read.call(fs, file, ...args);
    };
    syncBuiltinESMExports();
    await import(pathToFileURL(process.argv[1]));
    for (const key of ["src/shared/styles/responsive.css", "H5/shared/ui/H5TableRecord.css", "../backend/app/domain/enums.py"]) {
      if (!files.has(key)) throw Error("未检查 " + key);
    }
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", probe, entry], {
    cwd: path.join(REPO, "frontend"), encoding: "utf8", env: { ...process.env, HEIJIN_UI_GUARD_DIR: undefined },
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("UI 守卫通过");
});

it("表单与样式豁免限制在登记范围，提示不阻断，组件错误仍阻断构建", () => {
  withGuard((frontend, run) => {
    const file = path.join(frontend, "src/customers/GuardForm.tsx");
    writeFileSync(file, "<Form onFinish={save}><Button>提交</Button></Form>");
    appendFileSync(path.join(frontend, "src/shared/ui/toolbar/ToolbarSelect.tsx"), "\n<i style={a}/><i style={b}/>");
    const retry = path.join(frontend, "src/finance/reconciliation/modals/ReconciliationModal.tsx");
    writeFileSync(retry, readFileSync(retry, "utf8").replace("重试</Button>", "重新获取</Button>"));
    const advisory = run();
    expect(advisory.status, advisory.stderr).toBe(0);
    expect(advisory.stderr).toContain("[no-raw-button] src/customers/GuardForm.tsx");
    expect(advisory.stderr).toContain("[form-scope] src/customers/GuardForm.tsx");
    expect(advisory.stderr).toContain("豁免上限 1 处");
    expect(advisory.stderr).toContain("ReconciliationModal.tsx → 豁免片段已失效");
    appendFileSync(file, '\nimport { Modal } from "antd";\n<Input.Search />\nconst stat = {label: "订单数", amount: 1};');
    const blocked = run();
    expect(blocked.status).toBe(1);
    for (const rule of ["shared-modal", "pc-toolbar-search", "count-kind", "form-scope"]) {
      expect(blocked.stderr).toContain("[" + rule + "] src/customers/GuardForm.tsx");
    }
  });
});

it("同一流程只复用输入一致的通过结果，跨批次、枚举与样式变化重新检查", () => {
  withGuard((frontend, run) => {
    const dir = path.dirname(frontend);
    expect(run(dir).status).toBe(0);
    expect(run(dir).stdout).toContain("复用本次流程");
    writeFileSync(path.join(dir, "ui-guard.sha256"), "broken");
    expect(run(dir).stdout).not.toContain("复用本次流程");
    expect(run().stdout).not.toContain("复用本次流程");
    expect(run(frontend).stdout).not.toContain("复用本次流程");
    writeFileSync(path.join(frontend, "src/Notice.tsx"), "<Button>提示</Button>");
    for (let i = 0; i < 2; i++) expect(run(dir).stderr).toContain("[no-raw-button] src/Notice.tsx");
    rmSync(path.join(frontend, "src/Notice.tsx"));
    const enums = path.join(dir, "backend/app/domain/enums.py");
    const original = readFileSync(enums, "utf8");
    writeFileSync(enums, original.replace("class OrderStatus(StrEnum):", 'class OrderStatus(StrEnum):\n    EXTRA = "EXTRA"'));
    const mismatch = run(dir);
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toContain("[status-label]");
    writeFileSync(enums, original);
    writeFileSync(path.join(frontend, "src/Invalid.css"), ".title {font-size: 22px}");
    for (let i = 0; i < 2; i++) {
      const invalid = run(dir);
      expect(invalid.status).toBe(1);
      expect(invalid.stderr).toContain("[pc-font-size]");
    }
  });
});

it("注释内的令牌和动画不算定义，保留跨文件引用与实际行号", () => {
  withGuard((frontend, run) => {
    writeFileSync(path.join(frontend, "src/GuardExample.css"),
      "/* --missing-color: red;\n@keyframes gone {} */\n.item { color: var(--missing-color);\n animation: gone 2s; }");
    const blocked = run();
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain("[css-token] src/GuardExample.css:3");
    expect(blocked.stderr).toContain("[css-keyframes] src/GuardExample.css:4");
    writeFileSync(path.join(frontend, "src/GuardTokens.css"), ":root { --missing-color: red; } @keyframes gone {}");
    expect(run().status).toBe(0);
  });
});

it("公共组件、共享接口和样式规则同时命中时分别报告提示与阻断", () => {
  withGuard((frontend, run) => {
    writeFileSync(path.join(frontend, "src/GuardProbe.tsx"), [
      'import { Select } from "antd";',
      "<Statistic /><Table /><Tag /><Button /><Form onFinish={save}><i style={style} /></Form>",
      "function normalizeError() {}",
      '<DatePicker /><BusinessActionModal><BusinessRegistrationForm /></BusinessActionModal>',
      'const active = items.filter((pool) => pool.status === "ACTIVE");',
    ].join("\n"));
    appendFileSync(path.join(frontend, "src/main.tsx"), '\nimport "./responsive-overrides.css";');
    appendFileSync(path.join(frontend, "src/shared/styles/ui-components.css"),
      "\n.ui-page-header { margin-block-end: 16px; color: violet; }");
    appendFileSync(path.join(frontend, "H5/shared/ui/H5Panels.css"),
      "\n:root[data-h5-period] { --layout-field-gap: var(--space-3); } .probe { gap: 12px; font-size: 12px; }");
    const result = run();
    expect(result.status).toBe(1);
    const [warnings, errors] = result.stderr.split("UI 构建守卫未通过");
    for (const rule of ["no-antd-statistic", "no-raw-table", "no-antd-tag", "no-raw-button", "no-raw-select",
      "normalize-error", "form-scope", "no-inline-style", "style-alias", "responsive-fallback"]) {
      expect(warnings).toContain("[" + rule + "]");
    }
    for (const rule of ["stack-gap", "h5-spacing", "layout-gap"]) {
      expect(errors).toContain("[" + rule + "]");
    }
    for (const rule of ["shared-date", "shared-registration", "shared-pool"]) {
      expect(errors).toContain("[" + rule + "] src/GuardProbe.tsx");
    }
    appendFileSync(path.join(frontend, "src/shared/api/client.ts"), '\nconst legacy = "127.0.0.1:8000";');
    expect(run().stderr).toContain("[port]");
  });
});
