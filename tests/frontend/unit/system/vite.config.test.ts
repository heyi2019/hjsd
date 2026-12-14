import { describe, expect, it } from "vitest";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// HERE = <repo>/tests/frontend/unit/system
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

it("快速层的纯脚本测试运行在 Node 环境", () => {
  expect(typeof document).toBe("undefined");
});

describe("开发服务器 API 转发", () => {
  it("将同源 /api 请求转给本机后端", () => {
    // 直接读配置源文件，避免 jsdom 的 TextEncoder shim 干扰 Vite/esbuild 的加载。
    // 路径从本文件位置推算，不依赖 process.cwd()：vitest root 是仓库根，而 npm 脚本
    // 的 cwd 是 frontend/，两者不一致时用 cwd 拼路径会读错文件。
    const config = readFileSync(path.join(REPO, "frontend", "vite.config.ts"), "utf8");

    expect(config).toContain('"/api"');
    expect(config).toContain('loadEnv(mode, process.cwd(), "")');
    expect(config).toContain("process.env.VITE_BACKEND_PORT");
    expect(config).toContain("process.env.ERP_E2E_BACKEND_PORT");
    expect(config).toContain("env.VITE_BACKEND_PORT");
    expect(config).toContain('target: `http://127.0.0.1:${backendPort}`');
    expect(config).toContain("changeOrigin: true");
  });
});


describe("响应式断点", () => {
  it("样式不使用未配置转换的自定义媒体查询", () => {
    const root = path.join(REPO, "frontend/src");
    const cssFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const name = path.join(dir, entry.name);
      return entry.isDirectory() ? cssFiles(name) : name.endsWith(".css") ? [name] : [];
    });
    const invalid = [...cssFiles(root), ...cssFiles(path.join(REPO, "frontend/H5"))].filter((file) => /@media\s*\(\s*--[\w-]+\s*\)/.test(readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")));
    expect(invalid.map((file) => path.relative(root, file))).toEqual([]);
  });
});


describe("只读按钮守卫", () => {
  it("只放行查看和重试按钮，仍提示同页新增的写操作按钮", () => {
    const temp = mkdtempSync(path.join(tmpdir(), "ui-guard-test-"));
    try {
      const frontend = path.join(temp, "frontend");
      cpSync(path.join(REPO, "frontend/src"), path.join(frontend, "src"), { recursive: true });
      cpSync(path.join(REPO, "frontend/H5"), path.join(frontend, "H5"), { recursive: true });
      const domain = path.join(temp, "backend/app/domain");
      mkdirSync(domain, { recursive: true });
      cpSync(path.join(REPO, "backend/app/domain/enums.py"), path.join(domain, "enums.py"));
      const files = [
        "src/operations/reports/CommissionReport.tsx",
        "src/operations/reports/OrderProfitReport.tsx",
        "src/settings/business_dictionary/BusinessDictionaryPanel.tsx",
        "src/finance/reconciliation/ReconciliationModal.tsx",
        "src/business/orders/ledger/OrdersLedgerExpandedRow.tsx",
        "src/finance/shared/FundsActionModal.tsx",
        "src/business/installments/InstallmentsPanel.tsx",
        "src/business/orders/ledger/OrdersLedgerTable.tsx",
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
        const result = spawnSync(process.execPath, [path.join(REPO, "frontend/scripts/ui_guards.mjs")], { cwd: frontend, encoding: "utf8" });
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
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

it("允许订单状态筛选标签，但仍提示新增的状态标签", () => {
  const temp = mkdtempSync(path.join(tmpdir(), "ui-tag-guard-test-"));
  try {
    const frontend = path.join(temp, "frontend");
    cpSync(path.join(REPO, "frontend/src"), path.join(frontend, "src"), { recursive: true });
    cpSync(path.join(REPO, "frontend/H5"), path.join(frontend, "H5"), { recursive: true });
    const domain = path.join(temp, "backend/app/domain");
    mkdirSync(domain, { recursive: true });
    cpSync(path.join(REPO, "backend/app/domain/enums.py"), path.join(domain, "enums.py"));
    const file = "src/business/orders/ledger/OrdersLedgerCard.tsx";
    const run = () => {
      const result = spawnSync(process.execPath, [path.join(REPO, "frontend/scripts/ui_guards.mjs")], { cwd: frontend, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout + result.stderr;
    };
    expect(run()).not.toContain(`[no-antd-tag] ${file}`);
    appendFileSync(path.join(frontend, file), "\n<Tag>状态</Tag>\n");
    expect(run()).toContain(`[no-antd-tag] ${file}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

it("PC 样式守卫阻断硬编码字号、错误字体令牌与页面覆盖，忽略注释和 H5 独立文件", () => {
  const temp = mkdtempSync(path.join(tmpdir(), "ui-desktop-guard-"));
  try {
    const frontend = path.join(temp, "frontend");
    for (const name of ["src", "H5"]) {
      cpSync(path.join(REPO, "frontend", name), path.join(frontend, name), { recursive: true });
    }
    const domain = path.join(temp, "backend/app/domain");
    mkdirSync(domain, { recursive: true });
    cpSync(path.join(REPO, "backend/app/domain/enums.py"), path.join(domain, "enums.py"));
    const run = () => spawnSync(process.execPath, [path.join(REPO, "frontend/scripts/ui_guards.mjs")],
      { cwd: frontend, encoding: "utf8" });
    const file = path.join(frontend, "src/customers/GuardExample.css");
    writeFileSync(file, "/* font-size: 28px */ .name { font: var(--font-card-title); }");
    writeFileSync(path.join(frontend, "H5/GuardExample.css"), ".mobile { font-size: 30px; }");
    const valid = run();
    expect(valid.status, valid.stderr).toBe(0);
    appendFileSync(file, "\n.name { font: 600 22px/1.4 sans-serif; font-size: var(--font-card-title); --desk-shadow: none; }");
    const invalid = run();
    expect(invalid.status).toBe(1);
    for (const rule of ["pc-font-size", "pc-font-token", "pc-token-owner"]) {
      expect(invalid.stderr).toContain(`[${rule}] src/customers/GuardExample.css:2`);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
