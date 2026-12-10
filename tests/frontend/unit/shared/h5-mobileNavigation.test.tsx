import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { MobileBackButton, MobileNavLink, MobilePageHeader } from "@h5/shared/ui/MobileNavigation";
import { useMobileListNavigation } from "@h5/shared/ui/useMobileListNavigation";

/** 探针：显示当前 pathname 与父页 state，验证钻取导航与返回语义。 */
function LocationProbe() {
  const location = useLocation();
  return (
    <span data-testid="probe">
      {location.pathname}|{String(location.state?.mobileParent ?? "")}
    </span>
  );
}

function ListNavHarness({ detailPath }: { detailPath?: string }) {
  const go = useMobileListNavigation(detailPath);
  return (
    <button type="button" data-testid="go" onClick={() => go("/detail")}>
      去详情
    </button>
  );
}

describe("H5 移动端钻取导航", () => {
  it("MobileNavLink 点击导航到目标并携带父页 state", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/list"]}>
        <div>
          <Routes>
            <Route path="/list" element={<MobileNavLink to="/detail">详情</MobileNavLink>} />
            <Route path="/detail" element={<div data-testid="detail-page">详情页</div>} />
          </Routes>
          <LocationProbe />
        </div>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("link", { name: /详情/ }));
    expect(screen.getByTestId("detail-page")).toBeInTheDocument();
    expect(screen.getByTestId("probe")).toHaveTextContent("/detail|/list");
  });

  it("从父页钻取进入子页时，返回按钮回退浏览器历史", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter
        initialEntries={[{ pathname: "/parent" }, { pathname: "/child", state: { mobileParent: "/parent" } }]}
      >
        <div>
          <Routes>
            <Route path="/parent" element={<div data-testid="parent-page">父页</div>} />
            <Route
              path="/child"
              element={<MobilePageHeader title="子页" parent="/parent" parentLabel="父页" />}
            />
          </Routes>
          <LocationProbe />
        </div>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("probe")).toHaveTextContent("/child|/parent");
    await user.click(screen.getByLabelText("返回父页"));
    expect(screen.getByTestId("parent-page")).toBeInTheDocument();
    expect(screen.getByTestId("probe")).toHaveTextContent("/parent|");
  });

  it("直接打开子页（无父页 state）时，返回按钮跳转父页", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/child"]}>
        <div>
          <Routes>
            <Route path="/parent" element={<div data-testid="parent-page">父页</div>} />
            <Route
              path="/child"
              element={<MobilePageHeader title="子页" parent="/parent" parentLabel="父页" />}
            />
          </Routes>
          <LocationProbe />
        </div>
      </MemoryRouter>,
    );

    await user.click(screen.getByLabelText("返回父页"));
    expect(screen.getByTestId("parent-page")).toBeInTheDocument();
  });

  it("MobilePageHeader 渲染标题、返回按钮与自定义 action", () => {
    render(
      <MemoryRouter initialEntries={["/child"]}>
        <MobilePageHeader
          title="子页标题"
          parent="/parent"
          parentLabel="父页"
          action={<button type="button" data-testid="action">操作</button>}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("子页标题")).toBeInTheDocument();
    expect(screen.getByLabelText("返回父页")).toBeInTheDocument();
    expect(screen.getByTestId("action")).toBeInTheDocument();
  });

  it("useMobileListNavigation 导航到详情并记录父页路径", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/list?x=1"]}>
        <div>
          <Routes>
            <Route path="/list" element={<ListNavHarness />} />
            <Route path="/detail" element={<div data-testid="detail-page">详情页</div>} />
          </Routes>
          <LocationProbe />
        </div>
      </MemoryRouter>,
    );

    await user.click(screen.getByTestId("go"));
    expect(screen.getByTestId("detail-page")).toBeInTheDocument();
    expect(screen.getByTestId("probe")).toHaveTextContent("/detail|/list?x=1");
  });
});
