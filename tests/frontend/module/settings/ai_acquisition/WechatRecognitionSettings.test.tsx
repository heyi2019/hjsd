import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { WechatRecognitionSettings } from "@/settings/ai_acquisition/WechatRecognitionSettings";
import { wechatApi } from "@/shared/api/wechat.api";

vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { recognitionSettings: vi.fn(), saveRecognitionSettings: vi.fn() } }));
let allowWechatManage = true;
vi.mock("@/shared/state/session", () => ({ useSession: () => ({ can: (permission: string) => permission !== "wechat.manage" || allowWechatManage }) }));
beforeEach(() => { vi.clearAllMocks(); allowWechatManage = true; });

it("语音和图片识别可独立设置并保存", async () => {
  vi.mocked(wechatApi.recognitionSettings).mockResolvedValue({ voice_enabled: false, image_enabled: false } as never);
  vi.mocked(wechatApi.saveRecognitionSettings).mockResolvedValue({ voice_enabled: true, image_enabled: false } as never);
  render(<WechatRecognitionSettings />);
  const voice = await screen.findByRole("switch", { name: "语音转写" });
  const image = screen.getByRole("switch", { name: "图片识别" });
  expect(voice).not.toBeChecked(); expect(image).not.toBeChecked();
  expect(voice.parentElement).toHaveTextContent("已关闭");
  fireEvent.click(voice);
  expect(voice.parentElement).toHaveTextContent("开启（未保存）");
  expect(image.parentElement).toHaveTextContent("已关闭");
  fireEvent.click(image);
  expect(image.parentElement).toHaveTextContent("开启（未保存）");
  fireEvent.click(image);
  expect(image.parentElement).toHaveTextContent("已关闭");
  fireEvent.click(screen.getByRole("button", { name: "保存识别设置" }));
  await waitFor(() => expect(wechatApi.saveRecognitionSettings).toHaveBeenCalledWith({ voice_enabled: true, image_enabled: false }, { voice_enabled: false, image_enabled: false }));
  await waitFor(() => expect(voice.parentElement).toHaveTextContent("已开启"));
});


it("缺少微信管理权限时即使可管理设置也不能更改开关", async () => {
  allowWechatManage = false;
  vi.mocked(wechatApi.recognitionSettings).mockResolvedValue({ voice_enabled: false, image_enabled: false });
  render(<WechatRecognitionSettings />);
  expect(await screen.findByRole("switch", { name: "语音转写" })).toBeDisabled();
  expect(screen.getByRole("switch", { name: "图片识别" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "保存识别设置" })).toBeDisabled();
});
