import { test, expect, type Page, type APIRequestContext, type TestInfo } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { workflow } from "../../support/modal-workflows";
import { preset, roleFixture } from "./role-fixtures";
import { verifyPages } from "./role-pages";
import { verifyRequests } from "./role-actions";

async function verifyRole(page: Page, request: APIRequestContext, info: TestInfo, role: string) {
  test.setTimeout(105000);
  const f = await roleFixture(page, request, info, role);
  const { call } = workflow(page, request, info);
  const originalTeams = new Set<number>((await call("/teams")).map((team: { id: number }) => team.id));
  try {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const me = page.waitForResponse(r => new URL(r.url()).pathname === "/api/auth/me");
    await page.goto("/#/workbench");
    const user = await (await me).json();
    const chooser = page.getByText("选择本次要进入的工作室，之后可以随时切换。");
    if (await chooser.isVisible()) await page.getByRole("button", { name: f.workspaceName }).click();
    expect(user.username).toBe(f.username);
    expect(user.role).toBe(f.code);
    expect(user.permissions.sort()).toEqual([...preset[role]].sort());
    const surfaces = await verifyPages(page, request, info, f, errors);
    const results = await verifyRequests(page, f, surfaces);
    const counts = new Set(results.map(row => row.code));
    await writeFile(info.outputPath("matrix.json"), JSON.stringify({ role, mobile: f.mobile, grants: user.permissions, surfaces, results, errors }));
    expect([...counts].sort()).toEqual([...preset.ADMIN].sort());
    expect(results).toHaveLength(preset.ADMIN.length);
    expect(errors).toEqual([]);
    expect(results.filter(row => !row.ok)).toEqual([]);
  } finally {
    for (const team of await call("/teams")) {
      const created = !originalTeams.has(team.id) && team.name === f.tag + "新团队";
      if (team.is_active && (team.id === f.team || created)) {
        const retired = await call("/teams/" + team.id, { is_active: false }, "PATCH");
        expect(retired.is_active).toBe(false);
      }
    }
  }
}

test.describe("PC 岗位实效", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 } });
  test("PC 系统管理员逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "ADMIN"));
  test("PC 业务经办人逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "OPERATOR"));
  test("PC 财务逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "FINANCE"));
  test("PC 审核人逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "AUDITOR"));
  test("PC 查看人逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "VIEWER"));
  test("PC 普通员工逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "EMPLOYEE"));
  test("PC 已保存审核人逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "SAVED"));
});

test.describe("H5 岗位实效", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("H5 系统管理员逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "ADMIN"));
  test("H5 业务经办人逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "OPERATOR"));
  test("H5 财务逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "FINANCE"));
  test("H5 审核人逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "AUDITOR"));
  test("H5 查看人逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "VIEWER"));
  test("H5 普通员工逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "EMPLOYEE"));
  test("H5 已保存审核人逐项验证权限", ({ page, request }, info) => verifyRole(page, request, info, "SAVED"));
});
