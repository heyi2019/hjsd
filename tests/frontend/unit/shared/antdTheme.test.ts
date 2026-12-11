import { describe, expect, it } from "vitest";
import { theme as antdTheme } from "antd";
import { buildTheme } from "@/shared/state/antdTheme";

describe("antdTheme.buildTheme：暗色/亮色令牌切换", () => {
  it("亮色模式使用默认算法与白底容器", () => {
    const theme = buildTheme("light");
    expect(theme.algorithm).toBe(antdTheme.defaultAlgorithm);
    expect((theme.token as { colorBgContainer: string }).colorBgContainer).toBe("#ffffff");
    expect((theme.token as { colorLink: string }).colorLink).toBe("#0a63d8");
  });

  it("暗色模式使用 darkAlgorithm 与深色容器令牌", () => {
    const theme = buildTheme("dark");
    expect(theme.algorithm).toBe(antdTheme.darkAlgorithm);
    expect((theme.token as { colorBgContainer: string }).colorBgContainer).toBe("#14263e");
    expect((theme.token as { colorTextSecondary: string }).colorTextSecondary).toBe("rgba(219,234,250,0.85)");
    expect((theme.token as { colorLink: string }).colorLink).toBe("#6aaeff");
    expect((theme.token as { colorPrimary: string }).colorPrimary).toBe("#6aaeff");
  });
});
