// 使用同一套表单、队列控制器和预览对话框，切换页签时保留输入和图片。
const $ = id => document.getElementById(id);
export function mountWorkspace(panel) {
  const fragment = $("workspace").content;
  const from = id => panel.getElementById(id) || fragment.getElementById(id);
  const slot = id => fragment.getElementById(id);
  const header = fragment.querySelector("header");
  header.append(panel.querySelector("header a"));
  slot("settings").querySelector(".bar").append(from("version"));
  header.after(from("notice"));
  slot("capture").append(panel.querySelector(".merchant"));
  const records = slot("records").querySelector(".bar");
  records.append(from("export"));
  records.after(from("editTools").closest("details"));
  const prefs = slot("preferences");
  const quota = from("usage").nextElementSibling;
  prefs.before(from("limits"), quota);
  prefs.append(from("autoMerge").closest("label"), from("key").closest("details"));
  slot("queue").append(from("jobs").closest("section"));
  slot("queue").querySelector("h2").textContent = "待处理任务";
  slot("editorActions").before(from("draft"));
  slot("editorActions").append(from("add"));
  fragment.append(from("viewer"));
  document.body.replaceChildren(fragment);
  $("notice").textContent = "";
  $("price").parentElement.firstChild.data = "微博售价（元）";
  $("code").parentElement.firstChild.data = "我方编码";
  $("goods").parentElement.firstChild.data = "商品编号（关联 ID）";
  const buttons = [...$("tabs").children];
  for (const [i, tab] of buttons.entries()) {
    const id = tab.getAttribute("aria-controls");
    tab.id = "tab-" + id;
    $(id).setAttribute("aria-labelledby", tab.id);
    tab.onclick = () => showTab(id);
    tab.onkeydown = event => {
      const index = { ArrowRight: (i+1)%buttons.length, ArrowLeft: (i+buttons.length-1)%buttons.length,
        Home: 0, End: buttons.length-1 }[event.key];
      if (index === undefined) return;
      event.preventDefault();
      buttons[index].focus();
      buttons[index].click();
    };
  }
  showTab("capture");
}

export function showTab(id, notify=true) {
  for (const tab of $("tabs").children) {
    const panel = $(tab.getAttribute("aria-controls"));
    panel.hidden = panel.id !== id;
    tab.setAttribute("aria-selected", String(!panel.hidden));
    tab.tabIndex = panel.hidden ? -1 : 0;
  }
  if (id === "products" && !$("editor").hidden) $("editorActions").before($("targetTools"));
  else $("merchantTools").parentElement.before($("targetTools"));
  document.querySelector("main").scrollTop = 0;
  if (notify && $("tabs").hidden && window !== parent)
    parent.postMessage({type:"yyx:weibo:section-changed",section:id,token:location.hash.slice(1)},location.ancestorOrigins[0]);
}
