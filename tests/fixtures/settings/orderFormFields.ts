import { vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { gameTypesApi } from "@/shared/api/misc.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { optionSet } from "@fixtures/shared/api/api-responses";
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";

export function setupOrderFormFields() {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  localStorage.clear();
  vi.clearAllMocks();
  clearOptionSetsCache();
  seedOptionSets();
  vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
  vi.spyOn(message, "error").mockImplementation(() => ({}) as never);
  vi.mocked(orderFormFieldsApi).list.mockResolvedValue([]);
  vi.mocked(orderFormFieldsApi).scopes = vi.fn().mockResolvedValue([]);
  vi.mocked(orderFormFieldsApi).listSectionLabels.mockResolvedValue({});
  vi.mocked(orderFormFieldsApi).saveSectionLabels.mockImplementation(async ({ labels }) => labels);
  vi.mocked(gameTypesApi.list).mockResolvedValue([]);
  vi.mocked(optionSetsApi).get = vi.fn().mockResolvedValue(optionSet() as never);
  return ui;
}
