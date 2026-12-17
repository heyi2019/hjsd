/** 表单字段配置与列表列配置。
 * 按领域拆分的独立类型模块；从本文件路径直接导入。
 * 金额一律以字符串传输，前端不做浮点数计算。 */

export interface RequiredWhen {
  second?: Pick<RequiredWhen, "field" | "op" | "values">;
  join?: "all" | "any";
  hide_when_unmet?: boolean;
  readonly_when_unmet?: boolean;
  /** 依赖字段键（同作用域内其它字段） */
  field: string;
  /** eq=等于任一触发值；ne=不等于任一触发值；filled=依赖字段有值 */
  op: "eq" | "ne" | "filled";
  /** 触发值（op=filled 时必须为空） */
  values?: string[] | null;
}

export interface DeviceSection {
  position?: number;
  collapsed?: boolean;
  field_order?: number[];
}

interface FormLayout {
  columns?: number;
  sections: Record<string, DeviceSection>;
}

export type DesktopLayout = FormLayout & { device: "pc"; width?: 520 | 720 | 900 | 1080 | 1200 };
export type MobileLayout = FormLayout & { device: "h5"; mode?: "sheet" | "full" };
export type DeviceLayout = DesktopLayout | MobileLayout;
export type DeviceLayouts = { pc?: DesktopLayout; h5?: MobileLayout };

export interface SectionLayout {
  columns: number;
  position?: number | null;
  collapsed: boolean;
}

export interface FormScope {
  code: string;
  label: string;
  group: string;
}

export interface OrderFormField {
  revision?: string;
  id: number;
  order_type_code: string;
  field_key: string;
  label: string;
  field_type: string;
  options?: Array<{ value: string; label: string; disabled?: boolean; is_default?: boolean }> | null;
  flow_direction?: "IN" | "OUT" | null;
  required: boolean;
  /** 条件必填：与 required 互斥；为空即纯选填 */
  required_when?: RequiredWhen | null;
  input_rules?: { confirm_on_create?: boolean | null; column_span?: number | null; max_length?: number | null; copy_from?: string | null; hint?: string | null; minimum?: number | null; maximum?: number | null } | null;
  is_active: boolean;
  sort_order: number;
  /** 核心字段锁定时不可删除或停用。 */
  locked: boolean;
  /** 后端业务契约要求此字段始终启用且必填。 */
  required_locked?: boolean;
  /** 用户自定义字段（区别于种子预置的系统字段）；自定义字段可增删停 */
  is_custom: boolean;
  section?: string;
  /** 分润保存时是否用分润选中的人回写覆盖本字段（入库/售出默认允许，运营默认不允许）。 */
  override_allowed?: boolean;
  note?: string | null;
}

export interface ListColumnConfig {
  key: string;
  label: string;
  /** 保留历史字段；当前列表列均可隐藏。 */
  locked: boolean;
  is_visible: boolean;
  sort_order: number;
  /** 固定列；null/undefined = 不固定 */
  fixed?: "left" | "right" | null;
  /** 管理员新增的自定义列（绑定表单自定义字段） */
  custom?: boolean;
  /** 取值键：行数据 form_extra / extra_values 里的字段键 */
  source_key?: string | null;
  /** 来源表单；历史列没有记录时为空。 */
  source_scope?: string | null;
  /** 创建列时记录的字段类型。 */
  field_type?: string | null;
  /** 选项码 → 中文展示名（SELECT / MULTI_SELECT） */
  value_labels?: Record<string, string> | null;
}

export interface ColumnMark {
  op: "eq" | "contains" | "gt" | "lt";
  color: "red" | "green" | "amber" | "blue";
  value: string;
}

export interface ListViewSettings {
  page_size?: number | null;
  sort_desc?: boolean | null;
  keywords: string[];
  widths: Record<string, number>;
  marks: Record<string, ColumnMark>;
}

export interface ListScopeConfig {
  revision?: string;
  desktop_only?: boolean;
  view?: ListViewSettings | null;
  code: string;
  label: string;
  columns: ListColumnConfig[];
}

export interface ListCustomFieldOption {
  scope: string;
  scope_label: string;
  field_key: string;
  label: string;
  field_type: string;
  options: Array<{ value: string; label: string; disabled?: boolean }>;
  /** 数据中已有值的键（无字段定义，按原值展示，标注来源与行数） */
  data_only?: boolean;
  source_label?: string | null;
  row_count?: number | null;
}
