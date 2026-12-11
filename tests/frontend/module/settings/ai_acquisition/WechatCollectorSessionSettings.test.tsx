import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { WechatCollectorSessionSettings } from "@/settings/ai_acquisition/WechatCollectorSessionSettings";
import { wechatApi } from "@/shared/api/wechat.api";

vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { collectorSettings: vi.fn(), saveCollectorSettings: vi.fn() } }));
let allowed = true;
vi.mock("@/shared/state/session", () => ({ useSession: () => ({ can: () => allowed }) }));
beforeEach(() => { vi.clearAllMocks(); allowed = true; });

it("登录有效期说明通过问号查看", async () => {
  vi.mocked(wechatApi.collectorSettings).mockResolvedValue({ hours: 72 });
  render(<WechatCollectorSessionSettings />);
  expect(screen.queryByText(/仅影响之后新登录的采集助手/)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "采集助手登录有效期说明" }));
  expect(await screen.findByText(/仅影响之后新登录的采集助手/)).toBeVisible();
});

it("显示采集助手有效期并保存新配置", async () => {
  vi.mocked(wechatApi.collectorSettings).mockResolvedValue({ hours: 72 });
  vi.mocked(wechatApi.saveCollectorSettings).mockResolvedValue({ hours: 48 });
  render(<WechatCollectorSessionSettings />);
  const field = await screen.findByRole("spinbutton", { name: "采集助手登录有效期（小时）" });
  await waitFor(() => expect(field).toHaveValue("72"));
  fireEvent.change(field, { target: { value: "48" } });
  fireEvent.click(screen.getByRole("button", { name: "保存登录有效期" }));
  await waitFor(() => expect(wechatApi.saveCollectorSettings).toHaveBeenCalledWith(48, 72));
});

it("缺少配置权限时只能查看有效期", async () => {
  allowed = false;
  vi.mocked(wechatApi.collectorSettings).mockResolvedValue({ hours: 72 });
  render(<WechatCollectorSessionSettings />);
  expect(await screen.findByRole("spinbutton", { name: "采集助手登录有效期（小时）" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "保存登录有效期" })).not.toBeInTheDocument();
});
