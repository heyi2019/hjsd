import { Form, Input } from "antd";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { attachmentsApi } from "@/shared/api/attachments.api";
import { ProofAmountSuggestions } from "@/business/shared/forms/ProofAmountSuggestions";

const proof = (images: string[], initial = "") => (
  <Form initialValues={{ amount: initial }}>
    <Form.Item name="amount"><Input aria-label="支付金额" /></Form.Item>
    <ProofAmountSuggestions images={images} amountField="amount" reading={false} />
  </Form>
);
const amount = () => screen.getByLabelText("支付金额");
const clear = { text: "", amounts: ["22.30"], requires_confirmation: false };
afterEach(() => { vi.restoreAllMocks(); });

it("单个待核实金额需点选，用户手填后更换凭证不覆盖", async () => {
  const ui = userEvent.setup();
  vi.spyOn(attachmentsApi, "recognizeAmount").mockResolvedValueOnce({ ...clear, requires_confirmation: true })
    .mockResolvedValueOnce({ ...clear, amounts: ["99.00"] });
  const view = renderLight(proof(["one"]));
  const choice = await screen.findByRole("button", { name: "¥22.30" });
  expect(amount()).toHaveValue("");
  await ui.click(choice);
  expect(amount()).toHaveValue("22.30");
  await ui.clear(amount());
  await ui.type(amount(), "85");
  view.rerender(proof(["two"]));
  await screen.findByText("¥99.00");
  expect(amount()).toHaveValue("85");
});

it("多张凭证可排除明细再恢复，重复图片只识别一次，视频不计入", async () => {
  const ui = userEvent.setup();
  const recognize = vi.spyOn(attachmentsApi, "recognizeAmount").mockResolvedValue(clear);
  renderLight(proof(["same", "data:video/mp4;base64,AAAA", "same"]));
  await waitFor(() => expect(amount()).toHaveValue("44.60"));
  expect(recognize).toHaveBeenCalledTimes(1);
  await ui.click(screen.getAllByText("不计入")[1]);
  expect(amount()).toHaveValue("22.30");
  await ui.click(screen.getByText("已排除"));
  expect(amount()).toHaveValue("44.60");
});

it("识别超时和未读到金额分别提示，部分成功不回填残缺合计", async () => {
  vi.spyOn(attachmentsApi, "recognizeAmount").mockResolvedValueOnce(clear)
    .mockRejectedValueOnce(new Error("请求超时")).mockResolvedValueOnce({ text: "", amounts: [] });
  renderLight(proof(["ok", "timeout", "empty"]));
  expect(await screen.findByText("第 2 张识别超时")).toBeVisible();
  expect(screen.getByText("第 3 张未识别出金额")).toBeVisible();
  expect(amount()).toHaveValue("");
});

it("换图后旧识别结果不能覆盖新图的金额", async () => {
  let finish!: (result: typeof clear) => void;
  const pending = new Promise<typeof clear>(resolve => { finish = resolve; });
  vi.spyOn(attachmentsApi, "recognizeAmount").mockReturnValueOnce(pending).mockResolvedValueOnce(clear);
  const view = renderLight(proof(["old"]));
  view.rerender(proof(["new"]));
  await waitFor(() => expect(amount()).toHaveValue("22.30"));
  await act(async () => { finish({ ...clear, amounts: ["500.00"] }); await pending; });
  expect(amount()).toHaveValue("22.30");
  expect(screen.queryByText("¥500.00")).toBeNull();
});
