import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";

vi.mock("@/shared/api/client", () => ({ api: { patch: vi.fn() } }));

beforeEach(() => { vi.clearAllMocks(); });

describe("orderTypesApi：启停传输契约", () => {
  it.each([true, false])("启停请求通过查询参数传递 %s", async (active) => {
    const actual = await vi.importActual<typeof import("@/shared/api/orders-api/order-types")>("@/shared/api/orders-api/order-types");
    const patch = vi.spyOn(api, "patch").mockResolvedValueOnce({ data: { is_active: active } });
    try {
      await expect(actual.orderTypesApi.setActive(1, active)).resolves.toEqual({ is_active: active });
      expect(patch).toHaveBeenCalledWith("/order-types/1/active", undefined, { params: { is_active: active } });
    } finally {
      patch.mockRestore();
    }
  });
});
