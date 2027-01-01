import toolbar from "../../src/shared/ui/toolbar/toolbarSizes.json" with { type: "json" };

// UI 设计规范 §3、§4、§8 的独立设计值。不要从待检 CSS 读取期望值。
export const spacing = {
  section: ["4", "2"], stat: ["px14", "2"], filter: ["2-half", "2"], field: ["3", "2"], icon: ["1-half", "1"],
};
export const base = {
  "font-size": "106.25%",
  "--ui-control-height": "36px", "--ui-control-height-md": "32px", "--ui-control-height-compact": "30px",
  "--ui-control-height-inset": "34px", "--ui-control-height-dense": "28px", "--ui-control-height-touch": "48px",
  "--radius-toolbar": "9px", "--fs-input-touch": "16px", "--ui-control-height-lg": "36px",
  "--ui-control-height-sm": "24px", "--ui-control-height-chip": "24px", "--radius-control": "11px",
  "--space-1": "4px", "--space-1-half": "6px", "--space-2": "8px", "--space-2-half": "10px",
  "--space-3": "12px", "--space-px14": "14px", "--space-4": "16px",
};
export const textSizes = {
  "--fs-title-3": 20, "--fs-18": 18, "--fs-callout": 16, "--fs-subheadline": 15,
  "--fs-14": 14, "--fs-footnote": 13, "--fs-caption-1": 12, "--fs-caption-2": 12,
};

export const viewport = { narrow: 640, landscapeHeight: 500 };
export const auditStates = {
  1440:["list","create","validation","drawer","template"],
  390:["list","expanded","create","validation","detail"],
};
export const auditViewports = [
  { w: 1440, h: 900, name: "desktop" },
  { w: 961, h: 900, name: "desktop-medium" },
  { w: 960, h: 900, name: "desktop-compact" },
  { w: 768, h: 1024, name: "tablet" },
  { w: 720, h: 900, name: "tablet-small" },
  { w: viewport.narrow + 1, h: 844, name: "desktop-min" },
  { w: viewport.narrow, h: 844, name: "mobile-max" },
  { w: 480, h: 844, name: "mobile-wide" },
  { w: 390, h: 844, name: "mobile-standard" },
  { w: 375, h: 812, name: "mobile" },
  { w: 360, h: 800, name: "mobile-narrow" },
];

const px = name => parseFloat(base[name]);
const text = name => textSizes["--fs-" + name];
const height = px("--ui-control-height");
const pair = (pc, h5) => [pc, h5 ?? pc];
export const standard = {
  interactive: [
    "button","a[href]","input","textarea","select","summary",'[contenteditable="true"]','[contenteditable=""]','[contenteditable="plaintext-only"]',
    ...["button","link","combobox","searchbox","switch","checkbox","radio","tab","menuitem","menuitemcheckbox",
      "menuitemradio","option","slider","spinbutton","treeitem","textbox"].map(role => "[role="+role+"]"),
  ].join(","),
  toolbar, viewport, columns: { singleMax: 520, tripleMin: 760, fourMin: 1040 }, tolerance: { geometry: 1, type: 0.1 },
  gaps: Object.fromEntries(Object.entries(spacing).map(([key, values]) =>
    [key, values.map(id => px("--space-" + id))])),
  compactHeading: px("--space-2"),
  radius: px("--radius-control"),
  toolbarRadius: px("--radius-toolbar"),
  tableHeader: text("footnote"),
  touchInput: px("--fs-input-touch"),
  form: { height, radius: [px("--radius-control"), px("--space-2")], label: [text("14"), text("footnote")],
    tiers: [text("subheadline"), text("footnote"), text("caption-1")], labelGap: px("--space-2"),
    input: text("14"), submit: pair(text("14"), text("subheadline")), gap: spacing.field.map(id => px("--space-" + id)) },
  desktopStat: { minHeight: 110, padding: [15,20,15,20], radius: 16, double: 404, triple: 538, four: 822 },
  illustratedStat: { minValue: text("subheadline"), maxValue: text("title-3"), minHeight: 78, padding: px("--space-2"), radius: 12 },
  paginationHeight: px("--ui-control-height-compact"),
  // 字体及尺寸均按 [PC, H5] 记录，null 表示该端没有这个控件。
  controls: [
    { key: "card", label: "卡片标题", selector: ".ant-card-head-title, .ui-card-heading", font: pair(text("callout"), text("subheadline")) },
    { key: "dialog", label: "弹窗和抽屉标题", selector: ".ant-modal-title, .ant-drawer-title", font: pair(text("18"), text("subheadline")) },
    { key: "search", label: "搜索框", selector: ".ui-filter-search, .ui-search-field", height },
    { key: "searchText", label: "搜索输入文字", selector: ":is(.ui-filter-search,.ui-search-field) input, input.ui-search-field", font: pair(text("14"), px("--fs-input-touch")) },
    { key: "select", label: "工具栏单选", selector: ".ui-toolbar-select", font: pair(text("14")), height },
    { key: "toggle", label: "筛选开关", selector: ".ui-h5-list-query .ui-filter-toggle", font: [null,text("footnote")], height },
    { key: "primary", label: "手机工具栏主操作", selector: ".h5-toolbar-action", font: [null,text("14")], height },
    { key: "export", label: "桌面导出", selector: ".ui-export-button", font: [text("14"),null], height },
  ],
  layouts: [
    [".ui-stack", "section"], [".ui-stat-row", "stat"], [".ui-filter-bar", "filter"], [".form-cols-2", "field"],
  ],
};
