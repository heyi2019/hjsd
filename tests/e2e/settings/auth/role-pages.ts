import { expect, type Page, type APIRequestContext, type TestInfo, type Response } from "@playwright/test";
import { PERMISSION_LABEL, USER_ROLE_LABEL } from "../../../../frontend/src/shared/lib/labels";
import { workflow } from "../../support/modal-workflows";
import { preset, type Fixture } from "./role-fixtures";

export async function verifyPages(page: Page, request: APIRequestContext, info: TestInfo, f: Fixture, errors: string[]) {
  const { mobile, go, shot, btn, tab } = workflow(page, request, info);
  const can = (code: string) => preset[f.role].includes(code);
  const surfaces: Record<string, string[]> = {};
  const observe = (r: Response) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith("/api/") && r.status() >= 400) errors.push(path + " " + r.status());
  };
  page.on("response", observe);
  const nav = page.getByRole("navigation", { name: "主导航" });
  await expect(nav).toBeVisible();
  const funds = mobile ? nav.getByRole("button", { name: "资金", exact: true }) : page.locator(".nav-item", { hasText: /^资金中心$/ });
  await expect.soft(funds).toHaveCount(Number(can("finance.center")));
  const finder = page.getByRole("button", { name: "AI 找号", exact: true });
  await expect(page.getByRole("button", { name: "自定义工作台" }).first()).toBeVisible();
  if (can("ai-finder.use")) await expect(finder.first()).toBeVisible();
  else await expect(finder).toHaveCount(0);
  surfaces.workbench = [await funds.count() ? "资金中心" : "", await finder.count() ? "AI 找号" : ""].filter(Boolean);
  await shot("工作台", page.locator("body"));
  if (mobile) await nav.getByRole("button", { name: "我的", exact: true }).tap();
  const account = page.getByRole(mobile ? "link" : "button", { name: "用户中心", exact: true });
  if (can("account.self")) {
    if (mobile) {
      await account.tap();
      await page.locator(".user-center__permission-details summary").tap();
    } else await account.click();
    const list = page.getByRole("list", { name: "权限点列表" });
    await expect(list).toBeVisible();
    if (!mobile) {
      const groups = list.locator("details");
      await expect(groups.first()).toBeVisible();
      await expect(list.locator("details[open]")).toHaveCount(0);
      for (const group of await groups.all()) await group.locator("summary").click();
    }
    const rendered = await list.getByRole("listitem").allTextContents();
    expect(rendered.sort()).toEqual(preset[f.role].map(code => PERMISSION_LABEL[code]).sort());
    surfaces.permissions = rendered;
    await shot("用户中心", page.locator("body"));
  } else {
    if (mobile) await expect(page.getByRole("link", { name: "设置" })).toBeVisible();
    await expect(account).toHaveCount(0);
  }
  for (const [path, first] of [["business", "订单台账"], ["customers", "客户档案"], ["funds", "总览"], ["operations", "经营总览"], ["settings", "配置中心"]]) {
    if (path === "funds" && !can("finance.center") || path === "operations" && !can("report.read")) continue;
    const response = page.waitForResponse(r => new URL(r.url()).pathname === "/api/auth/me");
    await go(path);
    await response;
    if (!mobile || !["settings", "operations"].includes(path)) await expect(nav).toBeVisible();
    const links = mobile && path === "settings";
    const tabs = links ? page.getByRole("navigation", { name: "设置项目" }).getByRole("link") :
      page.locator(".ui-center-tabs:visible").first().getByRole("tab");
    if (path === "customers" && !can("customer.read")) {
      await expect(page.getByText("暂无可查看的客户资料")).toBeVisible();
      await expect(tabs).toHaveCount(0);
    } else await expect(tabs.first()).toBeVisible();
    surfaces[path] = (await tabs.allTextContents()).map(v => v.trim());
    const labels = surfaces[path];
    if (path === "business") expect(labels.sort()).toEqual(["库存中心", "订单台账", "分期与回款"].sort());
    if (path === "funds") {
      const expected: string[] = [];
      if (can("finance.overview.read")) expected.push("总览");
      if (can("cashflow.read") || can("cashflow.read.studio")) expected.push("资金明细");
      if (can("studio.read")) expected.push("工作室运营");
      if (can("deposit.read") || can("deposit.read.studio")) expected.push("押金");
      if (can("reconciliation.read")) expected.push("对账");
      if (can("payroll.read")) expected.push("工资发放");
      expect(labels.sort()).toEqual(expected.sort());
    }
    if (path === "customers") {
      expect(labels.includes("客户档案")).toBe(can("customer.read"));
      expect(labels.includes("客户需求池")).toBe(can("lead.read"));
      expect(labels.some(label => label.startsWith("合作方"))).toBe(can("counterparty.read"));
    }
    if (path === "settings") {
      for (const [label, ...codes] of [["订单导入", "order.import"], ["角色与权限", "role.manage", "role.create", "role.status", "role.delete"],
        ["版本记录", "release.read"], ["审计记录", "audit.read"],
        ["人员与团队", "user.manage", "user.update", "user.reset-password", "user.status", "team.create", "team.status"],
        ["AI 配置", "artwork.configure", "artwork.usage.read", "option-set.ai"]]) {
        expect.soft(labels.includes(label), label).toBe(codes.some(can));
      }
    }
    await shot(first, page.locator("body"));
  }
  if (f.role === "ADMIN") {
    if (mobile) await go("settings/roles");
    else await tab("角色与权限");
    const panel = page.locator(".roles-panel");
    for (const [role, name] of Object.entries(USER_ROLE_LABEL)) {
      const row = panel.getByRole("row").filter({ has: page.getByText(name, { exact: true }) });
      const count = role === "CUSTOM_SUPER_ADMIN" ? preset.ADMIN.length + 2 : preset[role].length;
      await expect(row.locator(".roles-permission-count")).toHaveText(count + " 项");
      if (role === "ADMIN" || role === "CUSTOM_SUPER_ADMIN") {
        await expect(row.getByRole("button", { name: /^编\s*辑$/ })).toHaveCount(0);
        await shot("角色与权限", page.locator("body"));
        continue;
      }
      await btn(/^编\s*辑$/, row);
      const editor = panel.getByRole("region", { name: "编辑角色" });
      await editor.getByText("全部权限", { exact: true }).click();
      const boxes = editor.getByRole("checkbox");
      await expect(boxes).toHaveCount(preset.ADMIN.length);
      const checked = await boxes.evaluateAll(items => items.map(node => node as HTMLInputElement)
        .filter(box => box.checked).map(box => box.value).sort());
      expect(checked).toEqual([...preset[role]].sort());
      if (role === "FINANCE") {
        const warning = editor.getByText(/普通订单取消及退款还需要登记订单事件权限/);
        await expect(warning).toBeVisible();
        await warning.scrollIntoViewIfNeeded();
        await shot("财务退款提示", editor);
      }
      await btn(/^取\s*消$/, editor);
      await expect(editor).toBeHidden();
    }
  }
  page.off("response", observe);
  return surfaces;
}
