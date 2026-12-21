import { expect, type APIRequestContext, type Page } from "@playwright/test";

const api = process.env.ERP_E2E_API_BASE!;
const headers = { "X-Dev-User": "admin" };
type Workspace = { id: number; code: string; name: string };

export async function defaultWorkspace(request: APIRequestContext): Promise<Workspace> {
  const response = await request.get(api + "/teams", { headers });
  expect(response.ok()).toBeTruthy();
  const teams: Workspace[] = await response.json();
  const workspace = teams.find(team => team.code === "team_01");
  if (workspace) return workspace;
  expect(teams, "已有团队时不能猜测默认工作室").toHaveLength(0);
  const created = await request.post(api + "/teams", {
    headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: { name: "验收工作室" },
  });
  expect(created.status()).toBe(201);
  const team = await created.json();
  expect(team.code).toBe("team_01");
  return team;
}

/** 其他规格创建了多个工作室时，选择和开发账号 API 相同的工作室。 */
export async function handleWorkspaceChoice(page: Page, request: APIRequestContext) {
  const chooser = page.locator(".team-entry");
  await page.addLocatorHandler(chooser, async () => {
    const target = page.url();
    const team = await defaultWorkspace(request);
    await Promise.all([
      page.waitForEvent("load"),
      chooser.getByText(team.name, { exact: true }).click(),
    ]);
    if (page.url() !== target) await page.goto(target);
  });
}
