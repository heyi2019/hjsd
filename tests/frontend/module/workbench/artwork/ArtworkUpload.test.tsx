import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ArtworkUpload } from "@/workbench/artwork/ArtworkUpload";
import { stitchScreenshots } from "@/workbench/artwork/stitchScreenshots";

vi.mock("@/shared/state/session", () => ({ useSession: () => ({ can: () => true }) }));
vi.mock("@/workbench/artwork/stitchScreenshots", () => ({ stitchScreenshots: vi.fn() }));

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
  expect(vi.mocked(stitchScreenshots).mock.calls.at(-1)?.[0].map(file => file.name)).toEqual(["b.png", "c.png", "a.png"]);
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
