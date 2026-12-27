import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { AppShell } from "@/app/AppShell";
import * as client from "@/shared/api/client";
import { renderApp } from "@fixtures/shared/render";

afterEach(() => {
  vi.restoreAllMocks();
});

it("FE-207：修改密码请求未返回时仍可关闭真实用户中心弹窗", async () => {
  // 工作台预取及提醒同步不访问开发库，弹窗在请求未返回时仍可操作。
  const pending = new Promise<never>(() => undefined);
  vi.spyOn(client.api, "get").mockReturnValue(pending);
  vi.spyOn(client.api, "post").mockReturnValue(pending);
  vi.spyOn(client, "changePassword").mockReturnValue(pending);
  renderApp(
    <MemoryRouter initialEntries={["/workbench"]}>
      <AppShell />
    </MemoryRouter>,
    { user: "admin" },
  );

  // 外壳和弹窗分两次懒加载，等待模块挂载时保留尚未返回的接口。
  await act(async () => { await vi.dynamicImportSettled(); });
  const open = await screen.findByRole("button", { name: "用户中心" });
  fireEvent.click(open);
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(open).toHaveAttribute("data-user-center-open", "true");
  const dialog = await screen.findByRole("dialog");
  const submit = await within(dialog).findByRole("button", { name: /修改密码/ });
  const form = within(submit.closest("form")!);
  fireEvent.change(form.getByLabelText("当前密码"), { target: { value: "wrong-old-pass" } });
  fireEvent.change(form.getByLabelText("新密码"), { target: { value: "new-pass-12345" } });
  fireEvent.change(form.getByLabelText("确认新密码"), { target: { value: "new-pass-12345" } });
  fireEvent.click(submit);

  await waitFor(() => expect(client.changePassword).toHaveBeenCalledWith("wrong-old-pass", "new-pass-12345"));
  expect(submit).toHaveClass("ant-btn-loading");
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  });

  await waitFor(() => expect(screen.getByRole("button", { name: "用户中心" })).toHaveAttribute("data-user-center-open", "false"));
});
