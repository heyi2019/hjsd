import type { ManagedUser } from "@/shared/api/types/org";

/** 手机号是手机号验证码 / 微信扫码登录的准入依据（后端按同一正则归一化+校验）。
 *  留空合法（= 不启用免密登录），非空必须是 11 位大陆手机号——避免「配进去了但登录
 *  说未开通」这种只能靠翻库排查的问题。 */
const PHONE_PATTERN = /^1[3-9]\d{9}$/;
export const PHONE_RULES = [
  {
    validator: (_: unknown, value?: string) => {
      const text = (value ?? "").trim();
      if (!text) return Promise.resolve();
      return PHONE_PATTERN.test(text)
        ? Promise.resolve()
        : Promise.reject(new Error("请输入正确的 11 位手机号"));
    },
  },
];

export function editableFields(user: ManagedUser) {
  return {
    display_name: user.display_name, phone: user.phone ?? "", role: user.role, owner_scope: user.owner_scope,
    pool_ids: user.pool_ids ?? [], team_ids: user.team_ids ?? [],
  };
}
