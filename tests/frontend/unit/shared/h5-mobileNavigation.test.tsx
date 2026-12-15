import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { H5NavLink } from "@h5/shared/ui/H5Menu";
import { H5DrilldownPage, H5PageHeader, H5TopbarContext } from "@h5/shared/ui/H5Navigation";
import { useH5ListParent } from "@h5/shared/ui/useH5ListNavigation";
import { useH5ListNavigation } from "@h5/shared/ui/useH5ListNavigation";

/** 探针：显示当前 pathname 与父页 state，验证钻取导航与返回语义。 */
function LocationProbe() {
  const location = useLocation();
  return (
    <span data-testid="probe">
      {location.pathname}|{String(location.state?.h5Parent ?? "")}
    </span>
  );
}

function ListNavHarness({ detailPath }: { detailPath?: string }) {
  const go = useH5ListNavigation(detailPath);
  return (
    <button type="button" data-testid="go" onClick={() => go("/detail")}>
      去详情
    </button>
  );
}

describe("H5 移动端钻取导航", () => {
  it("共享详情页只把标题和返回键放进顶栏，操作留在正文，直达返回保留筛选", async () => {
    const topbar = document.createElement("div");
    function Detail() {
      const parent = useH5ListParent("/list");
      return <H5DrilldownPage title="详情" parent={parent} parentLabel="列表" action={<button>编辑</button>}>
        详情正文
      </H5DrilldownPage>;
    }
    function List() {
      return <span>{useLocation().search}</span>;
    }
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={["/detail?status=open"]}>
      <H5TopbarContext.Provider value={topbar}>
        <Routes>
          <Route path="/detail" element={<Detail />} />
          <Route path="/list" element={<List />} />
        </Routes>
      </H5TopbarContext.Provider>
    </MemoryRouter>);
    expect(topbar.querySelector("h2")).toHaveTextContent("详情");
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getByRole("button", { name: "编辑" })).toBeVisible();
    await user.click(topbar.querySelector("button")!);
    expect(screen.getByText("?status=open")).toBeVisible();
    expect(topbar).toBeEmptyDOMElement();
  });

  it("H5NavLink 点击导航到目标并携带父页 state", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/list"]}>
        <div>
          <Routes>
            <Route path="/list" element={<H5NavLink code="new-section" to="/detail">详情</H5NavLink>} />
            <Route path="/detail" element={<div data-testid="detail-page">详情页</div>} />
          </Routes>
          <LocationProbe />
        </div>
      </MemoryRouter>,
    );

    const link = screen.getByRole("link", { name: "详情" });
    expect(link.querySelectorAll("svg")).toHaveLength(2);
    expect(link.querySelectorAll(".anticon-right")).toHaveLength(1);
    expect(link.querySelector(".anticon-right")).toHaveAttribute("aria-hidden", "true");
    await user.click(link);
    expect(screen.getByTestId("detail-page")).toBeInTheDocument();
    expect(screen.getByTestId("probe")).toHaveTextContent("/detail|/list");
  });

  it("从父页钻取进入子页时，返回按钮回退浏览器历史", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter
        initialEntries={[{ pathname: "/parent" }, { pathname: "/child", state: { h5Parent: "/parent" } }]}
      >
        <div>
          <Routes>
            <Route path="/parent" element={<div data-testid="parent-page">父页</div>} />
            <Route
              path="/child"
              element={<H5PageHeader title="子页" parent="/parent" parentLabel="父页" />}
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
              element={<H5PageHeader title="子页" parent="/parent" parentLabel="父页" />}
            />
          </Routes>
          <LocationProbe />
        </div>
      </MemoryRouter>,
    );

    await user.click(screen.getByLabelText("返回父页"));
    expect(screen.getByTestId("parent-page")).toBeInTheDocument();
  });

  it("H5PageHeader 渲染标题、返回按钮与自定义 action", () => {
    render(
      <MemoryRouter initialEntries={["/child"]}>
        <H5PageHeader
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

  it("useH5ListNavigation 导航到详情并记录父页路径", async () => {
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
