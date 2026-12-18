// 跨来源 iframe 中浏览器会忽略 window.confirm。确认始终在助手内完成，由调用方持有队列锁。
export async function confirmAction(message, label, {danger=false} = {}) {
  if (window === window.top) return window.confirm(message);

  const dialog = document.createElement("dialog");
  dialog.className = "confirmation";
  dialog.setAttribute("aria-labelledby","confirmation-title");
  dialog.setAttribute("aria-describedby","confirmation-message");
  const title = document.createElement("h2");
  title.id = "confirmation-title";
  title.textContent = "请确认操作";
  const body = document.createElement("div");
  body.id = "confirmation-message";
  body.textContent = message;
  const actions = document.createElement("div");
  actions.className = "actions";
  const cancel = document.createElement("button");
  cancel.textContent = "取消";
  cancel.onclick = () => dialog.close();
  const accept = document.createElement("button");
  accept.textContent = label;
  accept.className = danger ? "primary danger" : "primary";
  accept.onclick = () => dialog.close("confirmed");
  actions.append(cancel,accept);
  dialog.append(title,body,actions);
  document.body.append(dialog);
  try {
    dialog.showModal();
    cancel.focus();
    await new Promise(resolve => dialog.addEventListener("close",resolve,{once:true}));
    return dialog.returnValue === "confirmed";
  } finally {
    dialog.remove();
  }
}
