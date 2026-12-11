import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { WechatMedia } from "@/customers/wechat/WechatMedia";
import { wechatApi } from "@/shared/api/wechat.api";
vi.mock("@/shared/ui/PermissionButton", () => ({ PermissionButton: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => <button onClick={onClick}>{children}</button> }));
vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { transcribe: vi.fn(), recognizeImage: vi.fn(), recognition: vi.fn(), voice: vi.fn(), image: vi.fn(), downloadVoice: vi.fn(), downloadImage: vi.fn(), attachments: vi.fn(), downloadAttachment: vi.fn(), previewAttachment: vi.fn() } }));

beforeEach(() => { vi.clearAllMocks(); vi.mocked(wechatApi.recognition).mockResolvedValue({ message_id: 4, voice: null, image: { status: "PENDING", text: null } } as never); vi.mocked(wechatApi.attachments).mockResolvedValue({ items: [] }); });

it("关闭识别且尚无转换版本时，仍能下载已归档的图片原件", async () => {
  vi.mocked(wechatApi.recognition).mockResolvedValue({ message_id: 4, voice: null, image: null });
  vi.mocked(wechatApi.attachments).mockResolvedValue({ items: [{ id: 7, filename: "原图.dat", size: 123 }] });
  vi.mocked(wechatApi.downloadAttachment).mockResolvedValue(new Blob(["原始文件"]));
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  render(<WechatMedia message={{ id: 4, sent_at: 1, sender: "客户", kind: "image", content: "[图片]" }} settings={{ voice_enabled: false, image_enabled: false }} canManage />);
  expect(await screen.findByText("原图.dat（123 字节）")).toBeInTheDocument();
  expect(screen.getByText("可查看或识别的图片尚未生成")).toBeInTheDocument();
  expect(screen.queryByText("附件尚未归档")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "预览 原图.dat" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "下载 原图.dat" }));
  await waitFor(() => expect(wechatApi.downloadAttachment).toHaveBeenCalledWith(7));
  expect(wechatApi.recognizeImage).not.toHaveBeenCalled();
  create.mockRestore(); revoke.mockRestore(); click.mockRestore();
});

it("关闭语音转写时提示关闭且不能发送识别请求", async () => {
  render(<WechatMedia message={{ id: 3, sent_at: 1, sender: "客户", kind: "voice", content: "[语音]" }} settings={{ voice_enabled: false, image_enabled: true }} canManage />);
  expect(screen.getByText("语音转写已关闭")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "转写语音" })).not.toBeInTheDocument();
  expect(await screen.findByText("原始附件尚未归档")).toBeInTheDocument();
  expect(wechatApi.transcribe).not.toHaveBeenCalled();
});

it("开启后手动提交图片识别并显示结果", async () => {
  vi.mocked(wechatApi.recognizeImage).mockResolvedValue({ message_id: 4, status: "COMPLETE", text: "测试识别结果" } as never);
  const onRecognitionChanged = vi.fn();
  render(<WechatMedia message={{ id: 4, sent_at: 1, sender: "客户", kind: "image", content: "[图片]" }} settings={{ voice_enabled: false, image_enabled: true }} canManage onRecognitionChanged={onRecognitionChanged} />);
  fireEvent.click(await screen.findByRole("button", { name: "识别图片" }));
  await waitFor(() => expect(wechatApi.recognizeImage).toHaveBeenCalledWith(4));
  expect(await screen.findByText("测试识别结果")).toBeInTheDocument();
  expect(onRecognitionChanged).toHaveBeenCalledTimes(1);
});


it("语音原文可由已归档附件播放", async () => {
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
