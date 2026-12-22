import { expect, type APIRequestContext } from "@playwright/test";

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
