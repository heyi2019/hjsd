import { useH5PressFeedback } from "@h5/shared/hooks/useH5PressFeedback";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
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
              element={<H5PageHeader title="子页" parent="/parent" parentLabel="父页" action={<button type="button">操作</button>} />}
            />
          </Routes>
          <LocationProbe />
        </div>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("probe")).toHaveTextContent("/child|/parent");
    expect(screen.getByText("子页")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "操作" })).toBeInTheDocument();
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

it("H5 设置菜单仅观察业务字典，按下审计入口时再预载审计面板", () => {
  const observe = vi.fn();
  const audit = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    observe = observe;
    disconnect() {}
  });
  try {
    render(<MemoryRouter initialEntries={["/settings"]}>
      <H5NavLink code="business-dictionary" to="/settings/business-dictionary" preload={vi.fn()}>字典</H5NavLink>
      <H5NavLink code="audit" to="/settings/audit" preload={audit}>审计</H5NavLink>
    </MemoryRouter>);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledWith(screen.getByRole("link", { name: "字典" }));
    expect(audit).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByRole("link", { name: "审计" }));
    expect(audit).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("触屏按下立即反馈，取消、松开和失焦时清除，不接管鼠标或禁用项", () => {
  function Navigation() {
    useH5PressFeedback();
    return <>
      <button className="nav-item"><span>中心</span></button>
      <button data-press-feedback><span>通知核实</span></button>
      <div className="ant-tabs-tab ant-tabs-tab-disabled">禁用</div>
      <div className="h5-card-button--linked"><button className="h5-card-trigger">查看</button></div>
    </>;
  }
  const view = render(<Navigation />);
  const icon = screen.getByText("中心");
  const marked = () => document.querySelector("[data-touch-pressed]");
  const touch = { pointerType: "touch", isPrimary: true, button: 0, pointerId: 3 };
  fireEvent.pointerDown(icon, { ...touch, pointerType: "mouse" });
  expect(marked()).toBeNull();
  fireEvent.pointerDown(screen.getByText("禁用"), touch);
  expect(marked()).toBeNull();
  fireEvent.pointerDown(icon, touch);
  expect(marked()).toBe(icon.parentElement);
  fireEvent.pointerCancel(icon, touch);
  expect(marked()).toBeNull();
  const notify = screen.getByText("通知核实");
  fireEvent.pointerDown(notify, touch);
  expect(marked()).toBe(notify.parentElement);
  fireEvent.pointerUp(notify, touch);
  expect(marked()).toBeNull();
  const card = screen.getByText("查看");
  fireEvent.pointerDown(card, touch);
  expect(marked()).toBe(card.parentElement);
  fireEvent.pointerUp(document, touch);
  expect(marked()).toBeNull();
  fireEvent.pointerDown(icon, touch);
  fireEvent.blur(window);
  expect(marked()).toBeNull();
  view.unmount();
});
