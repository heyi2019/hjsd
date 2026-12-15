import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "@/shared/lib/clipboard";

const originalCommand = Object.getOwnPropertyDescriptor(document, "execCommand");

function installCopyCommand(command: (method: string) => boolean) {
  Object.defineProperty(document, "execCommand", { configurable: true, value: command });
}

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalCommand) Object.defineProperty(document, "execCommand", originalCommand);
  else Reflect.deleteProperty(document, "execCommand");
});

describe("copyText", () => {
  it("剪贴板复制保留调用方提供的原文", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const command = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    installCopyCommand(command);

    await copyText("  第一行\n第二行  ");

    expect(writeText).toHaveBeenCalledWith("  第一行\n第二行  ");
    expect(command).not.toHaveBeenCalled();
  });

  it("剪贴板拒绝时改用选区复制并归还焦点", async () => {
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("权限被拒绝")) } });
    const command = vi.fn(() => {
      expect(document.activeElement).toBeInstanceOf(HTMLTextAreaElement);
      expect((document.activeElement as HTMLTextAreaElement).value).toBe("字段键");
      return true;
    });
    installCopyCommand(command);

    try {
      await copyText("字段键");
      expect(command).toHaveBeenCalledWith("copy");
      expect(document.activeElement).toBe(button);
      expect(document.querySelector("textarea")).toBeNull();
    } finally {
      button.remove();
    }
  });

  it("自动复制不可用时返回错误并清理临时选区", async () => {
    vi.stubGlobal("navigator", {});
    installCopyCommand(() => false);
    await expect(copyText("描述")).rejects.toThrow("无法访问剪贴板");
    expect(document.querySelector("textarea")).toBeNull();
  });
});
