import { expect, test, type Locator } from "@playwright/test";

/** 以当前弹窗为边界，避免把后层弹窗或列表筛选器算入通过项。 */
export async function checkSelectPosition(field: Locator, matchWidth = false) {
  // 记录一次实际定位检查。轮询和重试中的每次取样不另计数。
  return test.step("H5 下拉定位检查", () => assertSelectPosition(field, matchWidth));
}

async function assertSelectPosition(field: Locator, matchWidth: boolean) {
  const popup = field.page().locator(".ant-select-dropdown:visible");
  await expect(popup).toHaveCount(1);
  await expect(field).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => field.evaluate((node, matchWidth) => {
    const trigger = node.closest(".ant-select")!.getBoundingClientRect();
    const list = document.getElementById(node.getAttribute("aria-controls") ?? "");
    const menu = list?.closest(".ant-select-dropdown")?.getBoundingClientRect();
    if (!menu) return "未关联到当前下拉框";
    const gap = Math.max(menu.top - trigger.bottom, trigger.top - menu.bottom);
    const overlap = Math.min(menu.right, trigger.right) - Math.max(menu.left, trigger.left);
    if (matchWidth && (Math.abs(menu.left - trigger.left) > 2 || Math.abs(menu.width - trigger.width) > 2)) return "未对齐输入框宽度";
    if (menu.left < -1 || menu.right > innerWidth + 1 || menu.top < -1 || menu.bottom > innerHeight + 1 ||
        overlap <= 0 || gap < -1 || gap > 8) return { gap, overlap, menu: menu.toJSON(), trigger: trigger.toJSON() };
    return "已对齐";
  }, matchWidth)).toBe("已对齐");
  return popup;
}

export async function checkModalSelects(dialog: Locator, minimum: number, choices: Record<string, string> | "inspect" = {}) {
  if (choices === "inspect" && dialog.page().viewportSize()!.width > 640) return;
  const fields = dialog.locator(".ant-select:visible");
  await expect.poll(() => fields.count()).toBeGreaterThanOrEqual(minimum);
  for (let i = 0; i < await fields.count(); i++) {
    const control = fields.nth(i);
    const field = control.getByRole("combobox");
    const label = await field.evaluate(node => node.getAttribute("aria-label") ||
      node.closest(".ant-form-item")?.querySelector("label")?.textContent?.trim() || node.id);
    await test.step(`${i + 1}. ${label}`, async () => {
      await expect(field).toBeEnabled();
      await control.evaluate(node => node.scrollIntoView({ block: "center" }));
      // 窄表格里的已选标签可能正好把删除按钮放在中央，点选择器的左侧内边距。
      await control.locator(".ant-select-selector").tap({ position: { x: 6, y: 14 } });
      if (choices === "inspect") {
        await checkSelectPosition(field);
        await field.press("Escape");
        await expect(field).toHaveAttribute("aria-expanded", "false");
        await expect(dialog.page().locator(".ant-select-dropdown:visible")).toHaveCount(0);
        await expect(dialog).toBeVisible();
        return;
      }
      const keyword = choices[label];
      if (keyword && await field.isEditable()) await field.fill(keyword);
      const popup = await checkSelectPosition(field);
      const options = popup.locator(".ant-select-item-option:not(.ant-select-item-option-disabled)");
      const match = keyword || "";
      const option = match ? options.filter({ hasText: match }).first() : options.first();
      await expect(option).toBeVisible();
      // 下架候选带上架时间，选中后表单只展示平台名称。
      const value = (await option.innerText()).split("\n")[0].replace(/（上架于 .+）$/, "").trim();
      const selected = await option.evaluate(node => node.classList.contains("ant-select-item-option-selected"));
      const multiple = await control.evaluate(node => node.classList.contains("ant-select-multiple"));
      const items = control.locator(".ant-select-selection-item");
      const before = await items.count();
      await option.tap();
      if (multiple) {
        await expect(items).toHaveCount(before + (selected ? -1 : 1));
        if (await field.getAttribute("aria-expanded") === "true") await field.press("Escape");
      } else {
        await expect(items.first()).toBeVisible();
        if (match) await expect(items.first()).toContainText(match);
        else if (!/客户|合作方/.test(label) && value) await expect(items.first()).toContainText(value);
      }
      await expect(popup).toHaveCount(0);
      await expect(dialog).toBeVisible();
    });
  }
}
