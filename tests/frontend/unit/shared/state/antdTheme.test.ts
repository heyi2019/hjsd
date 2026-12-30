import { describe, expect, it } from "vitest";
import { theme as antdTheme } from "antd";
import { buildTheme, omitDuplicateBoxReset } from "@/shared/state/antdTheme";

it("公共盒模型仅去掉重复后代规则，保留字号、根节点和额外伪元素样式", () => {
  const selector = '[class^="ant-table"], [class*=" ant-table"]';
  const box = { boxSizing: "border-box" } as const;
  const reset = { ...box, "&::before, &::after": box };
  const root = { ...reset, fontSize: 14 };
  const style = { ...root, [selector]: reset };
  expect(omitDuplicateBoxReset(style)).toEqual(root);
  expect(style[selector]).toBe(reset);
  for (const rule of [{ ...reset, color: "red" }, { ...reset, "&::before, &::after": { ...box, content: "none" } }]) {
    const custom = { ...root, [selector]: rule };
    expect(omitDuplicateBoxReset(custom)).toBe(custom);
  }
});

describe("antdTheme.buildTheme：暗色/亮色令牌切换", () => {
  it("科技黑模式区分页面、卡片和浮层的背景色", () => {
    const theme = buildTheme("black");
    expect(theme.algorithm).toBe(antdTheme.darkAlgorithm);
    expect(theme.token).toMatchObject({
      colorBgLayout: "#000000",
      colorBgContainer: "#0a1019",
      colorBgElevated: "#17202b",
      colorBorder: "rgba(109,169,235,0.24)",
      colorPrimary: "#559dff",
    });
    {
      const theme = buildTheme("light");
      expect(theme.algorithm).toBe(antdTheme.defaultAlgorithm);
      expect((theme.token as { colorBgContainer: string }).colorBgContainer).toBe("#ffffff");
      expect((theme.token as { colorLink: string }).colorLink).toBe("#0a63d8");
    }
    {
      const theme = buildTheme("dark");
      expect(theme.algorithm).toBe(antdTheme.darkAlgorithm);
      expect((theme.token as { colorBgContainer: string }).colorBgContainer).toBe("#14263e");
      expect((theme.token as { colorTextSecondary: string }).colorTextSecondary).toBe("rgba(219,234,250,0.85)");
      expect((theme.token as { colorLink: string }).colorLink).toBe("#6aaeff");
      expect((theme.token as { colorPrimary: string }).colorPrimary).toBe("#6aaeff");
    }
  });
});
