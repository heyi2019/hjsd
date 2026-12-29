/** 游戏类型与人员/团队选择器。
 * 按领域拆分的独立类型模块；从本文件路径直接导入。
 * 金额一律以字符串传输，前端不做浮点数计算。 */

export interface GameTypeOption {
  catalog_total?: number | null;
  icon?: string | null;
  id: number;
  value: string;
  name: string;
  sort_order: number;
  is_active: boolean;
  is_default: boolean;
  channel_regions?: Array<{ value: string; label: string }>;
}

export interface EmployeeOption { id: number; username: string; employee_code?: string | null; display_name: string; is_active: boolean }

export interface ManagedUser extends EmployeeOption {
  revision?: string;
  can_change_status?: boolean | null;
  can_reset_password?: boolean | null;
  role: string;
  owner_scope: string;
  pool_ids: number[];
  team_ids: number[];
  must_change_password: boolean;
  /** 免密登录（手机号验证码 / 微信扫码）的准入依据；留空=不启用。 */
  phone?: string | null;
}

export interface Team {
  enabled_modules?: string[] | null;
  team_type?: "SELF" | "TRIAL" | "PAID" | "DEMO";
  contact_name?: string | null;
  contact_phone?: string | null;
  member_count?: number;
  member_limit?: number | null;
  expires_on?: string | null;
  revision?: string;
  id: number;
  code: string;
  name: string;
  description?: string | null;
  is_active: boolean;
}
