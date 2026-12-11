import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { CollectorAuthorizePage } from "@/settings/auth/CollectorAuthorizePage";
import { wechatApi } from "@/shared/api/wechat.api";

vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { issueCollectorGrant: vi.fn() } }));
vi.mock("@/shared/state/session", () => ({ useSession: () => ({ username: "alice", can: () => true }) }));
vi.mock("@/shared/ui/PermissionButton", () => ({ PermissionButton: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => <button onClick={onClick}>{children}</button> }));

it("经用户确认后仅向本机回传一次性授权码", async () => {
  vi.mocked(wechatApi.issueCollectorGrant).mockResolvedValue({ code: "temporary-code" });
  const redirect = vi.fn(); const challenge = "a".repeat(43); const state = "b".repeat(43);
  render(<MemoryRouter initialEntries={[`/collector/authorize?port=34567&challenge=${challenge}&state=${state}`]}><CollectorAuthorizePage onRedirect={redirect} /></MemoryRouter>);
  expect(screen.getByText(/alice/)).toBeInTheDocument();
  expect(wechatApi.issueCollectorGrant).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认连接采集助手" }));
  await waitFor(() => expect(wechatApi.issueCollectorGrant).toHaveBeenCalledWith(challenge));
  await waitFor(() => expect(redirect).toHaveBeenCalledWith(`http://127.0.0.1:34567/callback?code=temporary-code&state=${state}`));
});

it("拒绝无效的回传端口和验证信息", () => {
  render(<MemoryRouter initialEntries={["/collector/authorize?port=80&challenge=invalid&state=invalid"]}><CollectorAuthorizePage onRedirect={vi.fn()} /></MemoryRouter>);
  expect(screen.getByText(/授权请求无效/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "确认连接采集助手" })).not.toBeInTheDocument();
});
