/**
 * antd 主题工厂：把品牌令牌 + 暗色算法打包成 antd ThemeConfig。
 *
 * 关键：暗色下不能把 colorBgContainer / colorBgElevated 硬编码成 #ffffff，
 * 否则会盖掉 darkAlgorithm 推导出的深色表面，导致 antd 组件白底闯入暗色页面。
 * 此处随 mode 切换这两项为暗色令牌值（与 tokens.css --color-antd-bg-container 对齐）。
 */
import { theme as antdTheme, type ThemeConfig } from "antd";
import type { CSSObject, Transformer } from "@ant-design/cssinjs";
import type { ResolvedThemeMode } from "./theme";

const COMPONENTS = { Button: { controlHeightSM: 24 } } as const;

const BRAND = {
  colorPrimary: "#0a63d8",
  colorInfo: "#0a84ff",
  borderRadius: 10,
  controlHeight: 36,
  fontSize: 14,
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", Arial, sans-serif',
} as const;

export function buildTheme(mode: ResolvedThemeMode | "black"): ThemeConfig {
  if (mode === "dark" || mode === "black") {
    return {
      algorithm: antdTheme.darkAlgorithm,
      components: COMPONENTS,
      token: {
        ...BRAND,
        colorPrimary: "#6aaeff",
        colorBorder: "rgba(255,255,255,0.12)",
        colorBgContainer: "#14263e",
        colorBgElevated: "#14263e",
        // 文本层级令牌：覆盖 antd v5 默认过淡值（占位符 rgba(0,0,0,.25)≈1.84、三级≈3.x），
        // 拉到深色底可达 AA（≥4.5）。占位符/三级/四级统一用提亮蓝白，描述/次级更高。
        colorTextPlaceholder: "rgba(219,234,250,0.65)",
        colorTextTertiary: "rgba(219,234,250,0.65)",
        colorTextQuaternary: "rgba(219,234,250,0.65)",
        colorTextDescription: "rgba(219,234,250,0.85)",
        colorTextSecondary: "rgba(219,234,250,0.85)",
        colorLink: "#6aaeff",
        ...(mode === "black" && {
          colorPrimary: "#559dff",
          colorInfo: "#559dff",
          colorLink: "#559dff",
          colorBorder: "rgba(109,169,235,0.24)",
          colorBgBase: "#000000",
          colorBgLayout: "#000000",
          colorBgContainer: "#0a1019",
          colorBgElevated: "#17202b",
          colorTextBase: "#eef6ff",
          colorTextPlaceholder: "rgba(212,229,247,0.64)",
          colorTextTertiary: "rgba(212,229,247,0.64)",
          colorTextQuaternary: "rgba(212,229,247,0.64)",
          colorTextDescription: "#b9cadd",
          colorTextSecondary: "#b9cadd",
        }),
      },
    };
  }
  return {
    algorithm: antdTheme.defaultAlgorithm,
    components: COMPONENTS,
    token: {
      ...BRAND,
      colorBorder: "rgba(60,60,67,0.18)",
      colorBgContainer: "#ffffff",
      colorBgElevated: "#ffffff",
      // 文本层级令牌：覆盖 antd v5 默认过淡值，拉到白底可达 AA（≥4.5）。
      // 占位符 #6e6e73≈4.65、三级/四级同值；描述/次级 #48484a≈7.0。
      colorTextPlaceholder: "#6e6e73",
      colorTextTertiary: "#6e6e73",
      colorTextQuaternary: "#6e6e73",
      colorTextDescription: "#48484a",
      colorTextSecondary: "#48484a",
      colorLink: "#0a63d8",
    },
  };
}

// styles.css 已从 antd/dist/reset.css 为所有元素及伪元素设置 border-box。
// 仅移除 genCommonStyle 中完全相同的后代规则，避免表格滚动阴影切换时逐格重新匹配 class。
export function omitDuplicateBoxReset(style: CSSObject): CSSObject {
  if (style.boxSizing !== "border-box") return style;
  for (const selector of Object.keys(style)) {
    if (!/^\[class\^="(ant-[a-z-]+)"\], \[class\*=" \1"\]$/.test(selector)) continue;
    const rule = style[selector] as CSSObject | undefined;
    const pseudo = rule?.["&::before, &::after"] as CSSObject | undefined;
    if (rule?.boxSizing !== "border-box" || Object.keys(rule).length !== 2 ||
        pseudo?.boxSizing !== "border-box" || Object.keys(pseudo).length !== 1) continue;
    const result = { ...style };
    delete result[selector];
    return result;
  }
  return style;
}

export const antdStyleTransformers: Transformer[] = [{ visit: omitDuplicateBoxReset }];
