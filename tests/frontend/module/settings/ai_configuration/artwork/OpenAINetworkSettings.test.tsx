import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { OpenAINetworkSettings } from "@/settings/ai_configuration/artwork/OpenAINetworkSettings";
import { api } from "@/shared/api/client";

vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  api: { request: vi.fn() },
}));

it("OpenAI 联网电脑需要勾选并保存，未选设备不授权", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const data = { revision: 4, mode: "AUTO", devices: [
    { id: "win", name: "员工 · Windows", online: true, approved: false },
    { id: "mac", name: "员工 · macOS", online: false, approved: true },
  ] };
  vi.mocked(api.request).mockResolvedValueOnce({ data }).mockResolvedValueOnce({ data: {
    ...data, revision: 5, devices: data.devices.map(device => ({ ...device, approved: device.id === "win" })),
  } });
  renderLight(<OpenAINetworkSettings />, { user: "admin" });
  await ui.click(screen.getByRole("button", { name: "管理联网电脑" }));
  await ui.click(await screen.findByRole("checkbox", { name: /Windows/ }));
  await ui.click(screen.getByRole("checkbox", { name: /macOS/ }));
  await ui.click(screen.getByRole("button", { name: "保存网络设置" }));
  expect(await screen.findByText("OpenAI 网络设置已保存")).toBeInTheDocument();
  expect(api.request).toHaveBeenLastCalledWith(expect.objectContaining({
    method: "PUT", url: "/artwork-settings/openai-network", data: { revision: 4, mode: "AUTO", devices: ["win"] },
  }));
});
