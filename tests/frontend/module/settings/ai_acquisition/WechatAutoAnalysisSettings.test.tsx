import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { WechatAutoAnalysisSettings } from "@/settings/ai_acquisition/WechatAutoAnalysisSettings";
import { wechatApi } from "@/shared/api/wechat.api";
vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { autoSettings: vi.fn(), saveAutoSettings: vi.fn() } }));
vi.mock("@/shared/state/session", () => ({ useSession: () => ({ can: () => true }) }));
it("自动分析的运行说明通过问号查看", async () => {
  vi.mocked(wechatApi.autoSettings).mockResolvedValue({ auto_enabled: false } as never);
  render(<WechatAutoAnalysisSettings />);
  expect(screen.queryByText(/采集助手运行并同步后执行/)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "自动分析说明" }));
  expect(await screen.findByText(/采集助手运行并同步后执行/)).toBeVisible();
});
it("自动分析单独设置并携带原设置保护并发", async () => {
  vi.mocked(wechatApi.autoSettings).mockResolvedValue({ auto_enabled: false } as never);
  vi.mocked(wechatApi.saveAutoSettings).mockResolvedValue({ auto_enabled: true } as never);
  render(<WechatAutoAnalysisSettings />);
  fireEvent.click(await screen.findByRole("switch", { name: "自动分析" }));
  fireEvent.click(screen.getByRole("button", { name: "保存自动分析设置" }));
  await waitFor(() => expect(wechatApi.saveAutoSettings).toHaveBeenCalledWith(true, false));
});
