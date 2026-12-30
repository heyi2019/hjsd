import { api, peekFreshGet } from "./client";
import type { OptionItem, OptionSet, OptionSetList } from "./types/common";
import { notifyReferenceDataChanged } from "../state/referenceDataEvents";

type OptionSetUpdate = Omit<Partial<OptionSet>, "options"> & (
  | { options: OptionItem[]; expected_options: OptionItem[] }
  | { options?: never; expected_options?: never }
);

function optionSetsChanged<T>(value: T): T {
  notifyReferenceDataChanged("optionSets");
  return value;
}

export const optionSetsApi = {
  list: (params?: { group?: string; editable?: boolean }) =>
    api.get<OptionSetList>("/option-sets", { params }).then((r) => r.data),
  peekOptions: (code: string) => {
    const cached = peekFreshGet(`/option-sets/${code}`) as OptionSet | undefined;
    return Array.isArray(cached?.options) ? cached.options : undefined;
  },
  get: (code: string) =>
    api.get<OptionSet>(`/option-sets/${code}`).then((r) => r.data),
  addItem: (code: string, label: string, isDefault = false) =>
    api.post<OptionSet>(`/option-sets/${code}/items`, { label, ...(isDefault ? { is_default: true } : {}) }).then((r) => optionSetsChanged(r.data)),
  update: (code: string, payload: OptionSetUpdate) =>
    api.put<OptionSet>(`/option-sets/${code}`, payload).then((r) => optionSetsChanged(r.data)),
};
