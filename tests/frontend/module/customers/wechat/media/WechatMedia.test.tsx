import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { WechatMedia } from "@/customers/wechat/media/WechatMedia";
import { wechatApi } from "@/shared/api/wechat.api";
vi.mock("@/shared/ui/PermissionButton", () => ({ PermissionButton: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => <button onClick={onClick}>{children}</button> }));
vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { transcribe: vi.fn(), recognizeImage: vi.fn(), recognition: vi.fn(), voice: vi.fn(), image: vi.fn(), downloadVoice: vi.fn(), downloadImage: vi.fn() } }));

beforeEach(() => { vi.clearAllMocks(); vi.mocked(wechatApi.recognition).mockResolvedValue({ message_id: 4, voice: null, image: { status: "PENDING", text: null } } as never); });

it("关闭识别且尚无转换版本时不显示原始附件下载", async () => {
  vi.mocked(wechatApi.recognition).mockResolvedValue({ message_id: 4, voice: null, image: null });
  const view = render(<WechatMedia message={{ id: 4, sent_at: 1, sender: "客户", kind: "image", content: "[图片]" }} settings={{ voice_enabled: false, image_enabled: false }} canManage />);
  expect(await screen.findByText("可查看或识别的图片尚未生成")).toBeInTheDocument();
  expect(screen.queryByText("原始附件")).not.toBeInTheDocument();
  expect(wechatApi.recognizeImage).not.toHaveBeenCalled();
  view.rerender(<WechatMedia message={{ id: 3, sent_at: 1, sender: "客户", kind: "voice", content: "[语音]" }} settings={{ voice_enabled: false, image_enabled: true }} canManage />);
  expect(await screen.findByText("语音转写已关闭")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "转写语音" })).not.toBeInTheDocument();
  expect(screen.queryByText("原始附件")).not.toBeInTheDocument();
  expect(wechatApi.transcribe).not.toHaveBeenCalled();
});



it("开启后手动提交图片识别并显示结果", async () => {
  vi.mocked(wechatApi.recognizeImage).mockResolvedValue({ message_id: 4, status: "COMPLETE", text: "测试识别结果" } as never);
  const onRecognitionChanged = vi.fn();
  render(<WechatMedia message={{ id: 4, sent_at: 1, sender: "客户", kind: "image", content: "[图片]" }} settings={{ voice_enabled: false, image_enabled: true }} canManage onRecognitionChanged={onRecognitionChanged} />);
  vi.mocked(wechatApi.image).mockResolvedValue(new Blob(["image"], { type: "image/png" }));
  const view = await screen.findByRole("button", { name: "查看图片" });
  fireEvent.click(view);
  await waitFor(() => expect(document.querySelector(".ant-image-preview-img")).toBeVisible());
  fireEvent.click(document.querySelector(".ant-image-preview-img")!);
  await waitFor(() => expect(document.querySelector(".ant-image-preview-img")).not.toBeVisible());
  fireEvent.click(view);
  await waitFor(() => expect(document.querySelector(".ant-image-preview-img")).toBeVisible());
  expect(wechatApi.image).toHaveBeenCalledTimes(1);
  fireEvent.click(document.querySelector(".ant-image-preview-img")!);
  fireEvent.click(await screen.findByRole("button", { name: "识别图片" }));
  await waitFor(() => expect(wechatApi.recognizeImage).toHaveBeenCalledWith(4));
  expect(await screen.findByText("测试识别结果")).toBeInTheDocument();
  expect(onRecognitionChanged).toHaveBeenCalledTimes(1);
});


it("已转换语音可播放", async () => {
  vi.mocked(wechatApi.recognition).mockResolvedValue({ message_id: 3, voice: { status: "PENDING", text: null }, image: null } as never);
  vi.mocked(wechatApi.voice).mockResolvedValue(new Blob(["audio"], { type: "audio/wav" }));
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const view = render(<WechatMedia message={{ id: 3, sent_at: 1, sender: "客户", kind: "voice", content: "[语音]" }} settings={{ voice_enabled: false, image_enabled: false }} canManage />);
  fireEvent.click(await screen.findByRole("button", { name: "播放语音" }));
  await waitFor(() => expect(wechatApi.voice).toHaveBeenCalledWith(3));
  expect(document.querySelector("audio")?.getAttribute("src")).toBe("blob:voice");
  view.unmount(); expect(revoke).toHaveBeenCalledWith("blob:voice");
  create.mockRestore(); revoke.mockRestore();
});
