import { expect, it } from "vitest";
import { ALL_PERMISSIONS, ROLE_PERMISSIONS } from "@/shared/state/session";
import { PERMISSION_LABEL } from "@/shared/lib/labels";

it("内置岗位默认可以查看和导出微信聊天，权限可由服务端配置", () => {
  expect(ALL_PERMISSIONS).toContain("wechat.read");
  expect(ALL_PERMISSIONS).toContain("wechat.export");
  for (const role of ["admin", "operator", "finance", "auditor", "viewer", "employee"]) {
    expect(ROLE_PERMISSIONS[role]).toContain("wechat.read");
    expect(ROLE_PERMISSIONS[role]).toContain("wechat.export");
  }
  expect(PERMISSION_LABEL["wechat.read"]).toBe("查看微信聊天");
  expect(PERMISSION_LABEL["wechat.export"]).toBe("导出微信聊天");
});


it("微信操作权限默认只授予管理员、业务经办人和普通员工", () => {
  expect(ALL_PERMISSIONS).toContain("wechat.manage");
  for (const role of ["admin", "operator", "employee"]) expect(ROLE_PERMISSIONS[role]).toContain("wechat.manage");
  for (const role of ["finance", "auditor", "viewer"]) expect(ROLE_PERMISSIONS[role]).not.toContain("wechat.manage");
  expect(PERMISSION_LABEL["wechat.manage"]).toBe("管理微信业务记录");
});
