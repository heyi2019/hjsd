import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { artworkWrite, uploadImage } from "@/shared/api/artwork.api";
import { ArtworkUpload } from "@/workbench/artwork/ArtworkUpload";
import { stitchScreenshots } from "@/workbench/artwork/screenshots/stitchScreenshots";

vi.mock("@/shared/api/artwork.api", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/api/artwork.api")>(),
  artworkWrite: vi.fn(), uploadImage: vi.fn(),
}));
vi.mock("@/shared/state/session", () => ({ useSession: () => ({ can: () => true }) }));
vi.mock("@/workbench/artwork/screenshots/stitchScreenshots", () => ({ stitchScreenshots: vi.fn() }));

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

function setup() {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:preview";
    static revokeObjectURL = vi.fn();
  });
  vi.mocked(stitchScreenshots).mockImplementation(async () => new Blob());
  render(<ArtworkUpload onSaved={vi.fn()} />);
  const choose = (...names: string[]) => fireEvent.change(screen.getByLabelText("＋ 选择账号截图"), {
    target: { files: names.map(name => new File(["img"], name, { type: "image/png" })) },
  });
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const order = () => screen.queryAllByRole("img").map(img => img.getAttribute("alt")).filter(name => name?.endsWith(".png"));
  return { choose, click, order };
}

it("拼图按调整后的顺序生成，撤销清空可恢复预览，新一组不混入旧图片", async () => {
  const { choose, click, order } = setup();
  choose("a.png", "b.png");
  fireEvent.click(await screen.findByAltText("a.png"));
  await waitFor(() => expect(document.querySelector(".ant-image-preview-img")).toHaveAttribute("src", "blob:preview"));
  fireEvent.click(document.querySelector(".ant-image-preview-img")!);
  expect(document.querySelector(".ant-image-preview-img")).toBeNull();
  click("第1张后移");
  expect(order()).toEqual(["b.png", "a.png"]);
  click("撤销上一步");
  expect(order()).toEqual(["a.png", "b.png"]);
  click("第1张后移");
  click("拼图");
  await screen.findByAltText("拼接后的长图");
  expect(vi.mocked(stitchScreenshots).mock.calls[0][0].map(file => file.name)).toEqual(["b.png", "a.png"]);
  click("清空图片");
  expect(order()).toEqual([]);
  expect(screen.queryByAltText("拼接后的长图")).toBeNull();
  click("撤销上一步");
  expect(order()).toEqual(["b.png", "a.png"]);
  expect(screen.getByAltText("拼接后的长图")).toBeInTheDocument();
  click("清空图片");
  choose("c.png", "d.png");
  click("拼图");
  await screen.findByAltText("拼接后的长图");
  expect(vi.mocked(stitchScreenshots).mock.calls[1][0].map(file => file.name)).toEqual(["c.png", "d.png"]);
  click("撤销上一步");
  expect(screen.queryByAltText("拼接后的长图")).toBeNull();
  expect(order()).toEqual(["c.png", "d.png"]);
});

it("拼图多步撤销与重做恢复排序及自动预览，分支编辑后丢弃重做", async () => {
  const { choose, click, order } = setup();
  choose("a.png", "b.png", "c.png");
  click("拼图");
  await screen.findByAltText("拼接后的长图");
  click("第1张后移");
  expect(screen.queryByText("下载长图")).toBeNull();
  click("第2张后移");
  await screen.findByAltText("拼接后的长图");
  expect(vi.mocked(stitchScreenshots).mock.lastCall?.[0].map(file => file.name)).toEqual(["b.png", "c.png", "a.png"]);
  click("撤销上一步");
  click("撤销上一步");
  expect(order()).toEqual(["a.png", "b.png", "c.png"]);
  click("重做");
  click("重做");
  expect(order()).toEqual(["b.png", "c.png", "a.png"]);
  await screen.findByAltText("拼接后的长图");
  click("撤销上一步");
  fireEvent.click(screen.getAllByRole("button", { name: "移除" })[0]);
  expect(screen.getByRole("button", { name: "重做" })).toBeDisabled();
  expect(order()).toEqual(["a.png", "c.png"]);
});

it("拼图异步生成中清空，过期结果不能覆盖新一组图片", async () => {
  const { choose, click, order } = setup();
  let finish!: (blob: Blob) => void;
  vi.mocked(stitchScreenshots).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  choose("a.png", "b.png");
  click("拼图");
  await waitFor(() => expect(stitchScreenshots).toHaveBeenCalledTimes(1));
  click("清空图片");
  choose("c.png", "d.png");
  await act(async () => { finish(new Blob()); });
  expect(order()).toEqual(["c.png", "d.png"]);
  expect(screen.queryByAltText("拼接后的长图")).toBeNull();
  expect(screen.getByRole("button", { name: "拼图" })).toBeEnabled();
});

it("AI 上传失败保留本地拼图和撤销历史，重试只上传失败图片", async () => {
  const { choose, click } = setup();
  vi.mocked(uploadImage).mockResolvedValueOnce(7).mockRejectedValueOnce(new Error("上传中断")).mockResolvedValueOnce(8);
  vi.mocked(artworkWrite).mockResolvedValueOnce(9);
  choose("a.png", "b.png");
  click("拼图");
  await screen.findByAltText("拼接后的长图");
  click("AI 一键作图");
  await screen.findByText("上传中断");
  expect(screen.getByAltText("拼接后的长图")).toBeInTheDocument();
  click("撤销上一步");
  expect(screen.queryByAltText("拼接后的长图")).toBeNull();
  click("重做");
  await screen.findByAltText("拼接后的长图");
  click("AI 一键作图");
  await waitFor(() => expect(artworkWrite).toHaveBeenCalledWith("jobs", { asset_ids: [7, 8], instructions: "" }, expect.any(String)));
  expect(vi.mocked(uploadImage).mock.calls.map(([file]) => file.name)).toEqual(["a.png", "b.png", "b.png"]);
  expect(screen.queryByAltText("拼接后的长图")).toBeNull();
  expect(screen.getByRole("button", { name: "撤销上一步" })).toBeDisabled();
});

it("浏览器缺少位图解码时使用图片元素，损坏图片报错并释放预览地址", async () => {
  const { stitchScreenshots: join } = await vi.importActual<typeof import("@/workbench/artwork/screenshots/stitchScreenshots")>("@/workbench/artwork/screenshots/stitchScreenshots");
  const revoke = vi.fn();
  vi.stubGlobal("createImageBitmap", undefined);
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = (file: File) => file.name;
    static revokeObjectURL = revoke;
  });
  vi.stubGlobal("Image", class {
    naturalWidth = 40;
    naturalHeight = 60;
    onload!: () => void;
    onerror!: () => void;
    set src(value: string) { if (value === "bad.png") this.onerror(); else this.onload(); }
    removeAttribute() {}
  });
  await expect(join([new File([], "a.png"), new File([], "bad.png")], () => true)).rejects.toThrow("bad.png");
  expect(revoke.mock.calls).toEqual([["a.png"], ["bad.png"]]);
});

it("缺失文件类型或标为通用二进制的截图仍按图片扩展名显示缩略图", () => {
  setup();
  const files = [
    new File(["a"], "a.PNG"),
    new File(["b"], "b.jpeg", { type: "application/octet-stream" }),
    new File(["c"], "c.webp", { type: "text/html" }),
  ];
  fireEvent.change(screen.getByLabelText("＋ 选择账号截图"), { target: { files } });
  expect(screen.getByAltText("a.PNG")).toBeInTheDocument();
  expect(screen.getByAltText("b.jpeg")).toBeInTheDocument();
  expect(screen.queryByAltText("c.webp")).toBeNull();
});

it("拼图替换到只剩一张时保留自动预览，补图恢复生成，清空换组后仍需手动拼图", async () => {
  const { choose, click } = setup();
  choose("a.png", "b.png");
  click("拼图");
  await screen.findByAltText("拼接后的长图");
  fireEvent.click(screen.getAllByRole("button", { name: "移除" })[0]);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByText("下载长图")).toBeNull();
  choose("c.png");
  expect(screen.getByRole("status")).toHaveTextContent("正在生成拼图");
  expect(screen.queryByText("下载长图")).toBeNull();
  await screen.findByAltText("拼接后的长图");
  expect(vi.mocked(stitchScreenshots).mock.lastCall?.[0].map(file => file.name)).toEqual(["b.png", "c.png"]);
  click("清空图片");
  choose("d.png", "e.png");
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("button", { name: "拼图" })).toBeEnabled();
});
