import { describe, expect, it } from "vitest";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// HERE = <repo>/tests/frontend/unit/system
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

it("PC 和 H5 阻断独立加载文案并保留按钮和读屏说明", () => {
  withGuard((frontend, run) => {
    const files = ["src/customers/Example.tsx", "H5/Example.tsx"];
    for (const file of files) writeFileSync(path.join(frontend, file), `
      const valid = <><Button>正在打开…</Button><div><Spin />正在加载…</div>
        <span className="ui-visually-hidden">正在加载…</span><Skeleton /></>;
      const panel = <div role="status">正在读取配置…</div>;
      const list = <>{pending && "正在加载任务…"}</>;
      const field = <span>{pending ? "加载中…" : value}</span>;
      const lazy = <Suspense fallback="正在打开…" />;
      const guest = <p>正在准备模拟工作室…</p>;
      const login = <div role="status">正在连接官网，请稍候…</div>;
    `);
    const result = run();
    for (const file of files) {
      const lines = result.stderr.split("\n").filter(line => line.includes(`[loading-feedback] ${file}:`));
      expect(lines).toHaveLength(6);
      for (const n of [4, 5, 6, 7, 8, 9]) expect(lines.some(line => line.includes(`:${n} →`))).toBe(true);
    }
  });
});

describe("响应式断点", () => {
  it("样式不使用未配置转换的自定义媒体查询", () => {
    withGuard((frontend, run) => {
      const css = path.join(frontend, "H5/GuardMedia.css");
      const hook = path.join(frontend, "H5/shared/hooks/useH5Viewport.ts");
      writeFileSync(hook, readFileSync(hook, "utf8").replace(/MOBILE_VIEWPORT_QUERY/g, "conditions").replace('.join(", ")', ".join( ',' )"));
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
  it("共享非提交按钮可用，双端裸按钮与标签均阻断", () => {
    withGuard((frontend, run) => {
      for (const file of ["src/customers/Example.tsx", "H5/Example.tsx"]) {
        writeFileSync(path.join(frontend, file), [
          'import { Button as Action, Tag } from "antd";',
          'const view = <LocalActionButton onView={open}>查看</LocalActionButton>;',
          'const retry = <LocalActionButton onRetry={reload}>重新获取</LocalActionButton>;',
          'const filter = <ListFilterTag clearLabel="清除" onClear={reset}>状态</ListFilterTag>;',
          'const saveButton = <Action',
          '  onClick={save}>保存</Action>;',
          'const tag = <Tag closable onClose={save}>筛选</Tag>;',
          'const raw = <Button onClick={retry}>重试</Button>;',
        ].join("\n"));
      }
      const result = run();
      expect(result.status).toBe(1);
      for (const file of ["src/customers/Example.tsx", "H5/Example.tsx"]) {
        for (const line of [5, 8]) expect(result.stderr).toContain(`[no-raw-button] ${file}:${line} →`);
        expect(result.stderr).toContain(`[no-antd-tag] ${file}:7 →`);
        expect(result.stderr.split("\n").filter(line => line.includes(file))).toHaveLength(3);
      }
    });
  });
});

type RunGuard = (directory?: string) => { status: number | null; stderr: string; stdout: string };
const entry = path.join(REPO, "frontend/scripts/ui/ui_guards.mjs");
// 全仓读取和真实入口另有独立回归。变异样例只带共享契约、样式和底层实现，避免每次重解析所有业务模块。
const fixtureScripts = new Set<string>(JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
  import { rules } from "./scripts/ui/guard_rules.mjs";
  if (Object.values(rules).some(rule => "exception" in rule || rule.owners instanceof Map)) {
    throw Error("静态规则只允许登记共享实现");
  }
  const files = Object.values(rules).flatMap(({owners}) =>
    owners instanceof Set ? [...owners] : owners ? [owners] : []);
  console.log(JSON.stringify(files));
`], { cwd: path.join(REPO, "frontend"), encoding: "utf8" })));
for (const file of ["src/shared/api/client.ts", "src/main.tsx", "src/shared/ui/StatusTag.tsx",
  "H5/shared/hooks/useH5Viewport.ts", "H5/shared/hooks/useH5ModalViewport.ts", "src/settings/shared/OptionDictionarySection.tsx"]) fixtureScripts.add(file);

function withGuard(check: (frontend: string, run: RunGuard) => void) {
  const temp = mkdtempSync(path.join(tmpdir(), "ui-style-guard-"));
  try {
    const frontend = path.join(temp, "frontend");
    for (const name of ["src", "H5"]) {
      const root = path.join(REPO, "frontend");
      cpSync(path.join(root, name), path.join(frontend, name), {
        recursive: true,
        filter: file => !/\.tsx?$/.test(file) || fixtureScripts.has(path.relative(root, file).split(path.sep).join("/")),
      });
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

it("业务表单未接线与共享组件行内样式均阻断构建", () => {
  withGuard((frontend, run) => {
    const file = path.join(frontend, "src/customers/GuardForm.tsx");
    writeFileSync(file, "<Form onFinish={save}><Button>提交</Button></Form>");
    appendFileSync(path.join(frontend, "src/shared/ui/toolbar/ToolbarSelect.tsx"), "\nconst more = <><i style={a}/><i style={b}/></>;");
    const invalid = run();
    expect(invalid.status, invalid.stderr).toBe(1);
    expect(invalid.stderr).toContain("[no-raw-button] src/customers/GuardForm.tsx");
    expect(invalid.stderr).toContain("[form-scope] src/customers/GuardForm.tsx");
    expect(invalid.stderr.match(/\[no-inline-style\] src\/shared\/ui\/toolbar\/ToolbarSelect.tsx/g)).toHaveLength(2);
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

it("组件、表单、共享接口和样式违规一次报告并阻断构建", () => {
  withGuard((frontend, run) => {
    writeFileSync(path.join(frontend, "src/GuardProbe.tsx"), [
      'import { Select } from "antd";',
      "const a = <><Statistic /><Table /><Tag /><Button /><Form onFinish={save}><i style={style} /></Form></>;",
      "function normalizeError() {}",
      'const b = <><DatePicker /><BusinessActionModal><BusinessRegistrationForm /></BusinessActionModal></>;',
      'const active = items.filter((pool) => pool.status === "ACTIVE");',
    ].join("\n"));
    appendFileSync(path.join(frontend, "src/main.tsx"), '\nimport "./responsive-overrides.css";');
    appendFileSync(path.join(frontend, "src/shared/styles/ui-components.css"),
      "\n.ui-page-header { margin-block-end: 16px; color: violet; }");
    appendFileSync(path.join(frontend, "H5/shared/ui/H5Panels.css"),
      "\n:root[data-h5-period] { --layout-field-gap: var(--space-3); } .probe { gap: 12px; font-size: 12px; }");
    const result = run();
    expect(result.status).toBe(1);
    const errors = result.stderr;
    expect(errors).toContain("UI 构建守卫未通过");
    expect(errors).not.toContain("不阻断");
    for (const rule of ["no-antd-statistic", "no-raw-table", "no-antd-tag", "no-raw-button", "no-raw-select",
      "normalize-error", "form-scope", "no-inline-style", "style-alias", "responsive-fallback"]) {
      expect(errors).toContain("[" + rule + "]");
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

it("静态规则全部阻断，合法同名组件、文案和注释不误报", () => {
  withGuard((frontend, run) => {
    const file = path.join(frontend, "src/customers/Names.tsx");
    writeFileSync(file, [
      'import { Button, Tag, Table, Statistic } from "./Charts";',
      'const chart = <><Button/><Tag/><Table/><Statistic/></>;',
    ].join("\n"));
    appendFileSync(path.join(frontend, "src/main.tsx"), '\nconst example = "responsive-overrides.css";');
    writeFileSync(path.join(frontend, "src/Colors.css"), '.sample { color: red /* violet */; content: "violet"; }');
    const clean = run();
    expect(clean.status, clean.stderr).toBe(0);
    expect(clean.stderr).toBe("");
    appendFileSync(file, '\nimport { Button as Save } from "antd"; const b = <Save/>;');
    const invalid = run();
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain("[no-raw-button]");
  });
});

describe("守卫语法与组件边界", () => {
  it("按 JSX 节点定位泛型表单、命名空间和别名，跳过注释与字符串", () => {
    withGuard((frontend, run) => {
      const file = "src/customers/Probe.tsx";
      writeFileSync(path.join(frontend, file), [
        'import * as Ant from "antd";',
        'import { Tag as Badge } from "antd";',
        '// <Table /> <Button />',
        'const example = "<Statistic />";',
        'const a = <Form<Draft> onFinish={save} />;',
        'const b = <BusinessRegistrationModal<{ x: number }> formProps={{ onFinish: save }} />;',
        'const c = <Ant.Modal />;',
        'const d = <Badge',
        '  color="red" />;',
        'const e = <div onClick={() => save()} style={{ color: "red" }} />;',
        'const f = <Tag',
        '  color="red" />;',
        'const g = <div className="registration-summary" />;',
        'const h = <Ant.Select />;',
        'const i = <Descriptions styles={{ label: { width: 96 } }} />;',
        'const j = <Form<Draft> onFinish={save} />;',
      ].join("\n"));
      const result = run();
      expect(result.status).toBe(1);
      for (const [rule, line] of [["form-scope", 5], ["form-scope", 6], ["shared-modal", 7],
        ["no-antd-tag", 8], ["no-inline-style", 10], ["no-antd-tag", 11], ["registration-template", 13], ["no-raw-select", 14],
        ["no-inline-style", 15], ["form-scope", 16]]) {
        expect(result.stderr).toContain(`[${rule}] ${file}:${line} →`);
      }
      expect(result.stderr).toContain("UI设计规范.md §0.3");
      for (const rule of ["no-raw-table", "no-raw-button", "no-antd-statistic"]) {
        expect(result.stderr).not.toContain(`[${rule}] ${file}`);
      }
    });
  });

  it("计数类型只检查当前对象，允许属性换序和单引号", () => {
    withGuard((frontend, run) => {
      writeFileSync(path.join(frontend, "H5/Stats.tsx"), [
        'const a = {label: "订单数", amount: 1, kind: "count"};',
        "const b = {kind: 'count', label: '订单数', amount: 1};",
        'const c = [{label: "订单数"}, {amount: 1}];',
        "const d = {amount: 1, label: '订单数'};",
        'const e = <StatCard label="订单数" amount={1} />;',
        'const f = {label: "新增", amount: records.length};',
        'const g = {label: "任意指标", amount: data?.item_count ?? "—"};',
        'const h = {label: "任意分组", amount: count(availableCount, 3)};',
        'const i = {label: "已售", amount: totalAmount, kind: "money"};',
      ].join("\n"));
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stderr.match(/\[count-kind\] H5\/Stats.tsx:\d+/g)).toEqual([
        "[count-kind] H5/Stats.tsx:4", "[count-kind] H5/Stats.tsx:5", "[count-kind] H5/Stats.tsx:6",
        "[count-kind] H5/Stats.tsx:7", "[count-kind] H5/Stats.tsx:8",
      ]);
    });
  });

  it("逐条校验同行和跨行动画，支持时长在前、变量和多动画", () => {
    withGuard((frontend, run) => {
      writeFileSync(path.join(frontend, "src/Motion.css"), [
        "@keyframes valid { to { opacity: 1 } }",
        ".a { animation: 1s valid steps(2, end), 2s linear missing; }",
        ".b { animation: gone var(--dur-spring) both; }",
        ".c { animation-name:",
        "  valid, lost; }",
        ".d { animation: var(--dur-spring) ease-in-out valid; animation-name: none; }",
        '.e { content: "var(--example)"; }',
      ].join("\n"));
      const result = run();
      expect(result.status).toBe(1);
      for (const [line, name] of [[2, "missing"], [3, "gone"], [4, "lost"]]) {
        expect(result.stderr).toContain(`[css-keyframes] src/Motion.css:${line} → animation 引用未定义 @keyframes ${name}`);
      }
      expect(result.stderr.match(/src\/Motion.css:/g)).toHaveLength(3);
    });
  });

  it("重复裸按钮和额外表单逐项报告并阻断构建", () => {
    withGuard((frontend, run) => {
      const file = "src/customers/Another.tsx";
      writeFileSync(path.join(frontend, file), [
        'const a = <Button size="small" onClick={retry}>重试</Button>;',
        'const b = <Button size="small" onClick={retry}>重试</Button>;',
        'const c = <Form onFinish={submit}/>;',
      ].join("\n"));
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain("豁免");
      for (const line of [1, 2]) expect(result.stderr).toContain(`[no-raw-button] ${file}:${line} →`);
      expect(result.stderr).toContain(`[form-scope] ${file}:3 →`);
    });
  });

  it("固定用途只适用于共享表单，拒绝未知用途、动态标记及未接线的业务作用域", () => {
    withGuard((frontend, run) => {
      const file = "src/customers/Fixed.tsx";
      writeFileSync(path.join(frontend, file), [
        'import { FixedForm as Fixed } from "@/shared/ui/FixedForm";',
        'import { BusinessRegistrationModal as Dialog, BusinessRegistrationForm } from "@/shared/ui";',
        'const a = <Fixed fixedPurpose="identity" onFinish={submit}/>;',
        'const b = <Dialog formProps={{fixedPurpose: "correction", onFinish}}/>;',
        'const c = <BusinessRegistrationForm fixedPurpose="configuration" onFinish={save}/>;',
        'const d = <Form fixedPurpose="identity" onFinish={submit}/>;',
        'const e = <Fixed fixedPurpose={purpose} onFinish={submit}/>;',
        'const f = <Dialog formProps={{fixedPurpose: "other", onFinish}}/>;',
        'const g = <BusinessRegistrationForm scope="CUSTOMER" fixedPurpose="configuration" onFinish={save}/>;',
        'const h = <Dialog formProps={{onFinish}}/>;',
        'const i = <Fixed onFinish={submit}/>;',
        'const j = <Fixed fixedPurpose="configuration" onFinish={submit}><CfgItem name="amount"/></Fixed>;',
        'const k = <Dialog formProps={{fixedPurpose: "merge", onFinish}}><FlatCustomFields fields={defs}/></Dialog>;',
      ].join("\n"));
      const result = run();
      expect(result.status).toBe(1);
      const issues = result.stderr.split("\n").filter(line => line.includes("[form-scope] " + file));
      expect(issues).toHaveLength(8);
      for (const line of [6, 7, 8, 9, 10, 11, 12, 13]) expect(result.stderr).toContain(`[form-scope] ${file}:${line} →`);
    });
  });
});

it("双端设计标准阻断基础字号、控件高度、间距数值及共享组件引用漂移", () => {
  withGuard((frontend, run) => {
    const tokens = path.join(frontend, "src/shared/styles/tokens.css");
    writeFileSync(tokens, readFileSync(tokens, "utf8")
      .replace("--space-2: 8px", "--space-2: 9px")
      .replace("--fs-14: 0.8235rem", "--fs-14: 1rem")
      .replace("--ui-control-height: 36px", "--ui-control-height: 40px"));
    const filters = path.join(frontend, "src/shared/styles/ui-components/filters.css");
    writeFileSync(filters, readFileSync(filters, "utf8").replace("gap: var(--layout-section-gap)", "gap: 16px"));
    writeFileSync(path.join(frontend, "H5/Override.css"),
      ".page { --layout-field-gap: 14px; }\n.page { --fs-14: 1rem; }\n:root { --ui-control-height: 42px; }\n" +
      ":root[data-h5-period] .label { font-size: var(--fs-14); }");
    const result = run();
    expect(result.status).toBe(1);
    for (const name of ["--space-2", "--fs-14", "--ui-control-height"]) expect(result.stderr).toContain(name);
    expect(result.stderr).toContain("[layout-gap] src/shared/styles/ui-components/filters.css:");
    expect(result.stderr).toContain("[layout-gap] H5/Override.css:1");
    expect(result.stderr).toContain("[font-standard] H5/Override.css:2");
    expect(result.stderr).toContain("[size-standard] H5/Override.css:3");
    expect(result.stderr).not.toContain("H5/Override.css:4");
  });
});

it("任意业务目录复用布局原语时禁止用私有间距覆盖双端标准", () => {
  withGuard((frontend, run) => {
    writeFileSync(path.join(frontend, "src/customers/AnyPage.css"),
      ".any > .ui-stack { gap: 12px; }\n.any .form-cols-2 { row-gap: var(--space-3); }\n.any .ui-stack { gap: var(--layout-section-gap); }\n" +
      ".ui-stack.custom { gap: 7px; }\n.ui-stack.custom > .child { gap: 7px; }");
    const blocked = run();
    expect(blocked.status).toBe(1);
    expect(blocked.stderr.match(/\[layout-gap\] src\/customers\/AnyPage.css:\d+/g)).toEqual([
      "[layout-gap] src/customers/AnyPage.css:1", "[layout-gap] src/customers/AnyPage.css:2",
      "[layout-gap] src/customers/AnyPage.css:4",
    ]);
  });
});

it("例外不能转借给同文件的其他提交、样式、筛选操作或同名业务目录", () => {
  withGuard((frontend, run) => {
    const files = ["src/settings/auth/LoginPage.tsx", "H5/LoginPage.tsx"];
    for (const file of files) writeFileSync(path.join(frontend, file), [
      'import { FixedForm } from "./fake";',
      'const a = <Form onFinish={submit}/>;',
      'const b = <Button type="primary" htmlType="submit" block loading={submitting}>登录</Button>;',
      'const c = <Select style={{ ...style, width }}/>;',
      'const d = <Tag closable onClose={save}/>;',
      'const e = <FixedForm fixedPurpose="identity" onFinish={save}/>;',
    ].join("\n"));
    appendFileSync(path.join(frontend, "src/shared/ui/Select.tsx"), '\nconst extra = <AntdSelect style={{ color: "blue" }}/>;');
    const result = run();
    for (const file of files) {
      for (const [id, line] of [["form-scope", 2], ["no-raw-button", 3], ["no-inline-style", 4],
        ["no-antd-tag", 5], ["form-scope", 6]]) {
        expect(result.stderr).toContain(`[${id}] ${file}:${line} →`);
      }
    }
    expect(result.stderr).toContain("[no-inline-style] src/shared/ui/Select.tsx:");
  });
});

it("共享入口消失时阻断构建，名称相近的业务文件不能替代", () => {
  withGuard((frontend, run) => {
    const owner = "src/shared/ui/DateField.tsx";
    rmSync(path.join(frontend, owner));
    writeFileSync(path.join(frontend, "src/customers/DateField.tsx"), "export const field = 1;");
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("[guard-input] " + owner + ":1");
  });
});

it("按来源识别深路径、别名和展开样式，并区分 UI 与工程契约", () => {
  withGuard((frontend, run) => {
    const file = "src/customers/Origins.tsx";
    writeFileSync(path.join(frontend, file), [
      'import { DatePicker, Button } from "./Calendar";',
      'import type { ColumnType } from "antd/es/table";',
      'const ok = <><DatePicker/><Button/></>;',
      'import Modal from "antd/es/modal";',
      'import Raw from "antd/lib/button";',
      'import { Tag as AntTag } from "antd";',
      'const Alias = AntTag; const Next = Alias;',
      'const props = { style: { margin: 5 } };',
      'const el = <><Modal/><Raw/><Next/><i {...props}/><b {...{styles: {body:{}}}}/></>;',
      'const active = pools.filter(item => item.status === "ACTIVE");',
      'const staff = employees.filter(item => item.status === "ACTIVE");',
    ].join("\n"));
    const errors = run().stderr;
    expect(errors).not.toContain("[shared-date]");
    for (const id of ["shared-modal", "no-raw-button", "no-antd-tag", "shared-pool"]) {
      expect(errors.split("\n").filter(s => s.includes("[" + id + "] " + file))).toHaveLength(1);
    }
    expect(errors.split("\n").filter(s => s.includes("[no-inline-style] " + file))).toHaveLength(2);
    const engineering = spawnSync(process.execPath, [entry, "--engineering"], { cwd: frontend, encoding: "utf8" });
    expect(engineering.status).toBe(1);
    expect(engineering.stderr).toContain("[shared-pool]");
    expect(engineering.stderr).not.toContain("[no-raw-button]");
  });
});

it("独立卡片和筛选栏不能把零间距当成默认豁免", () => {
  withGuard((frontend, run) => {
    writeFileSync(path.join(frontend, "src/Row.css"), ".ui-stat-row { gap: 0 }\n.ui-filter-bar { gap: 0 }");
    const result = run();
    for (const n of [1, 2]) expect(result.stderr).toContain("[layout-gap] src/Row.css:" + n);
  });
});

it("设计值、验收矩阵和规范文档必须一致，缺失测量不能算通过", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import assert from "node:assert/strict";
    import { renderStandard } from "./scripts/ui/standard_docs.mjs";
    import { summarizeCoverage } from "./scripts/ui/ux-coverage.mjs";
    const doc = readFileSync("../docs/UI设计规范.md", "utf8");
    assert.equal(renderStandard(doc),doc);
    const { validateBaseline, checkModuleLinks, checkScreenshotIndex } = await import("./scripts/ui/standard_docs.mjs");
    const { uiRules, engineeringRules } = await import("./scripts/ui/guard_rules.mjs");
    const archive = readFileSync("../docs/UI设计规范变更记录.md", "utf8");
    validateBaseline(doc, archive);
    assert.throws(() => validateBaseline(doc + "\\n## 版本记录", archive), /历史/);
    assert.throws(() => validateBaseline(doc.replace(/V[0-9]+[.][0-9]+/, "V0.0"), archive), /版本/);
    const [latest, earlier] = archive.split("\\n").filter(line => line.startsWith("### V"));
    assert.throws(() => validateBaseline(doc, archive.replace(earlier, latest)), /重复/);
    const sameDay = earlier.split(" · ")[0] + " · " + latest.split(" · ")[1];
    assert.throws(() => validateBaseline(doc, archive.replace(earlier, sameDay)), /同一日期/);
    assert.throws(() => validateBaseline(doc, archive.replace(earlier, earlier.split(" · ")[0] + " · 2026-02-30")), /日期无效/);
    assert.throws(() => validateBaseline(doc, archive.replace(earlier, "").replace(latest, earlier)), /版本/);
    assert.throws(() => validateBaseline(doc, archive.split("## 规则退役记录")[0]), /归档/);
    const path = new URL("../docs/UI设计规范.md", import.meta.url);
    checkModuleLinks(doc, path);
    const files = ["H5/a.png", "PC/b.png"];
    const index = "## H5 当前界面\\n- [手机](<H5/a.png>)\\n## PC 当前界面\\n- [桌面](<PC/b.png>)";
    checkScreenshotIndex(index, files);
    assert.throws(() => checkScreenshotIndex(index, [...files, "PC/c.png"]), /未登记/);
    assert.throws(() => checkScreenshotIndex(index, files.slice(1)), /失效/);
    assert.throws(() => checkScreenshotIndex(index + "\\n- [重复](<PC/b.png>)", files), /重复/);
    assert.throws(() => checkScreenshotIndex(index.replace("## H5 当前界面", "## 历史界面"), files), /归属/);
    assert.throws(() => checkModuleLinks(doc + "[失效](UI设计/不存在.md)", path), /引用失效/);
    assert.throws(() => checkModuleLinks(doc + "[失效](UI设计/README.md#不存在)", path), /章节链接/);
    assert.throws(() => checkModuleLinks(doc.replaceAll("UI设计/经营中心.md", "UI设计/不存在.md"), path), /目录/);
    assert.throws(() => validateBaseline(doc.replace("### 0.3 ", "### 0.9 "), archive), /章节/);
    assert.throws(() => validateBaseline(doc, archive, uiRules, {...engineeringRules, ...uiRules}), /重复/);
    assert.throws(() => validateBaseline(doc, archive, { invalid: { section: "5", level: "warn" } }), /阻断/);
    assert.throws(() => renderStandard(doc.replace("| UI-22 |", "| UI-23 |")));
    const summary = summarizeCoverage([{ coverage: { search: 2, dialog: 0 } }], ["card", "dialog", "search"]);
    assert.deepEqual(summary.missing, ["card", "dialog"]);
    assert.equal(summary.measured.search, 2);
    assert.deepEqual(summarizeCoverage([], ["card"]).missing, ["card"]);
  `], { cwd: path.join(REPO, "frontend"), encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
});

it("源绑定覆盖解构、静态下标、声明后置及条件展开，局部遮蔽不误报", () => {
  withGuard((frontend, run) => {
    const file = "src/customers/Bindings.tsx";
    writeFileSync(path.join(frontend, file), [
      'import * as UI from "antd"; import { Button } from "antd";',
      'const {Button: Save} = UI; const a = <Save/>;',
      'const Row = UI["Table"]; const b = <Row/>;',
      'function view(){return <Badge/>} const Badge = UI.Tag;',
      'const props={style:{margin:1}}; const c=<i {...(enabled && props)}/>;',
      'function local({Button}){return <Button/>}',
      'const d=<StatCard label={title} amount={data.length}/>;',
      'const e=<StatCard label={title} amount={data.length} kind="count"/>;',
    ].join("\n"));
    const errors = run().stderr;
    for (const [line,id] of [[2,"no-raw-button"],[3,"no-raw-table"],[4,"no-antd-tag"],[5,"no-inline-style"],[7,"count-kind"]]) {
      expect.soft(errors).toContain("[" + id + "] " + file + ":" + line);
    }
    for (const n of [6,8]) expect.soft(errors).not.toContain(file + ":" + n);
  });
});

it("布局覆盖识别嵌套选择器和媒体条件，组件不得重定义基础尺寸", () => {
  withGuard((frontend, run) => {
    const file = "src/customers/Layout.css";
    writeFileSync(path.join(frontend, file), [
      ".ui-stack:hover {gap:20px}", ".ui-stack[data-kind] {row-gap:21px}",
      ".ui-stack { &.tight {gap:24px} }", ":is(.ui-stack,.ui-filter-bar) {gap:28px}",
      "@media (min-width:1280px) { .ui-stat-row {gap:var(--space-2)} }",
      ".small {--ui-control-height:9px;--radius-control:99px}",
      ".ui-stack > .child, :not(.ui-stack) {gap:1px}",
      ".ui-stack { & .child { gap:3px } }",
      ".ui-stack { @media (min-width:900px) { gap:2px } }",
      ".ui-stat-row { @container (width > 600px) { &:hover {gap:2px} } }",
    ].join("\n"));
    const modal = "src/shared/ui/modals/desktop/DesktopModal.css";
    const sheet = path.join(frontend, modal);
    writeFileSync(sheet, readFileSync(sheet, "utf8").replace("width >= 760px","width >= 750px"));
    writeFileSync(path.join(frontend,"H5/Inconsistent.css"), ".ui-stat-row {gap:var(--space-2)}");
    const hook = "H5/shared/hooks/useH5Viewport.ts";
    const viewport = readFileSync(path.join(frontend, hook), "utf8");
    writeFileSync(path.join(frontend, hook), viewport.replace("matchMedia(MOBILE_VIEWPORT_QUERY)", 'matchMedia("(max-width:630px)")'));
    const errors = run().stderr;
    for (const n of [1,2,3,4,5,9,10]) expect.soft(errors).toContain("[layout-gap] " + file + ":" + n);
    expect.soft(errors).toContain("[size-standard] " + file + ":6");
    for (const n of [7,8]) expect.soft(errors).not.toContain(file + ":" + n);
    expect.soft(errors).toContain("[h5-viewport] " + hook);
    expect.soft(errors).toContain("[size-standard] " + modal);
    expect.soft(errors).toContain("[layout-gap] H5/Inconsistent.css");
  });
});

it("同类控件不能用其他页面或主题的命中抵消缺测，正文数值偏离应报错", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import assert from "node:assert/strict";
    import { renderStandard } from "./scripts/ui/standard_docs.mjs";
    import { summarizeCoverage } from "./scripts/ui/ux-coverage.mjs";
    const rows = [{ key: "light", coverage: { field: 2 }, required: ["field"] },
      { key: "dark", coverage: { field: 0 }, required: ["field"] }];
    assert.deepEqual(summarizeCoverage(rows, ["field"]).missing, ["dark/field"]);
    const states = [{ key: "list", width: 1440, state: "light", family: "pc/list", coverage: {search:1} },
      { key: "list", width: 1024, state: "dark", family: "pc/list", coverage: {search:0} },
      { key: "summary", width: 1024, family: "pc/summary", coverage: {search:0} }];
    assert.deepEqual(summarizeCoverage(states, ["search"]).missing, ["1024/list/dark/search"]);
    const doc = readFileSync("../docs/UI设计规范.md", "utf8");
    for (const changed of [
      doc.replace("常规控件高 36px、圆角 9px", "常规控件高 99px、圆角 2px"),
      doc.replace("日期范围 256px", "日期范围 200px"),
      doc.replace("选择使用 30px", "选择使用 40px"),
      doc.replace("横屏高度 ≤500px", "横屏高度 ≤400px"),
      doc.replace("常规控件高 36px", "常规控件高度 56px"),
      doc.replace("≥822px 时排四列", "≥812px 时排四列"),
      doc.replace("≥538px 时排三列", "≥539px 时排三列"),
      doc.replace("≥1040px 最多 4 列", "≥1041px 最多 4 列"),
    ]) {
      assert.notEqual(changed, doc);
      assert.equal(renderStandard(changed), doc);
    }
  `], { cwd: path.join(REPO, "frontend"), encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
});

it("工具栏尺寸归属与嵌套布局不可由业务覆盖", () => {
  withGuard((frontend, run) => {
    const file = "src/customers/ToolbarProbe.css";
    writeFileSync(path.join(frontend, file), [
      ".panel { --toolbar-period: 238px; --toolbar-select: 120px; }",
      ".ui-desktop-toolbar:hover { justify-content: flex-end }",
      ".ui-filter-bar[data-state] { flex-wrap: nowrap }",
      ".ui-filter-bar { @media (min-width: 760px) { &.dense { justify-content: space-between } } }",
      ".ui-filter-bar .inner, :not(.ui-desktop-toolbar) {justify-content: flex-end}",
    ].join("\n"));
    const errors = run().stderr;
    expect(errors).toContain("[pc-token-owner] " + file + ":1");
    for (const line of [2, 3, 4]) expect(errors).toContain("[pc-toolbar-layout] " + file + ":" + line);
    expect(errors).not.toContain(file + ":5");
  });
});

it("静态展开样式、弹窗别名和统计数据按真实用途识别", () => {
  withGuard((frontend, run) => {
    const file = "src/customers/Composition.tsx";
    writeFileSync(path.join(frontend, file), [
      'import {BusinessActionModal as Outer} from "@/shared/ui/modals/BusinessActionModal";',
      'import {BusinessRegistrationForm as Fields} from "@/shared/ui/modals/BusinessRegistrationForm";',
      'const modal=<Outer><Fields/></Outer>;',
      'const props={["style"]:{opacity:1}}; const view=<i {...props}/>;',
      'const other=<i {...Object.assign({}, {styles:{}})}/>;',
      'const payload={amount:record.count}; send(payload);',
      'const stats=<StatRow items={[{amount:record.count}]}/>;',
      'const safe=<i {...{title:"style"}}/>;',
      'const submit=<button type="submit">保存</button>;',
      'const ordinary=<button type="button">选择</button>;',
    ].join("\n"));
    const errors = run().stderr;
    for (const [line, id] of [[3,"shared-registration"],[4,"no-inline-style"],[5,"no-inline-style"],[7,"count-kind"],[9,"no-raw-button"]])
      expect.soft(errors).toContain("[" + id + "] " + file + ":" + line);
    for (const n of [6,8,10]) expect.soft(errors).not.toContain(file + ":" + n);
  });
});

it("工具栏简写、局部改宽和表单内隐式提交与常量展开统一检查", () => {
  withGuard((frontend, run) => {
    const css = "src/customers/LayoutExample.css";
    writeFileSync(path.join(frontend, css), [
      ".ui-filter-bar {flex-flow:row nowrap}",
      ".ui-filter-bar {justify-content:center}",
      ".ui-filter-bar {display:block}",
      ".ui-toolbar-select {width:99px !important}",
      ".ui-filter-bar {flex-flow:row wrap}",
      ".ui-filter-bar .field {width:100%}",
      ":where(:root) {font-size:120%}",
    ].join("\n"));
    const file = "src/customers/SubmitExample.tsx";
    writeFileSync(path.join(frontend, file), [
      "const kind = 'submit' as const;",
      "const attrs={type:kind};",
      "const view=<form><button>提交</button></form>;",
      "const save=<button type={kind}>提交</button>;",
      "const submit=<input {...attrs}/>;",
      "const valid=<form><button type='button'>查看</button></form>;",
      "const standalone=<button>查看</button>;",
      "const other=<input/>;",
      "const clean=<form><button {...attrs} type='button'>查看</button></form>;",
      "const form=<button form='example'>保存</button>;",
    ].join("\n"));
    const result = run();
    expect(result.status).toBe(1);
    const errors = result.stderr;
    for (const line of [1,2,3,4]) expect.soft(errors).toContain("[pc-toolbar-layout] " + css + ":" + line);
    expect.soft(errors).toContain("[font-standard] " + css + ":7");
    for (const line of [5,6]) expect.soft(errors).not.toContain(css + ":" + line);
    for (const line of [3,4,5,10]) expect.soft(errors).toContain("[no-raw-button] " + file + ":" + line);
    for (const line of [6,7,8,9]) expect.soft(errors).not.toContain(file + ":" + line);
  });
});

it("字号、筛选布局和提交语义覆盖等价写法，保留普通控件与后代样式", () => {
  withGuard((frontend, run) => {
    const css = path.join(frontend, "src/customers/Example.css");
    const jsx = path.join(frontend, "src/customers/Example.tsx");
    writeFileSync(css, [
      ":where(html,:root){font-size:125%}", ":root{font:125% sans-serif}", "html:root:not(.large){font-size:88%}",
      ".item{font-size:.7rem}", ".item{font:bold .6em/1.5 sans-serif}",
      ".ui-toolbar-select{flex:0 0 99px}", ".ui-filter-search{flex-basis:50%}",
      ".ui-desktop-toolbar{flex-flow:column wrap}", ".ui-filter-bar{place-content:center}",
      ".ui-toolbar-tools{flex-direction:row-reverse}",
      ":root .item:has(.ui-filter-bar){font:var(--fs-14)/1.2 sans-serif;flex:1}",
    ].join("\n"));
    writeFileSync(jsx, [
      'const a=<form><button type="sumbit"/></form>', 'const b=<form><button type={undefined}/></form>',
      'const attrs={type:"submit"};const c=<button type={attrs.type}/>',
      'const d=<form><button type={ready?"submit":"button"}/></form>',
      'const e=<Form><button/></Form>', 'const f=<form><input type="image"/></form>',
      'const g=<form><button type={ready?"reset":"button"}/></form>',
      'const h=<div role="button" tabIndex={0} onClick={open}>查看</div>',
      'const i=<div role="button" tabIndex={0} onKeyDown={e=>{if(e.key==="Enter"||e.key===" ")open()}} onClick={open}>查看</div>',
    ].join("\n"));
    const result = run();
    expect(result.status).toBe(1);
    for (let i = 1; i <= 10; i++) expect.soft(result.stderr).toContain("Example.css:" + i + " →");
    for (const i of [1,2,3,4,5,6,8]) expect.soft(result.stderr).toContain("Example.tsx:" + i + " →");
    expect(result.stderr).not.toMatch(/Example\.(css:11|tsx:[79]) →/);
  });
});

it("确认操作只由共享组件承接，表单提交按展开顺序及可能分支判定", () => {
  withGuard((frontend, run) => {
    const file = "src/customers/ActionExample.tsx";
    writeFileSync(path.join(frontend, file), [
      'import { Popconfirm as Raw } from "antd"; import * as Ant from "antd";',
      'import { BusinessRegistrationModal, ConfirmButton } from "@/shared/ui";',
      'const saveProps = {onFinish:save}; const invalid = {...saveProps, fixedPurpose:"invalid"};',
      'const a = <Raw onConfirm={save} />;',
      'const b = <Ant.Popconfirm />;',
      'const c = <ConfirmButton title="确认" onConfirm={save}>继续</ConfirmButton>;',
      'const d = <Form {...saveProps} />;',
      'const e = <BusinessRegistrationModal formProps={invalid} />;',
      'const f = <BusinessRegistrationModal formProps={{...saveProps}} />;',
      'const g = <form><button type="button" {...(flag ? {type:"submit"} : {})}/></form>;',
      'const h = <form><button type="button" {...(flag && {type:"submit"})}/></form>;',
      'const i = <form><button {...(flag ? {type:"button"} : {type:"reset"})}/></form>;',
      'const j = <form><button {...props} type="button"/></form>;',
      'const k = <form><button type="button" {...props}/></form>;',
      'const l = <form><button {...(flag ? {type:"button"} : {})}/></form>;',
      'const m = <input {...(flag ? {type:"image"} : {})}/>;',
      'const n = <div role="button" onClick={save} onKeyDown={() => {}}/>;',
      'const clean = <BusinessRegistrationModal formProps={{...invalid, fixedPurpose:"correction"}}/>;',
      'const guarded = <BusinessRegistrationModal {...{formProps: flag ? saveProps : {}}}/>;',
      'const mixed = <Form {...Object.assign({}, saveProps)}/>;',
    ].join("\n"));
    const {stderr,status} = run();
    expect(status).toBe(1);
    for (const [id, lines] of Object.entries({"shared-confirm":[4,5], "form-scope":[7,8,9,19,20], "no-raw-button":[10,11,14,15,16], "keyboard-button":[17]})) {
      for (const n of lines) expect.soft(stderr).toContain("[" + id + "] " + file + ":" + n + " →");
    }
    for (const n of [6,12,13,18]) expect.soft(stderr).not.toContain(file + ":" + n + " →");
  });
});

it("同族视口共享独立必测声明，缺失不混入可选未命中", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { summarizeCoverage } from "./scripts/ui/ux-coverage.mjs";
    const rows = [
      {width:375,key:"list",family:"mobile/list",required:["toggle"],coverage:{toggle:0,dialog:0}},
      {width:390,key:"list",family:"mobile/list",coverage:{toggle:0,dialog:0}},
      {width:375,key:"detail",family:"mobile/detail",coverage:{toggle:0,dialog:0}},
    ];
    const report = summarizeCoverage(rows);
    assert.deepEqual(report.missing, ["375/list/toggle","390/list/toggle"]);
    assert.deepEqual(report.unobserved, ["dialog"]);
    rows.push({width:375,key:"other",family:"mobile/other",coverage:{toggle:2}});
    assert.deepEqual(summarizeCoverage(rows).missing, report.missing);
  `], { cwd: path.join(REPO, "frontend"), encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
});

it("解构和展开不能绕过提交与键盘检查，配置必须接到当前表单", () => {
  withGuard((frontend, run) => {
    const file = "src/customers/FormBinding.tsx";
    writeFileSync(path.join(frontend,file), [
      'import {useOrderFormConfig,FieldConfigScope as Scope} from "@/shared/forms/configurable-field/context";',
      'import {BusinessRegistrationModal as Dialog} from "@/shared/ui"; const Wrap=Dialog;',
      'const opts={type:"submit",props:{onFinish:save},button:{role:"button",onClick:save}};',
      'const {type:kind,props,button}=opts;',
      'const a=<input type={kind}/>;',
      'const b=<Form {...props}/>;',
      'const c=<div {...button}/>;',
      'function Demo(){useOrderFormConfig("A");return <Form onFinish={save}/>}',
      'const d=<Wrap formProps={{fixedPurpose:"identity",onFinish:save}}/>;',
      'const e=<Scope scope="A"><Form onFinish={save}/></Scope>;',
      'const f=<div {...button} onKeyDown={e=>{if(e.key==="Enter"||e.key===" ")save()}}/>;',
      'const g=<div {...button} onKeyDown={()=>{}}/>;',
      'const h=<Form onFinish={save}><Scope scope="A"><CfgItem/></Scope><CfgItem/></Form>;',
      'const bad=<Form onFinish={save}><Scope scope="A"/><input/></Form>;',
      'const {type:fallback="submit"}={}; const image=<input type={fallback}/>;',
      'const {type:safe="submit"}={type:"reset"}; const clear=<input type={safe}/>;',
      'const wrapped=<Wrap renderContent={form=><Scope scope="A">{form}</Scope>} formProps={{onFinish:save}}/>;',
      'const fake=<Wrap renderContent={form=><><Scope scope="A"/>{form}</>} formProps={{onFinish:save}}/>;',
    ].join("\n"));
    const {stderr}=run();
    for(const [line,id] of [[5,"no-raw-button"],[6,"form-scope"],[7,"keyboard-button"],[8,"form-scope"],[12,"keyboard-button"],[13,"form-scope"],[14,"form-scope"],[15,"no-raw-button"],[18,"form-scope"]])
      expect.soft(stderr).toContain("["+id+"] "+file+":"+line+" →");
    for(const line of [9,10,11,16,17]) expect.soft(stderr).not.toContain(file+":"+line+" →");
  });
});

it("巡检汇总按主题纳入弹窗实例和焦点，缺测与失败单独归类", () => {
  const result = spawnSync(process.execPath, ["--input-type=module","-e",`
    import assert from "node:assert/strict";
    import * as metrics from "./scripts/ui/ux-coverage.mjs";
    const rows = [1,0].map((count,i)=>({
      theme:"light",focus:i ? undefined : {sampled:1,failed:1},
      boundaries:{key:"sample",width:i?961:1440,state:"create",family:"pc/sample/create",
        counts:{actions:1},coverage:{dialog:count},required:["dialog"],violations:[]}
    }));
    const result = metrics.summarizeViews(rows);
    assert.equal(result.statusCounts["违规"],1);
    assert.equal(result.statusCounts["未覆盖"],1);
    assert.equal(result.ruleCoverage.focus.failed,1);
    assert.equal(result.ruleCoverage.focus.unobserved,1);
    assert.equal(result.ruleCoverage.dialog.measured,1);
  `], {cwd:path.join(REPO,"frontend"),encoding:"utf8"});
  expect(result.status,result.stderr).toBe(0);
});

it("检查配置覆盖、解构剩余属性、有效按键和命令式确认的来源", () => {
  withGuard((frontend, run) => {
    const file = "src/customers/Checks.tsx";
    writeFileSync(path.join(frontend,file), [
      'import {FieldConfigScope as Scope,FieldConfigContext} from "@/shared/forms/configurable-field/context";',
      'import * as UI from "antd"; const {modal:m}=UI.App.useApp();',
      'const a=<Form onFinish={save}><Scope scope="A"><span>说明</span></Scope><Form.Item name="amount"><Input/></Form.Item></Form>;',
      'const b=<FieldConfigContext.Provider value={undefined}><Form onFinish={save}/></FieldConfigContext.Provider>;',
      'const {title,...rest}={title:"x",type:"image",onFinish:save}; const {type,...safe}=rest;',
      'const c=<input {...rest}/>;',
      'const d=<Form {...rest}/>;',
      'const e=<Form {...rest} onFinish={undefined}/>;const f=<input {...safe}/>;',
      'function noop(){} const g=<div role="button" onClick={save} onKeyDown={noop}/>;',
      'const h=<div role="button" onClick={save} onKeyDown={e=>{if(e.key==="Enter") save()}}/>;',
      'const i=<div role="button" onClick={save} onKeyDown={e=>e.preventDefault()}/>;',
      'const j=<div role="button" onClick={save} onKeyDown={e=>e.key==="Enter" && save()} onKeyUp={e=>e.key===" " && save()}/>;',
      'UI.Modal.confirm({});',
      'm.confirm({});',
      'window.confirm("确定");',
      'api.confirm({});function valid(confirm){confirm()}',
      'const k=<Form onFinish={save}><Scope scope="A"><Form.Item name="amount"><Input/></Form.Item></Scope></Form>;',
      'const l=<Form onFinish={save}><Scope scope="A"><Form onFinish={save}><CfgItem/></Form></Scope></Form>;',
      'const {id,...props}={id:1,style:{padding:3}}; const styled=<div {...props}/>;',
      'const {style,...clean}={id:1,style:{padding:3}}; const good=<div {...clean}/>;',
      'const [popup]=UI.Modal.useModal();popup.confirm({});',
      'const scope={scope:undefined}; const unbound=<Scope {...scope}><Form onFinish={save}/></Scope>;',
      'const mixed=<Form onFinish={save}><Scope scope="A"><CfgItem/></Scope><Form.Item name="note"><Input/></Form.Item></Form>;',
      'const empty=<FieldConfigContext.Provider value={{}}><Form onFinish={save}/></FieldConfigContext.Provider>;',
    ].join("\n"));
    writeFileSync(path.join(frontend,"src/customers/confirm.ts"), 'import {Modal as M} from "antd"; M.confirm({});');
    const {stderr,status} = run();
    expect(status).toBe(1);
    for (const [id, lines] of Object.entries({"form-scope":[3,4,7,18,22,23,24],"no-inline-style":[19],"no-raw-button":[6],"keyboard-button":[9,10,11],"shared-confirm":[13,14,15,21]}))
      for (const n of lines) expect.soft(stderr).toContain("[" + id + "] " + file + ":" + n + " →");
    expect.soft(stderr).toContain("[shared-confirm] src/customers/confirm.ts:1");
    for (const n of [8,12,16,17,20]) expect.soft(stderr).not.toContain(file + ":" + n + " →");
  });
});

it("专项证据校验构建、状态清单并从原始结果重新判定", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import {summarizeViews,stateViews} from "./scripts/ui/ux-coverage.mjs";
    const view = {theme:"light",boundaries:{key:"sample",width:390,state:"create",counts:{actions:1,viewport:1,containers:1},coverage:{dialog:1},required:["dialog"],violations:[]},
      contrast:{scanned:1,fails:[{ratio:1}],review:[],pixels:{checked:0,failed:0,revealed:0}},accessibilityFailures:[],
      a11y:{controls:1,textCount:1,images:0,imgNoAlt:0,tiny:[],headings:[],missingName:[],hiddenFocusable:[],keyboardUnreachable:[],tinyTargets:[],spacedTargets:[]}};
    const report = {build:"a",expectedStates:{"390":["create"]},views:[view]};
    assert.throws(()=>stateViews(report,"light","a"));
    assert.equal(summarizeViews(stateViews(report,"light","a",report.expectedStates)).statusCounts["违规"],1);
    assert.throws(()=>stateViews(report,"light","b"));
    assert.throws(()=>stateViews(report,"dark","a"));
    assert.throws(()=>stateViews({...report,views:[view,view]},"light","a"));
    assert.throws(()=>stateViews({...report,expectedStates:{}},"light","a"));
    view.contrast.fails=[];
    assert.equal(summarizeViews([view]).statusCounts["通过"],1);
    delete view.a11y;
    assert.equal(summarizeViews([view]).statusCounts["未覆盖"],1);
  `], {cwd:path.join(REPO,"frontend"),encoding:"utf8"});
  expect(result.status,result.stderr).toBe(0);
});

it("停用配置、作用域不符、方法提交和无效激活均阻断",()=>{
  withGuard((frontend,run)=>{
    const file="src/customers/Activation.tsx";
    writeFileSync(path.join(frontend,file),[
      'import {FieldConfigScope as Scope} from "@/shared/forms/configurable-field/context"; import * as UI from "antd";',
      '<Scope scope="A" active={false}><Form onFinish={save}/></Scope>;',
      '<Scope scope="A" active><BusinessRegistrationForm scope="B" onFinish={save}/></Scope>;',
      '<Form onFinish={save}><Scope scope="A" active><Alert/></Scope></Form>;',
      '<Form {...{onFinish(){save()}}}/>;',
      '<div role="button" onClick={save} onKeyDown={e=>{if(e.key==="Enter")save();if(e.key===" ")e.preventDefault()}}/>;',
      '<div role="button" onClick={save} onKeyDown={()=>save()}/>;',
      'UI.Modal.useModal()[0].confirm({});',
      '<div role="button" onClick={save} onKeyDown={e=>console.log(e)}/>;',
    ].join("\n"));
    const {stderr}=run();
    for(const n of [2,3,4,5,6,7,8,9]) expect.soft(stderr).toContain(file+":"+n+" →");
  });
});

it("跨模块按实际字段和激活分支判定，名称与引用不能代替证据", () => {
  withGuard((frontend,run)=>{
    const file="src/customers/Consumer.tsx";
    writeFileSync(path.join(frontend,"src/customers/Parts.tsx"),[
      'export function BlankPanel(){return <span/>}',
      'export const Atom=()=> <Form.Item name="title"><Input/></Form.Item>;',
      'export function good(e){if(e.key==="Enter" || e.key===" ") save()}',
      'export function bad(e){if(e.key==="Enter") save()}',
      'export const fake=e=>{if(e.key!=="Enter" && e.key!==" ") save()};',
    ].join("\n"));
    writeFileSync(path.join(frontend,"src/customers/Bridge.ts"),'export * from "./Parts";');
    writeFileSync(path.join(frontend,file),[
      'import {FieldConfigScope as Scope} from "@/shared/forms/configurable-field/context";',
      'import {BlankPanel,Atom as X,good as activate,bad,fake} from "./Bridge";',
      '<Form onFinish={save}><Scope scope="A"><X/></Scope></Form>;',
      '<Form onFinish={save}><Scope scope="A"><BlankPanel/></Scope></Form>;',
      '<Form onFinish={save}><Scope scope="A"><Input/></Scope><X/></Form>;',
      ...["activate","bad","fake","missing","props.handle","makeUnknown()"].map(fn =>
        '<div role="button" onClick={save} onKeyDown={'+fn+'}/>;'),
    ].join("\n"));
    const {stderr}=run();
    for(const line of [3,6]) expect.soft(stderr).not.toContain(file+":"+line+" →");
    for(const line of [4,5,7,8,9,10,11]) expect.soft(stderr).toContain(file+":"+line+" →");
  });
});

it("按组件、布局、交互清点实测证据，缺实例和整类漏测均阻断", () => {
  const result = spawnSync(process.execPath, ["--input-type=module","-e",`
    import assert from "node:assert/strict";
    import {summarizeViews} from "./scripts/ui/ux-coverage.mjs";
    const view={boundaries:{counts:{actions:1,viewport:1,containers:1},coverage:{dialog:1,section:1},
      inventory:{component:{dialog:2},layout:{section:1},interaction:{validation:1}},required:[],violations:[]},
      contrast:{scanned:1,fails:[],review:[]},a11y:{textCount:1,controls:1,headings:[],tiny:[],missingName:[],
        hiddenFocusable:[],keyboardUnreachable:[],tinyTargets:[],spacedTargets:[]}};
    const result=summarizeViews([view]);
    assert.equal(result.statusCounts["未覆盖"],1);
    assert.equal(result.inventory.component.dialog.missing,1);
    assert.equal(result.inventory.layout.section.measured,1);
    assert.equal(result.inventory.interaction.validation.missing,1);
    assert.equal(result.ruleCoverage.dialog.failed,0);
    assert.equal(result.ruleCoverage.dialog.missing,1);
  `], {cwd:path.join(REPO,"frontend"),encoding:"utf8"});
  expect(result.status,result.stderr).toBe(0);
});

it("实际字段服从最近配置，按键按值类型和实际点击动作判定", () => {
  withGuard((frontend,run) => {
    const file="src/customers/GuardPaths.tsx";
    const button=(body:string)=>'<div role="button" onClick={save} onKeyDown={e=>{'+body+'}}/>;';
    writeFileSync(path.join(frontend,file),[
      'import {FieldConfigScope as Scope} from "@/shared/forms/configurable-field/context";',
      'function Input(){return <span/>}',
      '<Form onFinish={save}><Scope scope="A"><Input/></Scope></Form>;',
      '<Scope scope="A"><Form scope="A" onFinish={save}><Scope scope="B"><input/></Scope></Form></Scope>;',
      '<Scope scope="A"><Form scope="A" onFinish={save}><Scope scope="A" active={false}><input/></Scope></Form></Scope>;',
      '<Scope scope="B"><Form scope="A" onFinish={save}><Scope scope="A"><input/></Scope></Form></Scope>;',
      button('if(e.key===13||e.key===32)save()'),
      button('if(e.key==="Enter"||e.key===" ")Math.random()'),
      button('if(e.key==="Enter"||e.key===" "||true)save()'),
      button('switch(e.key){case "Enter":case " ":save();break;}'),
      button('if(e.key!=="Enter"&&e.key!==" ")return;save()'),
      button('if(e.keyCode===13||e.keyCode===32)save()'),
      button('if(e.key==="Enter"||e.key===" ")other()'),
      button('if(e.key==="Enter"||e.key===" ")return;save()'),
      '<BusinessRegistrationModal formProps={{scope:"A",onFinish:save}} renderContent={f=><Scope scope="A"><Scope scope="B">{f}</Scope></Scope>}/>;',
      '<Scope scope="A"><BusinessRegistrationModal formProps={{scope:"A",onFinish:save}} renderContent={f=><Scope scope="B">{f}</Scope>}/></Scope>;',
      'const submit=()=>api.save();<div role="button" onClick={submit} onKeyDown={e=>{if(e.code==="Enter"||e.code==="Space")submit()}}/>;',
    ].join("\n"));
    const {stderr}=run();
    for(const line of [3,4,5,7,8,9,13,14,15,16]) expect.soft(stderr).toContain(file+":"+line+" →");
    for(const line of [6,10,11,12,17]) expect.soft(stderr).not.toContain(file+":"+line+" →");
  });
});

it("实测表单缺少实例、焦点或无障碍明细统一标记缺测", () => {
  const result=spawnSync(process.execPath,["--input-type=module","-e",`
    import assert from "node:assert/strict";
    import {summarizeViews} from "./scripts/ui/ux-coverage.mjs";
    const row={boundaries:{width:1440,viewportName:"desktop",counts:{actions:1,viewport:1,containers:1},
      inventory:{component:{formControl:10,formLabel:10,formPair:10}},coverage:{formControl:1,formLabel:1,formPair:1},required:[],violations:[]},
      a11y:{controls:3,textCount:4},contrast:{scanned:1,fails:[],review:[]}};
    const report=summarizeViews([row]);
    assert.equal(report.statusCounts["未覆盖"],1);
    for (const key of ["formControl","formLabel","formPair","focus","a11y"]) {
      assert(row.missing.includes(key));assert.equal(report.ruleCoverage[key].missing,1);
    }
    assert.equal(report.inventory.component.formPair.missing,9);
    row.boundaries.width=390;
    row.boundaries.viewportName="mobile-standard";
    assert.equal(summarizeViews([row]).ruleCoverage.focus.missing,1);
    row.focus={sampled:16,failed:0};
    assert.equal(summarizeViews([row]).ruleCoverage.focus.missing,0);
    row.a11y={};row.contrast={};
    assert.equal(summarizeViews([row]).statusCounts["未覆盖"],1);
  `],{cwd:path.join(REPO,"frontend"),encoding:"utf8"});
  expect(result.status,result.stderr).toBe(0);
});

it("跨文件逐字段检查配置，键盘与点击的调用参数和次数必须一致",()=>{
  withGuard((frontend,run)=>{
    const file="src/customers/Paths.tsx";
    writeFileSync(path.join(frontend,"src/customers/Inner.tsx"),[
      'import {FieldConfigScope as Scope} from "@/shared/forms/configurable-field/context";',
      'import {Input as TextField} from "antd";',
      'export function Wrong(){return <><input/><Scope scope="B"><TextField/></Scope></>}',
      'export const Correct=()=> <Scope scope="A"><input/></Scope>;',
      'export const Middle=()=> <Wrong/>;',
    ].join("\n"));
    const branch='if(e.key==="Enter"||e.key===" ")';
    const button=(body:string,click="save",up="")=>'<div role="button" onClick={'+click+'} onKeyDown={e=>{'+body+'}} '+up+'/>';
    writeFileSync(path.join(frontend,file),[
      'import {FieldConfigScope as Scope} from "@/shared/forms/configurable-field/context";',
      'import {Middle,Correct} from "./Inner";',
      '<Scope scope="A"><Form scope="A" onFinish={save}><Middle/></Form></Scope>;',
      '<Form scope="A" onFinish={save}><Correct/></Form>;',
      button(branch+'setOpen(false)','()=>setOpen(true)'),
      button(branch+'track()','()=>{track();save()}'),
      button(branch+'save()','save','onKeyUp={e=>{'+branch+'save()}}'),
      button('if(e.key==="Enter"||e.key===" "||e.key==="a")save()'),
      button('const k=e.key;if(k==="Enter"||k===" ")save()'),
      button(branch+'{save();save()}'),
      button(branch+'{track();save()}','()=>{track();save()}'),
      button('const {code:k}=e;if(k==="Enter"||k==="Space")save()'),
      button('if(e.keyCode===13||e.keyCode===32||e.keyCode===65)save()'),
    ].map(s=>s+";").join("\n"));
    const {stderr}=run();
    for(const n of [3,5,6,7,8,10,13]) expect.soft(stderr).toContain(file+":"+n+" →");
    for(const n of [4,9,11,12]) expect.soft(stderr).not.toContain(file+":"+n+" →");
  });
});

it("巡检损坏字段、缺失像素及预期和实测同时缩减均阻断",()=>{
  const result=spawnSync(process.execPath,["--input-type=module","-e",`
    import assert from "node:assert/strict";
    import {summarizeViews,stateViews} from "./scripts/ui/ux-coverage.mjs";
    const row={theme:"light",boundaries:{width:390,state:"create",counts:{actions:1,viewport:1,containers:1},
      inventory:{component:{formControl:3}},instanceIds:{formControl:[1,2,3]},coverage:{formControl:3},required:[],violations:[]},
      a11y:{controls:3,textCount:4,images:0,imgNoAlt:0,headings:[],tiny:[],missingName:[],hiddenFocusable:[],keyboardUnreachable:[],tinyTargets:[],spacedTargets:[]},
      contrast:{scanned:4,fails:[],review:[],pixels:{checked:2,failed:0,revealed:0}}};
    function check(view) {
      const expectedStates={390:["create"]};
      return summarizeViews(stateViews({build:"b",expectedStates,views:[view]},"light","b",expectedStates));
    }
    assert.equal(check(structuredClone(row)).statusCounts["通过"],1);
    for(const [group,key] of [["boundaries","counts"],["boundaries","coverage"],["boundaries","required"],["boundaries","violations"],["a11y","imgNoAlt"],["contrast","pixels"]]){
      const v=structuredClone(row);delete v[group][key];
      assert.equal(check(v).statusCounts["未覆盖"],1,key);
    }
    for(const edit of [v=>v.boundaries.violations=[null],v=>v.boundaries.required=1,v=>v.boundaries.counts.actions="3",v=>v.contrast.pixels.failed=4,v=>v.a11y.imgNoAlt=-1]){
      const v=structuredClone(row);edit(v);assert.equal(check(v).statusCounts["未覆盖"],1);
    }
    row.boundaries.inventory.component.formControl=row.boundaries.coverage.formControl=1;
    const report=check(row);
    assert.equal(report.statusCounts["未覆盖"],1);
    assert.equal(report.inventory.component.formControl.missing,2);
  `],{cwd:path.join(REPO,"frontend"),encoding:"utf8"});
  expect(result.status,result.stderr).toBe(0);
});
