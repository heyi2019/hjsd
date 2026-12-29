import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { IdentityCodeForm } from "@/shared/ui/IdentityCodeForm";

it("邀请码必填，回车提交表单，验证中禁用并将错误关联到输入框", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  const form = (pending: boolean, error?: string) => (
    <IdentityCodeForm pending={pending} label="邀请码" placeholder="输入邀请码" error={error} submitLabel="进入"
      onSubmit={event => {
        event.preventDefault();
        submit(new FormData(event.currentTarget).get("code"));
      }}>
      <h2>体验</h2>
    </IdentityCodeForm>
  );
  const { rerender } = render(form(false));
  const code = screen.getByRole("textbox", { name: "邀请码" });
  await user.click(screen.getByRole("button"));
  expect(submit).not.toHaveBeenCalled();
  await user.type(code, "AB12{Enter}");
  expect(submit).toHaveBeenCalledWith("AB12");
  rerender(form(true));
  expect(screen.getByRole("button")).toBeDisabled();
  await user.keyboard("{Enter}");
  expect(submit).toHaveBeenCalledTimes(1);
  rerender(form(false, "邀请码无效"));
  expect(code).toHaveAccessibleDescription("邀请码无效");
  expect(code).toHaveAttribute("aria-invalid", "true");
  expect(code).toHaveValue("AB12");
});
