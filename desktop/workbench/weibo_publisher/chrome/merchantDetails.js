// 在官网标签内只读请求由编号确定的同源详情，不读取账号信息或执行返回的页面脚本。
export async function readDetails(expected, rows) {
  if (location.href !== expected || location.origin !== "https://kejinlianmeng.com") return { error: "login" };
  const items = [];
  for (const row of rows) {
    if (!/^\d{4,18}$/.test(row.goods)) continue;
    const url = location.origin + "/account/recycle_warehouse/kr_detail/" + row.goods;
    try {
      const response = await fetch(url, { redirect: "manual", mode: "same-origin", signal: AbortSignal.timeout(9000) });
      if (response.type === "opaqueredirect" || [401, 403].includes(response.status)) return { error: "login" };
      if (!response.ok || response.url !== url || !response.headers.get("content-type")?.includes("text/html")) continue;
      const template = document.createElement("template");
      template.innerHTML = await response.text();
      const doc = template.content;
      if (doc.querySelector(".Login__protocol,form input[type=password]")) return { error: "login" };
      const fields = [...doc.querySelectorAll("table tr")].filter(tr => tr.cells.length === 2 && !tr.querySelector("table"));
      const field = re => fields.find(tr => re.test(tr.cells[0].textContent.replace(/[\s：:()（）/]/g, "")))?.cells[1];
      const value = re => field(re)?.textContent.trim() || "";
      const id = value(/^(商品|货源)(编号|ID|编码)$/i);
      const camp = value(/^(王者)?营地(数字)?ID$/i);
      if ((id && id !== row.goods) || (camp && row.camp && camp !== row.camp)) continue;
      const status = value(/^(商品|账号|上架|销售|库存)?状态$/);
      if (status && !/^(在售中?|已上架|上架中?|出售中|销售中|可提号|可交易|正常在售)$/.test(status)) continue;
      if (/^\d{4,18}$/.test(camp)) row.camp = camp;
      const time = value(/^(商品|账号|货源)?(最近|最新|最后|本次)?上架(时间|日期)$/);
      if (/^[0-9年月日时分秒T\s\-/:.]{1,48}$/.test(time)) row.listedAt = time;
      const title = value(/^(商品|账号)(描述|标题|简介)$/) || row.title;
      if (!title || title === "详情") continue;
      row.title = title.slice(0, 5000);
      const area = field(/^游戏截图$/);
      if (!area) continue;
      const urls = [...new Set([...area.querySelectorAll("img[src]")].map(img =>
        new URL(img.getAttribute("src"), url).href))];
      if (urls.length && urls.length <= 100) items.push({ row, urls });
    } catch { /* 详情不完整时不覆盖历史资料。 */ }
  }
  return { items };
}
