import { uiRules, engineeringRules } from "./guard_rules.mjs";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { auditViewports, base, standard, textSizes } from "./standards.mjs";

// 与 §8 的清单编号一一对应。每项列出已有自动化能证明的部分和仍需验收的部分。
const matrix = {
  "01": ["静态检查旧色别名，表单双主题截图", "主次色和图标的视觉一致性"],
  "02": ["字号令牌、缩放正文下限和页面标题层级", "页面主次层级和留白"],
  "03": ["计数类型、状态枚举", "长金额、表格对齐与截断"],
  "04": ["状态标签映射", "图标、错误提示和业务语义"],
  "05": ["组件来源、双端确认明细与命令来源、解构剩余属性和提交分支、登记表接线及尺寸", "交互和多状态差异"],
  "06": ["双平台浅深截图、科技黑导航、系统切换、五时段中心及详情顶栏、SVG、输入、生成文字与占位符、透明点击层及复杂背景滚动取样及前后背景比对", "屏外、遮挡或混合效果未能取证的文字"],
  "07": ["各默认视口正反向焦点、跨文件键值类型、点击与键盘调用顺序、参数及次数、组内双向移动与浮层首尾真实控件循环、共享交互角色、分段选择焦点及轮廓、阴影和底色对比度、触控间距、可访问名称、减少动效与透明度", "读屏及浏览器原生缩放"],
  "08": ["输入外框、标签和配对按匿名编号逐实例复核、标签裁切、同列重叠与字段实距、多行输入首行及外框、提交、校验错误、软键盘可视区域模拟及密集长文本", "真实输入法和超长标签"],
  "09": ["根字号和简写、字段层级、跨组件逐字段核对最近配置作用域与控件来源及多列实际行距", "长文案与特殊配置"],
  "10": ["主导航 " + auditViewports.length + " 档宽度及触屏横屏三主题、跨端往返恢复顺序、双端导航和页签发现、四档等效缩放", "分屏与真机横屏"],
  "11": ["桌面默认页、详情抽屉和组件实例清点", "角色、列表配置、其他详情"],
  "12": ["导航结构、安全区声明、四种权限组合下的入口顺序、点击路由、唯一选中项及自动发现的筛选展开态", "其他权限组合与真机安全区"],
  "13": ["筛选展开、详情返回、普通导航页签与搜索和滚动恢复", "下拉刷新及软键盘"],
  "14": ["工具栏尺寸、圆角、间距、长查询与清空、时序和导出归属", "仅导出、无导出等权限组合"],
  "15": ["插画卡分列临界值、尺寸、间距和侧栏折叠", "不同侧栏宽度和布局偏好"],
  "16": ["后台偏好、翻页、跨中心返回、临时切换、刷新恢复与清除后请求", "其他列表及真实配置写入"],
  "17": ["弹窗、抽屉、表单报错、等待防重、双端 500、503、断网补读上限、手动恢复、慢查询乱序及双主题截图", "短屏和异步状态切换"],
  "18": ["正数、负数、零值、缺失值、悬停和键盘读数", "其他图例及密集数据"],
  "19": ["键盘打开、首焦点、客户新建、详情及原行编辑双向焦点循环、校验、关闭回焦及浮层命中", "其他业务编辑链路"],
  "20": ["分列断点、配置上限、底部操作、拖动缩放、最大化与还原", "跨端切换和特殊字段"],
  "21": ["长金额、对齐、下钻返回、空态与周期恢复", "真实数据与跨年组合"],
  "22": ["实际间距、横滚、含文字图标遮挡、嵌套标题裁切、非模态背景及长文本、空列表、大额负数连续缩放", "未打开的页面、列表空态与换行组合"],
};

// 只在文档检查时读取归档。运行时守卫始终使用当前规则表。
export function validateBaseline(doc, archive, ui = uiRules, engineering = engineeringRules) {
  const current = doc.match(/^# ERP UI 设计规范 (V\d+\.\d+)$/m)?.[1];
  const [records, retired, extra] = archive.split("## 规则退役记录");
  const days = records.split(/^### /m);
  const intro = days.shift();
  if (!retired || extra !== undefined || /^\| V/m.test(records) || !intro.includes("## 设计基线")) {
    throw Error("版本归档格式不完整");
  }
  const versions = [], dates = [];
  for (const day of days) {
    const heading = day.match(/^V(\d+\.\d+) · (\d{4}-\d{2}-\d{2})$/m);
    if (!heading || heading.index !== 0 || !/^- \S/m.test(day)) throw Error("版本归档须包含版本号、日期和变更说明");
    const date = heading[2];
    const time = Date.parse(date);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) throw Error("归档日期无效 " + date);
    versions.push("V" + heading[1]);
    dates.push(date);
  }
  if (!current || versions[0] !== current || !doc.includes("](UI设计规范变更记录.md)")) {
    throw Error("规范版本须与变更记录首条一致并链接归档");
  }
  if (/^#+ 版本记录|^\| V\d+\./m.test(doc) || doc.match(/V\d+\.\d+/g)?.length !== 1) {
    throw Error("历史版本只在变更记录中维护");
  }
  if (new Set(versions).size !== versions.length) throw Error("归档版本重复");
  if (new Set(dates).size !== dates.length) throw Error("同一日期只保留一个版本，请合并当天变更");
  for (let i = 1; i < versions.length; i++) {
    if (dates[i - 1] <= dates[i] || versions[i - 1].localeCompare(versions[i], "en", {numeric: true}) <= 0) throw Error("版本须按新到旧排列");
  }
  const entries = retired.split("\n").filter(line => line.startsWith("| V"));
  if (!entries.length || entries.some(line => {
    const fields = line.slice(1, -1).split("|").map(value => value.trim());
    return fields.length !== 4 || !versions.includes(fields[0]) || fields.some(value => !value);
  })) throw Error("退役记录须关联已登记版本，并说明原要求、替代做法与验证依据");
  const sections = [...doc.matchAll(/^#{2,3} (\d+(?:\.\d+)?)\.? /gm)].map(m => m[1]);
  if (new Set(sections).size !== sections.length) throw Error("规范章节号重复");
  for (const id of Object.keys(ui)) {
    if (Object.hasOwn(engineering, id)) throw Error("UI 与工程规则编号重复 " + id);
  }
  for (const [id, rule] of Object.entries({...ui, ...engineering})) {
    if (!sections.includes(rule.section)) throw Error(id + " 引用了不存在的章节 §" + rule.section);
    if (rule.level !== "error") throw Error(id + " 必须阻断");
  }
}

export function checkScreenshotIndex(index, files) {
  const remaining = new Set(files);
  const seen = new Set();
  let platform;
  for (const line of index.split("\n")) {
    if (line.startsWith("## ")) platform = line.match(/^## (H5|PC) 当前界面$/)?.[1];
    for (const [, file] of line.matchAll(/\]\(<?([^<>]+?\.png)>?\)/gi)) {
      if (!platform || !file.startsWith(platform + "/")) throw Error("截图端别归属错误 " + file);
      if (seen.has(file)) throw Error("截图重复登记 " + file);
      if (!remaining.delete(file)) throw Error("截图引用失效 " + file);
      seen.add(file);
    }
  }
  if (remaining.size) throw Error("截图未登记 " + [...remaining].join("、"));
}

export function checkModuleLinks(doc, path) {
  const root = new URL("UI设计/", path);
  const files = readdirSync(root, { recursive: true })
    .filter(name => /[.]png$/i.test(name)).map(name => name.replaceAll("\\", "/"));
  const index = readFileSync(new URL("README.md", root), "utf8");
  checkScreenshotIndex(index, files);
  const mobile = files.filter(name => name.startsWith("H5/")).length;
  if (!mobile || mobile === files.length ||
      !index.includes(`共 ${files.length} 张，H5 ${mobile} 张，PC ${files.length - mobile} 张。`)) {
    throw Error("截图索引的双端数量与文件不符");
  }
  const modules = readdirSync(root).filter(name => name.endsWith(".md"));
  const directory = doc.split("### 10.2 ")[1]?.split("### ")[0] ?? "";
  for (const name of modules) {
    if (!directory.includes("](UI设计/" + name + ")")) throw Error("模块验收目录缺少 " + name);
  }
  for (const source of [path, ...modules.map(name => new URL(name, root))]) {
    const text = source === path ? doc : readFileSync(source, "utf8");
    for (const [, link, anchor] of text.matchAll(/\]\(<?([^()>\n#]+)(?:#([^)>]+))?>?\)/g)) {
      if (/^[a-z]+:/i.test(link)) continue;
      const target = new URL(link, source);
      if (!existsSync(target)) {
        throw Error(fileURLToPath(source) + " 引用失效 " + link);
      }
      if (anchor && link.endsWith(".md")) {
        const content = target.href === path.href ? doc : readFileSync(target, "utf8");
        const headings = [...content.matchAll(/^#+ (.+)$/gm)].map(m =>
          m[1].replaceAll(".", "").replaceAll(" ", "-").toLowerCase());
        if (!headings.includes(anchor)) throw Error("章节链接失效 " + link + "#" + anchor);
      }
    }
  }
}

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
  const metrics = standard.desktopStat;
  doc = doc.replace(/四张在 ≥\d+px 时排四列，\d+–不足 \d+px 时排两行两列/g,
    "四张在 ≥" + metrics.four + "px 时排四列，" + metrics.double + "–不足 " + metrics.four + "px 时排两行两列")
    .replace(/三张在 ≥\d+px 时排三列/g, "三张在 ≥" + metrics.triple + "px 时排三列");
  const dimension = key => base["--ui-control-height" + (key ? "-" + key : "")];
  doc = doc.replace(/常规控件高[^。|\n]+(?=。PC 直接展开)/g,
    "常规控件高 " + dimension() + "、圆角 " + base["--radius-toolbar"] + "、间距 " + gaps.filter[0] + "px");
  const { singleMax, tripleMin, fourMin } = standard.columns;
  doc = doc.replace(/≥\d+px 最多 4 列，[^。]+。/g,
    "≥" + fourMin + "px 最多 4 列，≥" + tripleMin + "px 且不足 " + fourMin + "px 最多 3 列，超过 " +
    singleMax + "px 且不足 " + tripleMin + "px 最多 2 列，≤" + singleMax + "px 单列。");
  doc = doc.replace(/单行搜索框[^。|\n]+工具栏与内容相隔 [\d.]+px/g,
    "单行搜索框 PC 统一 " + toolbar.search + "px，H5 同一视口统一为半屏减 32px，最大 " + toolbar.search + "px，空间不足时先换行后限制在容器内，日期范围 " + toolbar.period +
    "px、日期快捷组 " + toolbar.presets + "px、标准导出按钮 " + toolbar.export + "px，工具栏与内容相隔 " + gaps.section[0] + "px")
    .replace(/PC 工具栏普通单选框 [^；|\n]+；人员多选框（[^）]+）宽度随已选姓名增长、下限 \d+px/g,
      "PC 工具栏普通单选框 " + toolbar.select + "px，长内容 " + toolbar.long + "px；人员多选框（`ToolbarMultiSelect`）宽度随已选姓名增长、下限 " + toolbar.person + "px")
    .replace(/页码、前后翻页及每页条数选择使用 [\d.]+px/g, "页码、前后翻页及每页条数选择使用 " + dimension("compact"))
    .replace(/≤\d+px 的电脑窄窗与手机沿用 H5。横屏高度 ≤\d+px/g,
      "≤" + viewport.narrow + "px 的电脑窄窗与手机沿用 H5。横屏高度 ≤" + viewport.landscapeHeight + "px");
  for (const phrase of ["常规控件高 ", "单行搜索框 PC 统一 ", "PC 工具栏普通单选框 ", "每页条数选择使用 ", "的电脑窄窗与手机沿用 H5。横屏高度 ≤", "px 最多 4 列，≥"]) {
    if (doc.split(phrase).length !== 2) throw Error("请检查规范正文中的标准值 " + phrase);
  }
  const cell = n => n == null ? "—" : n + "px";
  const lines = controls.map(({label, font, height}) =>
    ["", label, cell(font?.[0]), cell(font?.[1]), cell(height), ""].join(" | ").trim());
  const { form, illustratedStat } = standard;
  lines.push(
    "| 常规登记表标签、输入与占位符 | " + cell(form.input) + " | " + form.tiers.map(cell).join(" / ") + " | — |",
    "| 新建卡片标签 | " + form.label.map(cell).join(" | ") + " | — |",
    "| 新建卡片单行输入与单选 | " + [form.input, form.input, form.height].map(cell).join(" | ") + " |",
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
      "。单行高度 " + cell(form.height) + "，可见标签到控件外框 " + cell(form.labelGap) +
      "。多选允许随内容增高。iOS 触屏输入按 " + cell(standard.touchInput) + " 验收，占位符沿用常规字号。", "",
    "H5 独立图标统计卡最小高度 " + cell(illustratedStat.minHeight) + "、四边内边距 " + cell(illustratedStat.padding) +
      "、圆角 " + cell(illustratedStat.radius) + "，数值 " + illustratedStat.minValue + "–" + cell(illustratedStat.maxValue) +
      "。连续指标须同时满足共用底板声明和实际外观，沿用分隔线布局。", "",
    "主导航默认页覆盖 " + auditViewports.map(v => v.w).join("、") + "px。", "",
    "| 检查对象 | PC 字号 | H5 字号 | 高度 |", "|---|---:|---:|---:|", ...lines,
  ].join("\n"));
  return section(doc, "matrix", ["| 清单项 | 自动检查范围 | 另行验收 |", "|---|---|---|",
    ...items.map(([,id,label]) => "| " + id + " " + label + " | " + matrix[id].join(" | ") + " |")].join("\n"));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const path = new URL("../../../docs/UI设计规范.md", import.meta.url);
  const before = readFileSync(path, "utf8");
  validateBaseline(before, readFileSync(new URL("UI设计规范变更记录.md", path), "utf8"));
  checkModuleLinks(before, path);
  const after = renderStandard(before);
  if (process.argv.includes("--write")) writeFileSync(path, after);
  else if (after !== before) throw Error("设计规范与标准表不一致，请运行 npm run docs:ui 后核对差异");
  console.log("UI 规范校验通过，验收项 " + Object.keys(matrix).length + " 条。");
}
