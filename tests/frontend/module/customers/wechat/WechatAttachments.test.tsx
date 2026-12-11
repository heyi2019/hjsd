import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WechatAttachments } from "@/customers/wechat/WechatAttachments";
import { wechatApi } from "@/shared/api/wechat.api";
vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { attachments: vi.fn(), downloadAttachment: vi.fn(), previewAttachment: vi.fn() } }));
vi.mock("@/shared/ui/PermissionButton", () => ({ PermissionButton: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => <button onClick={onClick}>{children}</button> }));
it("列出附件并按权限下载原件", async () => {
  vi.mocked(wechatApi.attachments).mockResolvedValue({ items: [{ id: 7, filename: "资料.pdf", size: 123 }] } as never);
  vi.mocked(wechatApi.downloadAttachment).mockResolvedValue(new Blob(["data"]));
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test"); const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined); const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  render(<WechatAttachments messageId={2} />);
  expect(await screen.findByText("资料.pdf（123 字节）")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "下载 资料.pdf" }));
  await waitFor(() => expect(wechatApi.downloadAttachment).toHaveBeenCalledWith(7));
  create.mockRestore(); revoke.mockRestore(); click.mockRestore();
});
