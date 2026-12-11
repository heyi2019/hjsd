import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { WechatLeadRulesSettings } from "@/settings/ai_acquisition/WechatLeadRulesSettings";
import { wechatApi } from "@/shared/api/wechat.api";

vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { leadRules: vi.fn() } }));
vi.mock("@/shared/state/session", () => ({ useSession: () => ({ can: () => true }) }));

it("分类规则说明通过问号查看", async () => {
  vi.mocked(wechatApi.leadRules).mockResolvedValue({ revision: "1", business_types: [] } as never);
  render(<WechatLeadRulesSettings />);
  expect(screen.queryByText(/编码以大写英文字母开头/)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "获客分类规则说明" }));
  expect(await screen.findByText(/编码以大写英文字母开头/)).toBeVisible();
});
