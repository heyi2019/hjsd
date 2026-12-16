import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { BusinessRegistrationModal } from "@/shared/ui/modals/BusinessRegistrationModal";

// 无动画桩不触发入场完成事件，在真实弹窗渲染后模拟 rc-dialog 的初始焦点与回调。
const dialog = vi.hoisted(() => ({ afterOpenChange: undefined as ((visible: boolean) => void) | undefined }));
vi.mock("antd", async (importOriginal) => {
  const antd = await importOriginal<typeof import("antd")>();
  return {
    ...antd,
    Modal: (props: import("antd").ModalProps) => {
      dialog.afterOpenChange = props.afterOpenChange;
      return <antd.Modal {...props} />;
    },
  };
});

function finishOpening() {
  const sentinel = screen.getByRole("dialog").firstElementChild as HTMLElement;
  sentinel.focus();
  dialog.afterOpenChange?.(true);
  return sentinel;
}

describe("BusinessRegistrationModal", () => {
  it("一次调用组合标准弹窗和注册表", () => {
    renderLight(
      <BusinessRegistrationModal
        open
        title="新建客户"
        fieldCount={3}
        onCancel={() => undefined}
        formProps={{ scope: "CUSTOMER" }}
      >
        <div>客户字段</div>
      </BusinessRegistrationModal>,
      { user: "admin" },
    );

    expect(screen.getByText("新建客户")).toBeInTheDocument();
    expect(document.querySelector(".business-registration-modal .business-registration-form")).toHaveAttribute("data-form-scope", "CUSTOMER");
    expect(document.querySelector(".business-form-layout-1x5")).toBeInTheDocument();
  });

  it("PC 打开时跳过不可编辑字段并聚焦可用的下拉框", () => {
    renderLight(
      <BusinessRegistrationModal open title="新增占用">
        <div hidden><input /></div>
        <input disabled />
        <input readOnly />
        <input tabIndex={-1} />
        <input role="combobox" aria-label="资金账户" readOnly />
        <input aria-label="金额" />
      </BusinessRegistrationModal>,
      { user: "admin" },
    );
    finishOpening();
    expect(screen.getByRole("combobox")).toHaveFocus();
  });

  it("H5 打开登记表单时不主动聚焦输入框", () => {
    const media = vi.spyOn(window, "matchMedia").mockImplementation(() => ({
      matches: true, media: "", onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    try {
      renderLight(
        <BusinessRegistrationModal open title="新建客户">
          <input aria-label="客户名称" />
        </BusinessRegistrationModal>,
        { user: "admin" },
      );
      const field = screen.getByRole("textbox");
      expect(finishOpening()).toHaveFocus();
      expect(field).not.toHaveFocus();
    } finally {
      media.mockRestore();
    }
  });
});
