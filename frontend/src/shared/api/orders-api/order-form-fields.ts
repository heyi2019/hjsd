import { api, capturePrefetch, peekFreshGet } from "../client";
import type { CacheAwareRequestConfig } from "../getCache";
import { notifyReferenceDataChanged } from "../../state/referenceDataEvents";
import type { DeviceLayout, DeviceLayouts, FormScope, OrderFormField, SectionLayout } from "../types/forms";

function fieldsChanged<T>(value: T): T {
  notifyReferenceDataChanged("formFields");
  return value;
}

function sectionsChanged<T>(value: T): T {
  notifyReferenceDataChanged("formSections");
  return value;
}
type SectionSnapshot = {
  expected_labels?: Record<string, string>;
  expected_layouts?: Record<string, SectionLayout>;
};

export const orderFormFieldsApi = {
  async preloadShortcuts(scopes: string[]) {
    const fill = capturePrefetch();
    const params = new URLSearchParams();
    for (const code of scopes) params.append("scopes", code);
    type Form = { fields: OrderFormField[]; labels: Record<string, string> };
    const { data } = await api.get<Record<string, Form>>("/order-form-fields/shortcuts", {
      params, bypassCache: true,
    } as CacheAwareRequestConfig);
    for (const code of scopes) {
      const form = data?.[code];
      if (!Array.isArray(form?.fields) || !form.labels) continue;
      fill("/order-form-fields", { order_type_code: code, include_inactive: true }, form.fields);
      fill("/order-form-fields/section-labels", { order_type_code: code }, form.labels);
    }
  },
  /** 表单作用域注册表（后端单一事实源）。 */
  scopes: () => api.get<FormScope[]>("/order-form-fields/scopes").then((r) => r.data),
  peekList: (orderTypeCode: string, includeInactive = true) => {
    const cached = peekFreshGet("/order-form-fields", { order_type_code: orderTypeCode, include_inactive: includeInactive });
    return Array.isArray(cached) ? cached as OrderFormField[] : undefined;
  },
  list: (orderTypeCode: string, includeInactive = true) =>
    api
      .get<OrderFormField[]>("/order-form-fields", {
        params: { order_type_code: orderTypeCode, include_inactive: includeInactive },
      })
      .then((r) => r.data),
  create: (payload: Partial<OrderFormField>) =>
    api.post<OrderFormField>("/order-form-fields", payload).then((r) => fieldsChanged(r.data)),
  update: (id: number, payload: Partial<OrderFormField> & { expected_options?: NonNullable<OrderFormField["options"]> }, revision?: string) =>
    api.patch<OrderFormField>(`/order-form-fields/${id}`, payload, { headers: { "If-Match": revision } }).then((r) => fieldsChanged(r.data)),
  setActive: (id: number, active: boolean, revision?: string) =>
    api
      .patch<OrderFormField>(`/order-form-fields/${id}/active?active=${active}`, undefined, { headers: { "If-Match": revision } })
      .then((r) => fieldsChanged(r.data)),
  remove: (id: number, revision?: string) => api.delete(`/order-form-fields/${id}`, { headers: { "If-Match": revision } }).then(fieldsChanged),
  deviceLayouts: (scope: string) => api.get<DeviceLayouts>("/order-form-fields/device-layouts", {
    params: { order_type_code: scope },
  }).then((r) => r.data),
  saveDeviceLayout: (scope: string, layout: DeviceLayout, expected?: DeviceLayout | null) =>
    api.put<DeviceLayout>("/order-form-fields/device-layouts", expected === undefined ? layout : { layout, expected }, {
      params: { order_type_code: scope },
    }).then((r) => sectionsChanged(r.data)),
  /** 拉取某业务类型的板块标题覆盖映射（section_key -> 显示标题）。 */
  listSectionLayouts: (orderTypeCode: string) =>
    api.get<Record<string, SectionLayout>>("/order-form-fields/section-layouts", {
      params: { order_type_code: orderTypeCode },
    }).then((r) => r.data),
  peekSectionLabels: (orderTypeCode: string) => {
    const labels = peekFreshGet("/order-form-fields/section-labels", { order_type_code: orderTypeCode });
    return labels && typeof labels === "object" && !Array.isArray(labels) ? labels as Record<string, string> : undefined;
  },
  listSectionLabels: (orderTypeCode: string) =>
    api
      .get<Record<string, string>>("/order-form-fields/section-labels", {
        params: { order_type_code: orderTypeCode },
      })
      .then((r) => r.data),
  /** 保存某业务类型的板块标题覆盖映射（section_key -> 显示标题；空串=恢复默认）。 */
  saveSectionLabels: (payload: SectionSnapshot & { order_type_code: string; labels: Record<string, string>; layouts?: Record<string, SectionLayout> }) =>
    api
      .put<Record<string, string>>("/order-form-fields/section-labels", payload)
      .then((r) => sectionsChanged(r.data)),
  renameSection: (payload: SectionSnapshot & { order_type_code: string; from_key: string; to_key: string; label: string; layout?: SectionLayout }) =>
    api
      .post<Record<string, string>>("/order-form-fields/section-labels/rename", payload)
      .then((r) => sectionsChanged(fieldsChanged(r.data))),
};
