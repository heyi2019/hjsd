import { test, expect } from "@playwright/test";

/**
 * 真后端「账号密码登录」E2E（联调用例）。
 *
 * 与 smoke / role-switch 不同：本用例**不拦截** `/api/**`、不走 DEV 态
 * X-Dev-User 直通，而是真实打后端（默认 http://127.0.0.1:8123/api），
 * 用联调管理员账号 `admin / 12345678` 实测：
 *   登录 → 拿 JWT → 带 token 访问受保护接口 → 鉴权通过；
 *   错误密码、无 token 和会话失效由后端鉴权测试覆盖。
 *
 * 前置：后端必须运行在 8123（8000 被 Docker 占用）。可用环境变量覆盖：
 *   ERP_E2E_API_BASE=http://127.0.0.1:8123/api
 */
const API_BASE =
  process.env.ERP_E2E_API_BASE ?? "http://127.0.0.1:8123/api";

const ADMIN_USER = "admin";
const ADMIN_PASS = "12345678";

test.describe("real-backend account login", () => {
  test("正确密码登录 admin/12345678 返回有效 JWT 且角色为 ADMIN", { tag: "@core" }, async ({ request }) => {
    const res = await request.post(`${API_BASE}/auth/login`, {
      data: { username: ADMIN_USER, password: ADMIN_PASS },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.access_token).toBeTruthy();
    expect(body.token_type).toBe("bearer");
    expect(body.user.username).toBe(ADMIN_USER);
    expect(body.user.role).toBe("ADMIN");
    expect(body.user.owner_scope).toBe("ALL");
    expect(body.user.is_active).toBe(true);

    const headers = { Authorization: `Bearer ${body.access_token}` };
    const [me, users] = await Promise.all([
      request.get(`${API_BASE}/auth/me`, { headers }),
      request.get(`${API_BASE}/users`, { headers }),
    ]);
    expect(me.status()).toBe(200);
    const meBody = await me.json();
    expect(meBody.username).toBe(ADMIN_USER);
    expect(meBody.role).toBe("ADMIN");

    expect(users.status()).toBe(200);
    const list = await users.json();
    expect(Array.isArray(list)).toBe(true);
    expect(list.some((u: { username: string }) => u.username === ADMIN_USER)).toBe(true);
  });

});
