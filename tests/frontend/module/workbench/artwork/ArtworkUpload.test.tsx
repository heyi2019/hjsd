import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ArtworkUpload } from "@/workbench/artwork/ArtworkUpload";
import { stitchScreenshots } from "@/workbench/artwork/stitchScreenshots";

vi.mock("@/shared/state/session", () => ({ useSession: () => ({ can: () => true }) }));
vi.mock("@/workbench/artwork/stitchScreenshots", () => ({ stitchScreenshots: vi.fn() }));

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("拼图按调整后的顺序生成，撤销清空可恢复预览，新一组不混入旧图片", async () => {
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
