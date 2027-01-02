import { Form } from "antd";
import userEvent from "@testing-library/user-event";
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";

// 会话里 role 与 username 是两个不同的值：role 是系统角色（operator），
// username 才是 users 表里的人（xiaoxuan）。这正是生产环境的形态，
// 也是「拿角色去比用户名」这个缺陷在 dev 态（两者同为 "admin"）看不出来的原因。
const session = { role: "operator", username: "xiaoxuan" };
vi.mock("@/shared/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/state/session")>()),
  useSession: () => session,
}));
vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  currentUser: vi.fn(),
}));

import * as client from "@/shared/api/client";
import { employeesApi } from "@/shared/api/org.api";
import { ResponsibleEmployeeSelect } from "@/shared/forms/ResponsibleEmployeeSelect";
import { FieldConfigContext } from "@/shared/forms/configurable-field/context";

const employees = [
  { id: 3, username: "operator", display_name: "业务员", is_active: true },
  { id: 5, username: "xiaoxuan", display_name: "小轩", is_active: true },
];

function Harness() {
  const [form] = Form.useForm();
  return (
    <Form form={form} initialValues={{ owners: undefined }}>
      <ResponsibleEmployeeSelect name="owners" label="交付操作人" employees={employees} />
    </Form>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(employeesApi, "list").mockResolvedValue(employees);
  // 让 /auth/me 这条兜底路径失效：本用例只验证「按 username 匹配」这一条，
  // 若它挂了，默认值必须由 username 命中，而不是被异步接口掩盖。
  vi.mocked(client.currentUser).mockRejectedValue(new Error("no session"));
});

describe("ResponsibleEmployeeSelect：按人匹配用 username，不用角色", () => {
  it("新建时已知当前员工，首次挂载即可取值，无需再写表单", () => {
    const write = vi.fn();
    function CreateForm() {
      const [form] = Form.useForm();
      form.setFieldValue = write;
      return <Form form={form}>
        <ResponsibleEmployeeSelect initializeOnCreate name="owners" label="操作人" employees={employees} />
      </Form>;
    }
    renderLight(<CreateForm />);
    expect(screen.getByLabelText("操作人").closest(".ant-select")).toHaveTextContent("小轩");
    expect(write).not.toHaveBeenCalled();
  });

  it("操作人字段停用时不显示输入或自动提交操作人", async () => {
    const submit = vi.fn();
    renderLight(<FieldConfigContext.Provider value={{ owners: { field_key: "owners", label: "交付操作人", is_active: false } as never }}><Form onFinish={submit}>
      <ResponsibleEmployeeSelect initializeOnCreate name="owners" label="交付操作人" employees={employees} /><button type="submit">保存</button>
    </Form></FieldConfigContext.Provider>);
    await waitFor(() => expect(screen.queryByLabelText("交付操作人")).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({}));
  });

  it("可以按员工姓名模糊检索操作人", async () => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<Harness />);

    const select = screen.getByLabelText("交付操作人");
    await waitFor(() => expect(select.closest(".ant-select")?.textContent).toContain("小轩"));
    expect(select.closest(".ant-select")?.textContent).not.toContain("业务员");
    expect(screen.getByText("交付操作人").closest("label")).toHaveClass("ant-form-item-required");
    await ui.click(select);

    const searchInput = document.querySelector<HTMLInputElement>(".ant-select-selection-search-input");
    expect(searchInput).not.toBeNull();
    await ui.type(searchInput!, "业务员");

    expect(screen.getByRole("option", { name: "业务员" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "小轩" })).not.toBeInTheDocument();
  });

});
