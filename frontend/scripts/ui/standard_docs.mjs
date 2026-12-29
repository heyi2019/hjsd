import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { auditViewports, base, standard, textSizes } from "./standards.mjs";

// 与 §8 的清单编号一一对应。每项列出已有自动化能证明的部分和仍需验收的部分。
const matrix = {
  "01": ["静态检查旧色别名，表单双主题截图", "主次色和图标的视觉一致性"],
  "02": ["静态字号令牌、浏览器标题文字", "页面主次层级和留白"],
  "03": ["计数类型、状态枚举", "长金额、表格对齐与截断"],
  "04": ["状态标签映射", "图标、错误提示和业务语义"],
  "05": ["组件来源、原生与隐式提交、登记表接线及尺寸", "交互和多状态差异"],
  "06": ["双平台浅深截图、科技黑导航、系统切换、文字填充色与占位符对比度", "渐变、图像及混合背景落字位置"],
  "07": ["键盘入口、焦点变化、滚动后触控间距、可访问名称、双倍缩放等效视口", "读屏、浏览器原生缩放、减少动效"],
  "08": ["双端登记表标签、输入、提交及校验错误", "长标签、软键盘、窄容器"],
  "09": ["根字号、表单配置接线和字段行距", "字段层级、临界值降列"],
  "10": ["主导航 " + auditViewports.length + " 档宽度及触屏横屏三主题", "分屏与真机横屏"],
  "11": ["桌面默认页和客户详情抽屉", "角色、列表配置、其他详情"],
  "12": ["导航结构、安全区声明和入口数量", "权限差异与真机安全区"],
  "13": ["筛选展开、详情返回", "滚动恢复、下拉刷新及软键盘"],
  "14": ["工具栏尺寸、圆角、间距、长查询与清空、时序和导出归属", "仅导出、无导出等权限组合"],
  "15": ["独立图标统计卡外框与内边距、统计行间距和侧栏折叠", "不同侧栏宽度和布局偏好"],
  "16": ["后台偏好、翻页、临时切换、刷新恢复与清除后请求", "其他列表及真实配置写入"],
  "17": ["弹窗、抽屉、表单报错及双主题截图", "短屏和异步状态切换"],
  "18": ["正数、负数、零值、缺失值、悬停和键盘读数", "其他图例及密集数据"],
  "19": ["键盘打开、首焦点、首个 Tab、校验、关闭回焦及浮层命中", "编辑原行、完整 Tab 顺序"],
  "20": ["分列断点、配置上限、底部操作、拖动缩放、最大化与还原", "跨端切换和特殊字段"],
  "21": ["长金额、对齐、下钻返回、空态与周期恢复", "真实数据与跨年组合"],
  "22": ["实际间距、横滚、图标遮字、祖先裁切、标题补全及相交窗口", "未打开的页面、列表空态与换行组合"],
};

function section(doc, name, content) {
  const start = "<!-- ui:" + name + " -->", end = "<!-- /ui:" + name + " -->";
  const left = doc.split(start), right = doc.split(end);
  if (left.length !== 2 || right.length !== 2 || !left[1].includes(end)) throw Error("规范生成区标记异常 " + name);
  return left[0] + start + "\n" + content + "\n" + end + right[1];
}

export function renderStandard(doc) {
  const items = [...doc.matchAll(/^\| UI-(\d+) \| ([^|]+) \|/gm)];
  if (items.length !== Object.keys(matrix).length || new Set(items.map(m => m[1])).size !== items.length
    || items.some(m => !Object.hasOwn(matrix, m[1]))) throw Error("验收清单与覆盖矩阵的编号不一致");
  const { controls, gaps, radius, viewport, toolbar } = standard;
  const dimension = key => base["--ui-control-height" + (key ? "-" + key : "")];
  doc = doc.replace(/常规控件高[^。|\n]+(?=。PC 直接展开)/g,
    "常规控件高 " + dimension() + "、圆角 " + base["--radius-toolbar"] + "、间距 " + gaps.filter[0] + "px");
  const { singleMax, tripleMin, fourMin } = standard.columns;
  doc = doc.replace(/≥\d+px 最多 4 列，[^。]+。/g,
    "≥" + fourMin + "px 最多 4 列，≥" + tripleMin + "px 且不足 " + fourMin + "px 最多 3 列，超过 " +
    singleMax + "px 且不足 " + tripleMin + "px 最多 2 列，≤" + singleMax + "px 单列。");
  doc = doc.replace(/单行搜索框按可用空间在[^。|\n]+工具栏与内容相隔 [\d.]+px/g,
    "单行搜索框按可用空间在 " + toolbar.search + "–" + toolbar["search-max"] + "px 内调整，日期范围 " + toolbar.period +
    "px、日期快捷组 " + toolbar.presets + "px、标准导出按钮 " + toolbar.export + "px，工具栏与内容相隔 " + gaps.section[0] + "px")
    .replace(/PC 工具栏普通单选框 [^；|\n]+；人员多选框（[^）]+）宽度随已选姓名增长、下限 \d+px/g,
      "PC 工具栏普通单选框 " + toolbar.select + "px，长内容 " + toolbar.long + "px；人员多选框（`ToolbarMultiSelect`）宽度随已选姓名增长、下限 " + toolbar.person + "px")
    .replace(/页码、前后翻页及每页条数选择使用 [\d.]+px/g, "页码、前后翻页及每页条数选择使用 " + dimension("compact"))
    .replace(/≤\d+px 的电脑窄窗与手机沿用 H5。横屏高度 ≤\d+px/g,
      "≤" + viewport.narrow + "px 的电脑窄窗与手机沿用 H5。横屏高度 ≤" + viewport.landscapeHeight + "px");
  for (const phrase of ["常规控件高 ", "单行搜索框按可用空间在 ", "PC 工具栏普通单选框 ", "每页条数选择使用 ", "的电脑窄窗与手机沿用 H5。横屏高度 ≤", "px 最多 4 列，≥"]) {
    if (doc.split(phrase).length !== 2) throw Error("请检查规范正文中的标准值 " + phrase);
  }
  const cell = n => n == null ? "—" : n + "px";
  const lines = controls.map(({label, font, height}) =>
    ["", label, cell(font?.[0]), cell(font?.[1]), cell(height), ""].join(" | ").trim());
  const { form, illustratedStat } = standard;
  lines.push(
    "| 常规登记表标签 | " + form.label.map(cell).join(" | ") + " | — |",
    "| 常规单行输入与单选 | " + [form.input, form.input, form.height].map(cell).join(" | ") + " |",
    "| 登记表提交 | " + [...form.submit, form.height].map(cell).join(" | ") + " |",
  );
  const tokens = Object.entries(textSizes).map(([name,size]) => name + " " + cell(size)).join("、");
  doc = section(doc, "type", "基础字号按根字号 " + base["font-size"] + " 换算。设计值为 " + tokens + "。");
  const names = { section: "页面区块、统计卡到列表、弹窗分区", stat: "独立统计卡", filter: "筛选控件", field: "表单项", icon: "标题图标与文字" };
  const table = Object.entries(names).map(([key,name]) =>
    ["", name, ...gaps[key].map(cell), "`--layout-" + key + "-gap`", ""].join(" | ").trim());
  table.splice(4, 0, "| 标签与控件 | " + base["--space-2"] + " | " + base["--space-2"] + " | `--space-2` |");
  doc = section(doc, "spacing", ["| 相邻元素 | PC | H5 | 共享变量 |", "|---|---:|---:|---|", ...table].join("\n"));
  doc = section(doc, "controls", [
    "窄窗上限 " + cell(viewport.narrow) + "，触屏横屏高度上限 " + cell(viewport.landscapeHeight) +
    "。标准控件圆角令牌 " + cell(radius) + "。下表中的横线表示该维度不在本项检查范围内。", "",
    "搜索框内层 " + dimension("inset") + "，外框含边线 " + dimension() + "。桌面工具栏圆角 " + base["--radius-toolbar"] +
      "。紧凑档按用途依次为 " + ["md","compact","dense","sm"].map(dimension).join("、") + "，大触控操作 " + dimension("touch") +
      "。局部尺寸通过 --ui-control-size 引用高度档位，禁止覆盖基础值。", "",
    "常规登记表的单行控件和提交按钮圆角为 PC " + cell(form.radius[0]) + "、H5 " + cell(form.radius[1]) +
      "。多选允许随内容增高。iOS 触屏输入按 " + cell(standard.touchInput) + " 验收，占位符沿用常规字号。", "",
    "H5 独立图标统计卡最小高度 " + cell(illustratedStat.minHeight) + "、四边内边距 " + cell(illustratedStat.padding) +
      "、圆角 " + cell(illustratedStat.radius) + "。连续指标须同时满足共用底板声明和实际外观，沿用分隔线布局。", "",
    "主导航默认页覆盖 " + auditViewports.map(v => v.w).join("、") + "px。", "",
    "| 检查对象 | PC 字号 | H5 字号 | 高度 |", "|---|---:|---:|---:|", ...lines,
  ].join("\n"));
  return section(doc, "matrix", ["| 清单项 | 自动检查范围 | 另行验收 |", "|---|---|---|",
    ...items.map(([,id,label]) => "| " + id + " " + label + " | " + matrix[id].join(" | ") + " |")].join("\n"));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const path = new URL("../../../docs/UI设计规范.md", import.meta.url);
  const before = readFileSync(path, "utf8");
  const after = renderStandard(before);
  if (process.argv.includes("--write")) writeFileSync(path, after);
  else if (after !== before) throw Error("设计规范与标准表不一致，请运行 npm run docs:ui 后核对差异");
  console.log("UI 规范校验通过，验收项 " + Object.keys(matrix).length + " 条。");
}
