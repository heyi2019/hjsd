/** UI 组件库静态守卫（零依赖，构建前跑）。
 * 挡的是「构建期即可判定」的回归：计数被当金额渲染、页面绕过组件库各写一套、端口回退 8000。
 * 用法：npm run guard（已挂在 npm run check 之前）。
 *
 * 规则分两级：
 * - 构建阻断：会导致页面运行错误或产生错误数据格式的检查。
 * - 规范提示：用于架构/视觉一致性，输出 warning，但不阻断开发构建。
 */
import { checkH5Css } from "./h5_ui_guard.mjs";
import { checkDesktopCss } from "./desktop_ui_guard.mjs";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(process.cwd(), "src");

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });

// 全量文件列表只遍历一次（原 pages() 与规则 9/10/11/13/14 各自 walk(SRC) 重复整树扫描）。
const ALL_FILES = [...walk(SRC), ...walk(join(process.cwd(), "H5"))];

/** 页面文件：排除组件库本体，否则守卫会自己告自己。
 * 同时排除 *.test.tsx：测试夹具常用裸 <Button> / <Table> / <Tag> 模拟外部提交入口与
 * 表格渲染，它们不产出产品 UI，不应被「页面不得绕过组件库」系列规则管辖。
 * 规则 11 / 13 / 14 早已显式排除测试文件，此处统一口径（2026-11-02）。 */
const pages = () =>
  ALL_FILES.filter((f) => f.endsWith(".tsx") && !/\.test\.tsx$/.test(f) && !f.includes(join("shared", "ui")) && !f.includes(join("auth", "LoginPage")) && !f.includes(join("auth", "ChangePasswordPage")) && !f.includes(join("auth", "UserCenterPage")));

/** 计数语义的 label：必须显式 kind: "count"，否则被 MoneyText 渲染成 "1.00"。 */
const COUNT_LABELS = [
  "资金池数量", "订单总数",
  "待处理", "TH 未闭环", "在库 / 分期中", "在库账号", "已售", "客户总数",
  "启用中", "已停用", "合约数", "逾期合约", "归集总数", "待结算", "订单数",
];

const ADVISORY_RULES = new Set([
  "no-antd-statistic",
  "no-antd-tag",
  "no-raw-button",
  "no-raw-table",
  "normalize-error",
  "stack-gap",
  "no-inline-style",
  "style-alias",
  "responsive-fallback",
  "form-scope",
  "no-raw-select",
]);
const failures = [];
const advisories = [];
const fail = (rule, detail) => {
  const target = ADVISORY_RULES.has(rule) ? advisories : failures;
  target.push(`  [${rule}] ${detail}`);
};

// 弹窗必须通过共享入口分派端别，避免新业务窗口直接使用 antd Modal。
const modalOwners = new Set(["BusinessActionModal", "FeatureModal", "ConfirmDialog"]
  .map(name => join(SRC, "shared", "ui", "modals", name + ".tsx")));
for (const file of ALL_FILES) {
  if (!file.endsWith(".tsx") || file.endsWith(".test.tsx") || modalOwners.has(file)) continue;
  const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  if (/import\s*\{[^}]*\bModal\b[^}]*\}\s*from\s*["']antd["']/.test(code)) {
    fail("shared-modal", relative(process.cwd(), file) + " → 使用 BusinessRegistrationModal、BusinessActionModal、FeatureModal 或 ConfirmDialog");
  }
}

// 规则 1：计数型指标必须显式 kind: "count"
for (const file of pages()) {
  const text = readFileSync(file, "utf8");
  for (const label of COUNT_LABELS) {
    const pattern = new RegExp(`label: "${label}",[\\s\\S]{0,160}?amount:`, "g");
    for (const hit of text.matchAll(pattern)) {
      const segment = text.slice(hit.index, hit.index + hit[0].length);
      if (!/kind:\s*("count"|'count'|\{"count"\})/.test(segment)) {
        fail("count-kind", `${relative(process.cwd(), file)} → label: "${label}" 缺 kind: "count"`);
      }
    }
  }
}

// 规则 2~4：页面不得绕过组件库
const BANNED = [
  ["no-antd-statistic", (t) => t.includes("<Statistic"), "须用 StatCard / StatRow"],
  ["no-antd-tag", (t) => /<Tag[ >]/.test(t), "须用 StatusTag"],
  ["no-raw-button", (t) => /<Button(?![\w.])/.test(t), "写操作须用 PermissionButton 权限门控"],
  // 禁止裸 <Table>：注意「标签后紧跟空格/尖括号」的写法会被 JSX 多行排版绕过
  // （`<Table` 换行接属性时其后是换行符，旧正则 `[ >]` 不匹配）——2026-11 实测
  // 三处裸表因此从未被本规则拦到。改用「标签名后不得紧跟标识符字符」判定。
  ["no-raw-table", (t) => /<Table(?![\w.])/.test(t), "须用 DataTable 统一列表壳"],
];
// 精确豁免只读动作；后续在同一文件新增裸按钮仍会被守卫提示。
const READ_ONLY_BUTTONS = new Map([
  ["src/settings/users/teams/GuestInvitation.tsx", [
    '<Button disabled={action.pending} onClick={close}>关闭</Button>',
  ]],
  ["src/business/shared/order_detail/DesktopOrderDetail.tsx", [
    '<Button type="link" icon={<UpOutlined />} onClick={summary.onCollapse}>收起详情</Button>',
  ]],
  ["src/business/installments/InstallmentsPanel.tsx", [
    '<Button type="link" onClick={() => setDetailContractId(row.id)}>查看</Button>',
    '<Button onClick={() => setDetailContractId(null)}>关闭</Button>',
    '<Button type="link" onClick={() => { setStatus(undefined); setDateRange(null); setPage(1); }}>清空分期筛选条件</Button>',
  ]],
  ["src/business/orders/ledger/OrdersLedgerTable.tsx", [
    `<Button type="link" onClick={() => {
          list.setKeyword(""); list.setDateRange(null); list.setOrderStatusFilter("all"); list.setOrderTypeFilter("all");
          list.setBusinessModeFilter("all"); list.setGameTypeFilter("all"); list.setAllocationStatus("all");
          list.setInventoryStatusFilter("all"); list.setInventoryOperatorIds([]); list.setSaleOperatorIds([]); list.setMineOrders(false); setPage(1);
        }}>清空订单筛选条件</Button>`,
  ]],
  ["src/customers/shared/CustomerListEmpty.tsx", [
    '<Button type="link" onClick={onClear}>清空{subject}筛选条件</Button>',
  ]],
  ["src/operations/reports/shared.tsx", [
    '<Button type="link" onClick={range.showAll}>查看全部时间</Button>',
    '<Button type="link" onClick={clearPerson}>清空人员筛选</Button>',
    '<Button type="link" onClick={clearTeam}>清空团队筛选</Button>',
  ]],
  ["src/business/orders/ledger/OrdersLedgerExpandedRow.tsx", [
    '<Button size="small" onClick={(event) => { event.stopPropagation(); void editor.loadLedgerDetail(order); }}>重新加载订单详情</Button>',
  ]],
  ["src/finance/reconciliation/modals/ReconciliationModal.tsx", [
    '<Button size="small" onClick={retry}>重试</Button>',
  ]],
  ["src/finance/shared/FundsActionModal.tsx", [
    '<Button disabled={write.pending} onClick={() => { if (!write.isPending()) onCancel(); }}>取消</Button>',
  ]],
  ["src/business/inventory/InventoryPanel/InventoryLedger.tsx", [
    '<Button type="link" onClick={clearQuery}>清空查询条件</Button>',
    '<Button size="small" onClick={() => { list.setNonzeroTransitCost(false); list.setPage(1); }}>清除在途成本筛选</Button>',
  ]],
  ["src/settings/config_center/field_configuration/form_fields/OrderFormFieldsPanel.columns.tsx", [
    '<Button type="link" size="small" aria-label={`重试${label}`} onClick={() => void resource.reload()}>重试</Button>',
  ]],
  ["src/operations/reports/commission/CommissionReport.tsx", [
    '<Button type="link" aria-label={label} onClick={(event) => { event.stopPropagation(); setDetailOrderId(row.order_id); }}>{text}</Button>',
  ]],
  ["src/operations/reports/profit/OrderProfitReport.tsx", [
    '<Button type="link" onClick={() => setDetailOrderId(row.order_id)}>{value}</Button>',
  ]],
  ["src/settings/business_dictionary/BusinessDictionaryPanel.tsx", [
    '<Button size="small" onClick={() => setLoadVersion((value) => value + 1)}>重试</Button>',
    '<Button size="small" onClick={() => { setOpen(false); setDocumentState(null); setLoadVersion((value) => value + 1); }}>放弃修改并重新加载</Button>',
  ]],
  ["src/workbench/notifications/ProfitNotificationModal.tsx", [
    '<Button type="link" onClick={() => setAttempt((n) => n + 1)}>重试</Button>',
    '<Button type="primary" onClick={() => setShowOrderDetail(true)}>查看订单详情</Button>',
  ]],
  ["src/business/profit_allocation/OrderAllocationModal.tsx", [
    '<Button htmlType="button" disabled={false} onClick={() => setShowOrderDetail(true)}>查看订单详情</Button>',
    '<Button disabled={write.pending} onClick={cancelEditing}>取消</Button>',
  ]],
  ["src/business/shared/operations/profile-modal.tsx", [
    '<Button disabled={saving} onClick={cancelEditing.requestClose}>取消</Button>',
  ]],
  ["src/business/shared/order_detail/OrderDetailExecutionSection.tsx", [
    // 仅更新编辑草稿，实际保存由外层写操作及权限控制负责。
    '<Button type="link" size="small" onClick={() => onOrderExtraChange?.(item.orderId, "business_responsible_ids", defaultOperatorIds)}>关联当前操作人</Button>',
  ]],
  ["src/business/shared/order_detail/OrderDetailDialog.tsx", [
    '<Button type="link" onClick={() => setAttempt((n) => n + 1)}>重试</Button>',
  ]],
  ["src/business/shared/rebate/RebateModal.tsx", [
    '<Button onClick={retryDetails}>重试加载</Button>',
  ]],
  ["src/business/shared/order_detail/editing/ReferenceDataErrors.tsx", [
    '<Button type="link" size="small" onClick={() => { void retryEmployees().catch(() => undefined); }}>重试员工</Button>',
    '<Button type="link" size="small" onClick={() => { void retryPools().catch(() => undefined); }}>重试资金账户</Button>',
  ]],
]);
// 可关闭的筛选条件不是业务状态；只豁免该标签的精确入口。
const FILTER_TAGS = new Map([
  ["src/business/orders/ledger/OrdersLedgerCard.tsx", [
    '<Tag closable closeIcon={<span aria-label="清除订单状态筛选">×</span>}',
  ]],
]);
for (const [rule, probe, hint] of BANNED) {
  for (const file of pages()) {
    let text = readFileSync(file, "utf8");
    const rel = relative(process.cwd(), file).replaceAll("\\", "/");
    if (rule === "no-raw-button") {
      for (const button of READ_ONLY_BUTTONS.get(rel) ?? []) text = text.replace(button, "");
    }
    if (rule === "no-antd-tag") {
      for (const tag of FILTER_TAGS.get(rel) ?? []) text = text.replace(tag, "");
    }
    if (probe(text)) {
      fail(rule, `${relative(process.cwd(), file)} ${hint}`);
    }
  }
}

// 规则 5：端口不得回退 8000（已被 Docker 占用）
const client = readFileSync(join(SRC, "shared/api/client.ts"), "utf8");
if (client.includes("127.0.0.1:8000")) fail("port", "client.ts 仍指向 8000（应为 8123）");
if (!client.includes("127.0.0.1:8123")) fail("port", "client.ts 缺少 8123 兜底基址");

// 规则 6：StatusTag 必须覆盖后端状态枚举（否则页面上直接露出英文枚举）
const enumsPy = readFileSync(
  join(process.cwd(), "..", "backend", "app", "domain", "enums.py"),
  "utf8",
);
const statusTagSrc = readFileSync(join(SRC, "shared", "ui", "StatusTag.tsx"), "utf8");
const labelBlockM = statusTagSrc.match(/const LABELS[^=]*=\s*\{([\s\S]*?)\n\};/);
const labelKeys = labelBlockM
  ? [...labelBlockM[1].matchAll(/^\s{2}([A-Z_]+):/gm)].map((m) => m[1])
  : [];
// 这些枚举的值会直接进 StatusTag，必须全部有中文标签
const STATUS_ENUMS = [
  "OrderStatus", "InstallmentStatus", "AccountStatus", "PoolStatus", "DepositStatus",
];
/** 取枚举块。注意：传给 new RegExp 的模式里反斜杠必须双写（`\\(`），
 *  否则 JS 字符串会把 `\(` 变成空转义 `(`，整条规则静默失效。 */
const ENUM_BLOCK = (name) =>
  new RegExp(`class ${name}\\(StrEnum\\):[\\s\\S]*?(?=\\n(?:class|def) )`);

for (const enumName of STATUS_ENUMS) {
  const m = enumsPy.match(ENUM_BLOCK(enumName));
  if (!m) {
    fail("status-label", `后端未找到枚举 ${enumName}，规则 6 覆盖不完整`);
    continue;
  }
  const values = [...m[0].matchAll(/^\s+[A-Z_]+\s*=\s*"([A-Z_]+)"/gm)].map((x) => x[1]);
  if (values.length === 0) {
    fail("status-label", `枚举 ${enumName} 解析出 0 个值，正则可能已失效`);
    continue;
  }
  for (const v of values) {
    if (!labelKeys.includes(v)) fail("status-label", `StatusTag 缺 ${enumName}.${v} 的中文标签`);
  }
}

// 规则 7：normalizeError 必须来自共享层，禁止各页面复制一份。
// 背景：曾有 11 个页面各自复制一份逐字相同的实现，修复一处网络层文案要改 11 个文件，
// 且极易漏改。共享实现见 shared/api/client.ts。
const SHARED_CLIENT = join(SRC, "shared", "api", "client.ts");
for (const file of pages()) {
  if (file === SHARED_CLIENT) continue;
  const text = readFileSync(file, "utf8");
  // 解析出 0 个匹配也算失败——说明正则本身可能已失效（见 ENUM_BLOCK 注释）。
  const match = text.match(/function\s+normalizeError\s*\(/);
  if (match) {
    fail(
      "normalize-error",
      `${relative(process.cwd(), file)} → 重复实现 normalizeError，应从 shared/api/client 导入`,
    );
  }
  // 导入路径校验必须容许相对前缀：页面多在 src/<域>/ 下，真实导入串是
  // `"../shared/api/client"`；原正则 /from\s+"[^"]*api\/client"/ 虽能匹配该串，
  // 但它同时会匹配 `"../shared/api/client-foo"` 这类无关模块。
  // 改为锚定到具体共享模块，并显式排除自引用（本文件即 shared/api/client.ts，已在上面 continue）。
  if (/\bnormalizeError\s*\(/.test(text) && !/from\s+"[^"]*shared\/api\/client"/.test(text)) {
    fail("normalize-error", `${relative(process.cwd(), file)} → 调用 normalizeError 但未从共享层导入`);
  }
}

// 规则 8：`.ui-stack` 的直接子组件不得自带 margin-block-end。
// 背景（实测事故）：父级 .ui-stack gap:16px 与子组件 margin-block-end:16px
// 叠加成 32px，导致全站块间距呈 [32,32,32,16] 锯齿，与设计令牌 16px 不符。
// 纵向节奏必须由单一机制（父级 gap）独占。
// 白名单：.ui-error-banner 的 12px 是刻意的小间距，且非 .ui-stack 直接子元素。
// 只检查唯一定义文件 ui-components.css：全量扫描会对每个不含该选择器的 CSS
// 误报「未找到声明块」（第一版就是这么翻车的）。
const STACK_CHILD_MARGIN_BAN = [".ui-page-header", ".ui-stat-row"];
const uiComponentsCss = join(SRC, "shared", "styles", "ui-components.css");
if (!existsSync(uiComponentsCss)) {
  fail("stack-gap", `缺少 ${relative(process.cwd(), uiComponentsCss)}，规则 8 无从检查`);
} else {
  const text = readFileSync(uiComponentsCss, "utf8");
  for (const sel of STACK_CHILD_MARGIN_BAN) {
    const re = new RegExp(`(^|\\})\\s*${sel.replace(".", "\\.")}\\s*\\{([^}]*)\\}`, "gm");
    const found = [...text.matchAll(re)];
    // 解析出 0 个声明块也算失败——说明选择器改名了，规则已失效（见 ENUM_BLOCK 注释）。
    if (found.length === 0) {
      fail("stack-gap", `ui-components.css 未找到 ${sel} 声明块，规则 8 覆盖不完整`);
      continue;
    }
    for (const m of found) {
      if (/margin-block-end\s*:\s*(var\(--space-\d|[\d.]+px)/.test(m[2])) {
        fail(
          "stack-gap",
          `ui-components.css → ${sel} 带 margin-block-end，会与 .ui-stack 的 gap 叠加成双倍间距`,
        );
      }
    }
  }
}

// 规则 9：CSS 自定义属性（令牌）不得「引用了但从未定义」。
// 背景（实测事故 2026-10-04）：ui-components.css 引用 var(--font-caption-2)，
// 但 tokens.css 只有 --font-caption 与 --font-nav-caption，没有 --font-caption-2。
// var() 引用不存在的自定义属性时，**整条声明作废且零报错**，静默回落浏览器默认
// （实测 font 简写整体失效、字号退回 13px，恰与父级继承值撞车而看不出异常）。
// 这类缺陷 tsc / vite / 现有 8 条规则全都抓不到，只能靠交叉比对声明与引用。
const cssFiles = ALL_FILES.filter((f) => f.endsWith(".css"));
/**
 * 剥注释必须能跨行：块注释 /* ... *\/ 常整段跨多行（如 tokens.css 里
 * 示例说明可能包含不会实际使用的 CSS 令牌），
 * 只做单行 replace 的话，注释第二行起的 `var(--bp-*)` 会被当成真代码 →
 * 规则 9 首次运行就误报（实测 var(--bp-) 这种根本不可能的变量名 = 典型症状）。
 * 故先整块去注释，再按行处理。
 */
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "");
// 当前构建未配置自定义媒体查询转换，禁止会被浏览器静默忽略的断点写法。
const cssSources = new Map(cssFiles.map(file => [relative(process.cwd(), file).split("\\").join("/"), readFileSync(file, "utf8")]));
checkH5Css(cssSources, fail);
for (const [file, source] of cssSources) {
  checkDesktopCss(file, source, fail);
  const code = stripComments(source);
  if (/@media\s*\(\s*--[\w-]+\s*\)/.test(code)) {
    fail("css-media", `${relative(process.cwd(), file)} → 自定义媒体查询未配置转换，请使用标准媒体查询`);
  }
}
const viewportHook = readFileSync(join(process.cwd(), "H5/shared/hooks/useH5ModalViewport.ts"), "utf8");
const viewportDefaults = new Map([["--h5-modal-height", "100dvh"], ["--h5-modal-top", "0px"]]);
const definedVars = new Set();
for (const file of cssFiles) {
  for (const m of readFileSync(file, "utf8").matchAll(/(--[\w-]+)\s*:/g)) definedVars.add(m[1]);
}
for (const file of cssFiles) {
  const lines = stripComments(readFileSync(file, "utf8")).split("\n");
  lines.forEach((line, i) => {
    const code = line;
    for (const m of code.matchAll(/var\(\s*(--[\w-]+)/g)) {
      // useH5ModalViewport 动态写入视口尺寸，CSS 必须保留无 visualViewport 时的回退值。
      const fallback = viewportDefaults.get(m[1]);
      if (fallback && viewportHook.includes(`setProperty("${m[1]}",`)
        && code.slice(m.index + m[0].length).replace(/\s/g, "").startsWith(`,${fallback})`)) continue;
      if (!definedVars.has(m[1])) {
        fail(
          "css-token",
          `${relative(process.cwd(), file)}:${i + 1} → 引用未定义令牌 var(${m[1]})，该声明会整条静默失效`,
        );
      }
    }
  });
}

// 规则 10：animation / animation-name 不得引用未定义的 @keyframes。
// 背景（实测事故 2026-10-04，同类）：antd-adapter.css 引用 ui-spring-in，
// 但全项目从未定义该 @keyframes → animation-name 匹配不到即整体不生效、零报错，
// 等于「声明了弹簧入场、实际没有任何弹层在动」。
// 值里含 var() 的（animation: ui-x var(--dur)）无法静态判定，此处跳过，
// 交由浏览器端 CSSOM 真值审计兜底。
const definedKf = new Set();
for (const file of cssFiles) {
  for (const m of readFileSync(file, "utf8").matchAll(/@keyframes\s+([\w-]+)/g)) definedKf.add(m[1]);
}
const KF_SKIP = new Set([
  "none", "infinite", "both", "forwards", "backwards", "normal", "reverse",
  "alternate", "alternate-reverse", "paused", "running",
]);
for (const file of cssFiles) {
  const lines = stripComments(readFileSync(file, "utf8")).split("\n");
  lines.forEach((line, i) => {
    const code = line;
    if (!/^\s*(animation|animation-name)\s*:/.test(code)) return;
    if (/var\(/.test(code)) return; // 动态名，静态不可判
    const token = code.split(":").slice(1).join(":").trim().split(/[\s,]+/)[0];
    if (!token) return;
    if (KF_SKIP.has(token)) return;
    if (/^[\w-]+\(/.test(token)) return; // cubic-bezier / steps / linear(...)
    if (/^[-+]?[\d.]+m?s$/.test(token)) return; // 纯时长
    if (!definedKf.has(token)) {
      fail(
        "css-keyframes",
        `${relative(process.cwd(), file)}:${i + 1} → animation 引用未定义 @keyframes ${token}，动效零报错失效`,
      );
    }
  });
}
// 规则 10 自检：若全项目一个 @keyframes 都没有，说明本规则正则已失效
// （历史上踩过「正则永不匹配 → 整条规则静默失效 → 守卫一直报绿」）。
if (definedKf.size === 0) {
  fail("css-keyframes", "全项目未找到任何 @keyframes，规则 10 的解析正则可能已失效");
}

// 规则 11：页面与共享 UI 不得使用 JSX 内联 style。
// 统一样式必须进入令牌 / 共享 CSS，避免同一控件在不同页面出现不可追踪的局部变体。
// 测试 motion stub 是 React style 转发夹具，属于测试基础设施，明确排除。
// 排除条件必须同时覆盖两种写法：src/test/ 目录下的公共夹具，以及任意 *.test.tsx
// 内的用例内联夹具（撑高 2000px 测滚动、透传 style 的 mock 组件）。此前只排了目录，
// 与规则 13/14 的排除口径不一致，导致测试文件被产品规则拦下（2026-11-02 修正）。
//
// 动态值例外按「文件 → {上限, 理由}」登记。
// **上限是硬约束**——豁免不是放开：命中数一旦超过声明上限即报错，防止一个口子
// 演变成整页内联样式。登记的理由只允许是「静态 CSS 类无法表达的字段级动态值」；
// 「写起来快」「懒得提类名」不构成理由。视觉定稿后应回收到 CSS 并删除条目。
const INLINE_STYLE_ALLOWLIST = new Map([
  [
    "src/shared/ui/toolbar/ToolbarSelect.tsx",
    { max: 1, reason: "工具栏单选框宽度按选项与占位文字动态计算。" },
  ],
  [
    "src/shared/ui/toolbar/ToolbarMultiSelect.tsx",
    { max: 1, reason: "工具栏多选框宽度按已选人员动态计算。" },
  ],
  [
    "src/finance/studio/StudioExpensePanel.tsx",
    {
      max: 2,
      reason:
        "工作室收支登记弹窗视觉稿落地（2026-11-02 用户指定）：金额控件宽度与标签列宽需按字段实时取值，"
        + "静态类名无法表达；其余样式一律落 StudioExpensePanel.css，本豁免不含页面复选/筛选区。",
    },
  ],
]);
for (const [rel, entry] of INLINE_STYLE_ALLOWLIST) {
  // 自检：路径写错或文件改名会让豁免静默失效（守卫报绿但实际没放行）。
  if (!existsSync(join(process.cwd(), rel))) {
    fail("no-inline-style", `豁免清单指向的文件不存在：${rel}（${entry.reason}）`);
  }
}
for (const file of ALL_FILES.filter((f) => f.endsWith(".tsx") && !f.includes(join("src", "test")) && !/\.test\.tsx$/.test(f))) {
  const text = stripComments(readFileSync(file, "utf8"));
  const rel = relative(process.cwd(), file).replaceAll("\\", "/");
  const hits = [...text.matchAll(/<[A-Za-z][^>]*\bstyle\s*=/g)].length;
  if (hits === 0) continue;
  const allowance = INLINE_STYLE_ALLOWLIST.get(rel);
  if (allowance && hits <= allowance.max) continue;
  const quota = allowance ? `（豁免上限 ${allowance.max} 处，实有 ${hits} 处）` : "";
  fail("no-inline-style", `${rel} → 样式必须迁移到共享 CSS / 设计令牌${quota}`);
}

// 规则 12：前端样式只能使用当前品牌语义，禁止保留旧视觉别名或开发兜底入口。
// 旧的 violet 命名曾作为兼容别名长期存在，实际颜色已经是品牌蓝；继续保留会让
// 令牌语义与业务设计不一致，也会让下一轮重构误把旧别名当成可用 API。
const styleSource = [...cssSources.values()].map(stripComments).join("\n");
if (/\bviolet\b/i.test(styleSource)) {
  fail("style-alias", "样式仍保留 violet 旧视觉别名，应统一为品牌语义令牌");
}
const mainSource = readFileSync(join(SRC, "main.tsx"), "utf8");
if (mainSource.includes("responsive-overrides.css")) {
  fail("responsive-fallback", "main.tsx 仍加载开发服务器响应式兼容兜底，应归并到正式样式");
}

// 规则 13：录入表单必须接入「设置-表单字段」配置体系。
// 背景（2026-10-27）：12 个业务弹窗（订单 5 / 库存 4 / 工作室 3）漏接表单字段配置，
// 字段全部前端硬编码，用户无法在设置页配置——根因是新增表单时没有强制提醒动作。
// 判定：文件含 antd Form + onFinish（录入表单特征），但未从 configurable-field/context
// 体系消费任何配置能力。两条等价接线路径都认可：
//   a) <FieldConfigScope scope=...> 包裹（含 CfgItem / CustomFieldSection）
//   b) useOrderFormConfig(scope) 直取配置（CreateBusinessModal / SALE 等原范式）
// 白名单 = 刻意不接的系统表单/配置管理界面，逐项带理由；新增录入表单
// 要么接线、要么显式加入白名单并写明理由——不允许静默漏接。
const CONFIG_MODULE_RE = /from\s+"[^"]*configurable-field\/context"/;
const WIRED_RE = /FieldConfigScope|useOrderFormConfig/;
const FORM_SCOPE_WHITELIST = new Map([
  ["src/settings/ai_search_configuration/AiSearchConfigurationPanel.tsx", "找号网站地址是受权限控制的系统配置，不是可扩展业务表单"],
  ["src/settings/ai_training/AiFinderSamplesPanel.tsx", "找号话术样本为系统配置，不属于可扩展业务表单"],
  ["src/settings/ai_configuration/AiConfigurationPanel.tsx", "AI 服务密钥是受权限保护的系统配置，不是可扩展业务表单"],
  ["src/finance/payroll/PayrollActionModal.tsx", "工资结算使用固定核算字段和资金账户；奖金扣款项目由工资项目配置管理，不能通过表单扩展字段改变核算"],
  ["src/customers/leads/LeadRegistrationModal.tsx", "需求登记复用 useLeadRegistration 的字段配置，并通过 FieldConfigContext 提供给表单"],
  ["src/customers/leads/LeadResolutionModals.tsx", "需求关闭和转单配置由 useLeadResolution 获取，并通过 FieldConfigContext 提供给各表单"],
  ["src/settings/config_center/business_rules/profit_rules/CompanyProfitSettingsPanel.tsx", "公司分润比例为系统策略配置，非业务表单字段；保存受 policy.manage 权限控制"],
  ["src/settings/config_center/business_rules/profit_rules/ProfitStartDateSettings.tsx", "分润起算日期为系统策略配置，非业务表单字段；保存受 policy.manage 权限控制"],
  ["src/shared/ui/modals/BusinessRegistrationForm.tsx", "共享表单容器，字段配置由使用它的业务表单提供"],
  ["src/settings/auth/LoginPage.tsx", "登录表单，非业务数据录入"],
  ["src/settings/auth/ChangePasswordPage.tsx", "改密表单，非业务数据录入"],
  ["src/settings/auth/UserCenterPage.tsx", "用户中心，非业务数据录入"],
  ["src/settings/config_center/field_configuration/form_fields/OrderFormFieldsPanel.tsx", "表单字段配置界面本身（即守卫所保护的设置页）"],
  ["src/settings/config_center/field_configuration/form_fields/useOrderFormFieldsPanelController.tsx", "同上：字段配置界面的编辑表单 JSX 拆分到 controller 后仍是同一界面，非业务录入"],
  ["src/field-definitions/panels/OrderTypeRoutesPanel.tsx", "配置管理界面本身"],
  ["src/policy/PolicyResolveModal.tsx", "政策试算弹窗，非业务数据录入"],
  ["src/policy/PolicyVersionEditorModal.tsx", "政策版本编辑，配置管理"],
  ["src/settings/users/teams/TeamsPanel.tsx", "团队管理，系统表单"],
  ["src/settings/users/members/UsersPanel.tsx", "新增用户，系统表单"],
  ["src/settings/users/members/UserEditModal.tsx", "用户账号与授权，系统表单"],
  ["src/settings/users/members/PasswordResetModal.tsx", "账号密码重置，系统表单"],
  ["src/settings/users/roles/RolesPanel.tsx", "角色与权限管理，系统表单"],
  ["src/customers/profiles/CustomerEditModal.tsx", "客户编辑弹窗，由 CustomerPanel.tsx 逐字拆出（原与新建弹窗共驻同一文件、搭 FieldConfigScope 顺风车）；扩展字段已通过 activeDefs（orderFormFieldsApi.list CUSTOMER）接入配置体系，基础字段维持裸 Form.Item 以直接回写已建档联系方式；FieldConfigScope/CfgItem 统一接线改造另案。类比 useOrderFormFieldsPanelController 拆分条目"],
  ["src/customers/shared/PartyMergeDialog.tsx", "客户和合作方合并确认表单，目标档案实时搜索，合并原因只记审计日志，两项均不属于档案字段"],
]);
let wiredCount = 0;
for (const file of ALL_FILES.filter((f) => f.endsWith(".tsx") && !f.includes(join("src", "test")) && !/\.test\.tsx$/.test(f))) {
  const rel = relative(process.cwd(), file).replaceAll("\\", "/");
  const text = readFileSync(file, "utf8");
  // 业务表单统一使用共享 BusinessRegistrationForm；保留对原生 antd Form 的识别以覆盖
  // 登录、查询等非业务表单和 Form.List/Form.Item 的宿主文件。
  if (!(/<(?:Form|BusinessRegistrationForm|BusinessRegistrationModal)[\s>]/.test(text) && /onFinish\s*[=:]/.test(text))) continue;
  if (WIRED_RE.test(text) && CONFIG_MODULE_RE.test(text)) {
    wiredCount++;
    continue;
  }
  if (FORM_SCOPE_WHITELIST.has(rel)) continue;
  fail(
    "form-scope",
    `${rel} → 录入表单未接入「设置-表单字段」配置体系（须 FieldConfigScope / useOrderFormConfig；确属系统表单则加入 ui_guards.mjs 白名单并写明理由）`,
  );
}
// 规则 13 自检：全项目 0 个已接线表单 = 判定正则已失效（守卫假绿）。
if (wiredCount === 0) {
  fail("form-scope", "全项目未找到任何已接线表单，规则 13 的判定正则可能已失效");
}

// 规则 14：业务代码统一使用共享 Select，禁止重新直接引入 Ant Design Select。
// 共享组件本体是唯一允许接触底层 antd Select 的位置；测试夹具可按测试自身需要使用原生组件。
const sharedSelectFile = join(SRC, "shared", "ui", "Select.tsx");
const rawAntdSelectRe = /import\s*\{[^{}]*?\bSelect(?:\s+as\s+\w+)?\s*(?=,|\})[^{}]*\}\s*from\s*["']antd["']/;
for (const file of ALL_FILES.filter((f) => f.endsWith(".tsx") && !f.includes(join("src", "test")) && !/\.test\.tsx$/.test(f))) {
  if (file === sharedSelectFile) continue;
  const text = readFileSync(file, "utf8");
  if (file.startsWith(SRC + "/") && file !== join(SRC, "shared", "ui", "SearchInput.tsx")
    && /<Input\.Search[\s/>]/.test(stripComments(text))) {
    fail("pc-toolbar-search", `${relative(process.cwd(), file)} → 列表搜索须复用 shared/ui/SearchInput，见 UI 设计规范 §0`);
  }
  if (rawAntdSelectRe.test(text)) {
    fail("no-raw-select", `${relative(process.cwd(), file)} → 请从 shared/ui 引用 Select，不要直接引用 antd Select`);
  }
}

// 只检查可明确识别的重复写法。区间选择器和历史停用记录仍由调用方处理。
for (const file of ALL_FILES.filter((path) => /\.tsx?$/.test(path))) {
  const rel = relative(process.cwd(), file);
  const code = readFileSync(file, "utf8");
  if (rel !== "src/shared/lib/referenceOptions.ts" && /\.filter\(\(pool\) => pool\.status === "ACTIVE"\)/.test(code)) {
    fail("shared-pool", `${rel} → 使用 shared/lib/referenceOptions 的 activePoolList`);
  }
  if (rel !== "src/shared/ui/DateField.tsx" && /<DatePicker[\s/>]/.test(code)) {
    fail("shared-date", `${rel} → 单日期输入使用 DateField`);
  }
  if (rel !== "src/shared/ui/modals/BusinessRegistrationModal.tsx" && /<BusinessActionModal\b[^]*?<BusinessRegistrationForm\b[^]*?<\/BusinessActionModal>/.test(code)) {
    fail("shared-registration", `${rel} → 登记表弹窗使用 BusinessRegistrationModal`);
  }
}

if (advisories.length) {
  console.warn(`UI 守卫提示（${advisories.length} 项，不阻断构建）：`);
  console.warn(advisories.join("\n"));
}
if (failures.length) {
  console.error(`UI 构建守卫未通过（${failures.length} 项）：`);
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(
  `UI 守卫通过：${pages().length} 个页面文件，构建阻断规则与规范提示规则均完成检查。`,
);
