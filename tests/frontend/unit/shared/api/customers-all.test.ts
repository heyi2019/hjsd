import { describe, expect, it, vi } from "vitest";
import * as client from "@/shared/api/client";
import { api } from "@/shared/api/client";
import { customersApi, freshCustomerPage } from "@/shared/api/customers.api";

describe("客户列表", () => {
  it("客户分页保留筛选、页码和服务端总数", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValueOnce({ data: { items: [{ id: 501 }], total: 501, limit: 10, offset: 500 } } as never);
    try {
      const result = await customersApi.page({ status: "ACTIVE", limit: 10, offset: 500 });
      expect(result.total).toBe(501);
      expect(result.items[0].id).toBe(501);
      expect(get).toHaveBeenCalledWith("/customers", expect.objectContaining({ params: { status: "ACTIVE", limit: 10, offset: 500 } }));
    } finally { get.mockRestore(); }

    const first = { items: [{ id: 1 }], total: 1, limit: 100, offset: 0 };
    const peek = vi.spyOn(client, "peekFreshGet").mockReturnValue(first);
    try {
      expect(freshCustomerPage(100, 0, true)).toBe(first);
      expect(peek).toHaveBeenCalledWith("/customers", { limit: 100, offset: 0 });
      expect(freshCustomerPage(100, 100, false)).toBeUndefined();
      expect(peek).toHaveBeenLastCalledWith("/customers", { limit: 100, offset: 100, sort_desc: false });
      peek.mockReturnValueOnce({ ...first, total: 200 });
      expect(freshCustomerPage(100, 0, true)).toBeUndefined();
      peek.mockReturnValueOnce(undefined);
      expect(freshCustomerPage(100, 0, true)).toBeUndefined();
    } finally { peek.mockRestore(); }
  });
});
