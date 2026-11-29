import { type Page, type Locator } from "@playwright/test";

/** 6 个主导航入口标签（与 src/app/navigation.ts 一一对应）。 */
export const NAV_LABELS = [
  "工作台",
  "业务中心",
  "客户中心",
  "资金中心",
  "经营中心",
  "设置",
] as const;

/**
 * 精确匹配某个主导航项。
 *
 * 关键坑：Playwright 的 `hasText` 是**子串**匹配——若导航里存在互为子串的两个标签
 * （如曾经的「工作台」与「异常工作台」），`hasText: "工作台"` 会同时命中两个 .nav-item，
 * 触发 strict mode violation（2 elements）。用 `^label$` 正则锚定做精确匹配。
 */
export function navItem(page: Page, label: string): Locator {
  return page.locator(".nav-item", { hasText: new RegExp(`^${label}$`) });
}
