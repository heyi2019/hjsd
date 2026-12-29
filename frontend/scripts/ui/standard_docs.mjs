import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { base, standard, textSizes } from "./standards.mjs";

// 与 §8 的清单编号一一对应。每项列出已有自动化能证明的部分和仍需验收的部分。
const matrix = {
  "01": ["静态检查旧色别名，表单双主题截图", "主次色和图标的视觉一致性"],
  "02": ["静态字号令牌、浏览器标题文字", "页面主次层级和留白"],
  "03": ["计数类型、状态枚举", "长金额、表格对齐与截断"],
  "04": ["状态标签映射", "图标、错误提示和业务语义"],
  "05": ["组件来源、表单接线、共享控件实测", "交互和多状态差异"],
  "06": ["PC/H5 表单浅深主题截图，巡检对比度", "其他浮层、图表和渐变实际落字位置"],
  "07": ["焦点变化、触控间距和可访问名称巡检", "读屏、200% 缩放、减少动效"],
  "08": ["双端表单错误态与操作可达性", "长标签、软键盘、窄容器"],
  "09": ["字号基准和表单配置接线", "字段层级、临界值降列"],
  "10": ["主导航五档宽度、横屏布局判定反例", "其他分屏比例及真机横屏"],
  "11": ["桌面默认页和客户详情抽屉", "角色、列表配置、其他详情"],
  "12": ["导航结构、安全区声明和入口数量", "权限差异与真机安全区"],
  "13": ["筛选展开、详情返回", "滚动恢复、下拉刷新及软键盘"],
  "14": ["工具栏尺寸、间距、时序和导出归属", "仅导出、无导出等权限组合"],
  "15": ["统计行间距和容器越界", "分列临界值与侧栏折叠"],
  "16": ["无通用 UI 自动断言", "模块验证分页偏好、接口与刷新"],
  "17": ["弹窗、抽屉、表单报错及双主题截图", "短屏和异步状态切换"],
  "18": ["无通用 UI 自动断言", "图表零值、负数、键盘及悬停"],
  "19": ["打开、校验、关闭和操作命中", "编辑原行、首焦点和 Tab 顺序"],
  "20": ["弹窗边界和字段容器间距", "拖动尺寸、配置上限及各降列临界值"],
  "21": ["无通用 UI 自动断言", "周期、长金额、缺失值与下钻"],
  "22": ["布局变量、实际间距、横滚、重叠和操作裁切", "未打开的页面、列表空态与换行组合"],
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
  const { controls, gaps, radius, viewport } = standard;
  const cell = n => n == null ? "—" : n + "px";
  const lines = controls.map(({label, font, height}) =>
    ["", label, cell(font?.[0]), cell(font?.[1]), cell(height), ""].join(" | ").trim());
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
