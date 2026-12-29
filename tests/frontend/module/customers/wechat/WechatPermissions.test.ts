import { expect, it } from "vitest";
import { ALL_PERMISSIONS, ROLE_PERMISSIONS } from "@/shared/state/session";
import { PERMISSION_LABEL } from "@/shared/lib/labels";

it("普通预设仅查看本人微信且不可导出，管理员保留全量查看和导出", () => {
  expect(ALL_PERMISSIONS).toContain("wechat.read");
  expect(ALL_PERMISSIONS).toContain("wechat.export");
  for (const role of ["operator", "finance", "auditor", "viewer", "employee"]) {
    expect(ROLE_PERMISSIONS[role]).toContain("wechat.read");
    for (const code of ["wechat.read.all", "wechat.read.team", "wechat.export"]) {
      expect(ROLE_PERMISSIONS[role]).not.toContain(code);
    }
  }
  for (const role of ["admin", "custom_super_admin"]) {
    expect(ROLE_PERMISSIONS[role]).toContain("wechat.read.all");
    expect(ROLE_PERMISSIONS[role]).toContain("wechat.read");
    expect(ROLE_PERMISSIONS[role]).toContain("wechat.export");
  }
  expect(PERMISSION_LABEL["wechat.read"]).toBe("查看微信聊天");
  expect(PERMISSION_LABEL["wechat.export"]).toBe("导出微信聊天");
  expect(ALL_PERMISSIONS).toContain("wechat.manage");
  for (const role of ["admin", "operator", "employee"]) expect(ROLE_PERMISSIONS[role]).toContain("wechat.manage");
  for (const role of ["finance", "auditor", "viewer"]) expect(ROLE_PERMISSIONS[role]).not.toContain("wechat.manage");
  expect(PERMISSION_LABEL["wechat.manage"]).toBe("管理微信业务记录");
});
