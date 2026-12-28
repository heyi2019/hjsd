import { api } from "../client";
import type { ListColumnConfig, ListCustomFieldOption, ListScopeConfig, ListViewSettings } from "../types/forms";

function precondition(revision?: string) {
  return { headers: { "If-Match": revision } };
}

export const listColumnsApi = {
  // 只读列配置沿用客户端授权头，不让异步 Cookie 读取推迟首屏请求。
  all: (scope?: string) => api.get<ListScopeConfig[]>("/list-columns", {
    params: { scope }, withXSRFToken: false,
  }).then((r) => r.data),
  saveView: (scope: string, view: ListViewSettings, revision?: string) =>
    api.put<ListScopeConfig>(`/list-columns/${scope}/view`, view, precondition(revision)).then((r) => r.data),
  save: (
    scope: string,
    items: Array<Pick<ListColumnConfig, "key" | "is_visible" | "sort_order" | "fixed">>,
    revision?: string,
  ) =>
    api
      .put<ListScopeConfig>(`/list-columns/${scope}`, {
        items: items.map((item) => ({
          column_key: item.key,
          is_visible: item.is_visible,
          sort_order: item.sort_order,
          fixed: item.fixed ?? null,
        })),
      }, precondition(revision))
      .then((r) => r.data),
  /** 恢复默认：清空该列表的显示配置；自定义列定义保留，需单独删除。 */
  reset: (scope: string, revision?: string) =>
    api.delete<ListScopeConfig>(`/list-columns/${scope}`, precondition(revision)).then((r) => r.data),
  /** 可新增为自定义列的表单自定义字段（按作用域标注）。 */
  customFields: () =>
    api.get<ListCustomFieldOption[]>("/list-columns/custom-fields").then((r) => r.data),
  /** 新增一列；label 省略则沿用字段标签。 */
  addCustom: (scope: string, fieldKey: string, sourceScope: string, label?: string, revision?: string) =>
    api
      .post<ListScopeConfig>(`/list-columns/${scope}/custom`, {
        field_key: fieldKey,
        source_scope: sourceScope,
        label: label?.trim() || null,
      }, precondition(revision))
      .then((r) => r.data),
  bindSource: (scope: string, columnKey: string, sourceScope: string, revision?: string) =>
    api.put<ListScopeConfig>(`/list-columns/${scope}/custom/${encodeURIComponent(columnKey)}/source`, {
      source_scope: sourceScope,
    }, precondition(revision)).then((r) => r.data),
  /** 删除自定义列定义及其显示配置。 */
  removeCustom: (scope: string, columnKey: string, revision?: string) =>
    api
      .delete<ListScopeConfig>(
        `/list-columns/${scope}/custom/${encodeURIComponent(columnKey)}`, precondition(revision),
      )
      .then((r) => r.data),
};
