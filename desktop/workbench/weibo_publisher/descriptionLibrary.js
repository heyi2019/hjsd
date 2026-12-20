const keywords = ["稀有英雄","典藏","珍品无双","无双","珍品传说","珍宝阁","传说","满皮","英雄","皮肤","金标","天幕","回城","灵宝","限定","QQ","微信","库存","售价","贵族"];

// 通过 activeTab 同步 ERP 的「AI描述 → 学习库」。仅返回白名单里的样式和特征。
export async function readLibrary(words) {
  function extract(input) {
    let text = input.replace(/无双V10|v\d+/ig,"贵族").replaceAll("荣耀水晶","典藏").replaceAll("珍传","珍品传说")
      .replaceAll("🈵","满").replaceAll("💰","售价").replaceAll("🍎q","QQ").replaceAll("安q","QQ");
    return words.filter(word=>{
      if (!text.includes(word)) return false;
      text=text.replaceAll(word,"");
      return true;
    });
  }
  const route = location.href;
  if (!/^#\/workbench\/artwork\/describe\/samples\/?(?:\?|$)/.test(location.hash)) return null;
  let root = document.querySelector(".art-page");
  const totalText = () => [...(root?.querySelectorAll(".ant-card-head-title") || [])]
    .map(x=>x.textContent.trim().match(/^训练样本\s*·\s*(\d+)$/)).find(Boolean)?.[1];
  for (let retry=0;retry<50 && (!totalText() || (totalText()==="0" && !root?.textContent.includes("暂无样本")));retry++) {
    await new Promise(done=>setTimeout(done,100));
    root = document.querySelector(".art-page");
  }
  const count = Number(totalText());
  const failed = {error:"学习库未加载完整。请在 ERP 刷新学习库，等第一页加载完成后再点插件。"};
  if (location.href!==route || !Number.isSafeInteger(count) || (!count && !root.textContent.includes("暂无样本"))) return failed;
  const pager = () => root.querySelector('[aria-label="训练样本分页"]');
  const samples = [];
  const seen = new Set();
  for (let page=1; seen.size<count; page++) {
    let rows;
    for (let retry=0;retry<80;retry++) {
      if (location.href!==route || !root.isConnected) return failed;
      const active = Number(pager()?.querySelector(".ant-pagination-item-active")?.textContent || 1);
      const items = [...root.querySelectorAll("article.art-training-row")];
      if (active===page && items.length && !seen.has(items[0].querySelector("summary")?.textContent.match(/^#(\d+)/)?.[1])) {
        rows = items;
        break;
      }
      if (page===1 && active!==1) return failed;
      await new Promise(done=>setTimeout(done,100));
    }
    if (!rows || Number(totalText())!==count || root.querySelector(".ant-alert-error")) return failed;
    for (const row of rows) {
      const summary = row.querySelector("summary")?.textContent || "";
      const id = summary.match(/^#(\d+)/)?.[1];
      if (!id || seen.has(id) || !/已启用|已停用/.test(summary)) return failed;
      seen.add(id);
      if (summary.includes("已停用")) continue;
      const [source,target] = [...row.querySelectorAll(".art-training-pair p")].map(p=>p.textContent.trim());
      if (!source || !target) return failed;
      // 原文和成稿只在当前页面解析，不跨页面传递。
      const features = extract(source);
      const rules = [];
      for (const line of target.split(/\r?\n/)) {
        const m = line.trim().match(/^([✨💎👑⚔🌟🎁💖🎀📌⭐🔥💫🌸✅🔹🔸💕💗🏆🎉🌈💥❤️]{0,4})\s*(.*)$/u);
        if (!m || /^(?:💰|营地|编号)/.test(m[2])) continue;
        const title = m[2].match(/^【?(稀有英雄|荣耀典藏|典藏|珍品无双|无双|珍品传说|珍宝阁|传说|装扮|英雄|配置|基本|其他)(?=】|[（(:：\d])/);
        const key = title ? title[1].replace("荣耀典藏","典藏") :
          /图中可见|\d+款|\d+(?:水|典藏|无双|珍传|传说)/.test(m[2]) ? "配置" :
          /满皮|缺|差|金标/.test(m[2]) ? "英雄" : /天幕|回城|灵宝|按键|小兵/.test(m[2]) ? "装扮" :
          /苹果|安卓|QQ|微信|[vV]\d|\d+皮/.test(m[2]) ? "基本" : "";
        if (!key || rules.some(r=>r.key===key)) continue;
        const body = m[2].split(/[:：]/).pop();
        const freq = sep=>body.split(sep).length-1;
        const sep = ["、","，"," / "," · ","｜"].sort((a,b)=>freq(b)-freq(a))[0];
        rules.push({key,mark:m[1],sep:freq(sep)?sep:""});
      }
      if (!rules.length) return failed;
      samples.push({id,features:[...new Set(features)],rules});
    }
    if (seen.size===count) break;
    const next = pager()?.querySelector(".ant-pagination-next:not(.ant-pagination-disabled) button:not(:disabled)");
    if (!next || seen.size>count) return failed;
    next.click();
  }
  return {samples};
}

export async function syncLibrary(tabId) {
  const [entry] = await chrome.scripting.executeScript({target:{tabId},func:readLibrary,args:[keywords]});
  const data = entry?.result;
  if (!data?.samples) throw new Error(data?.error || "未读到学习库，请在 AI 描述的学习库页重试。");
  await chrome.storage.local.set({descriptionLibrary:{samples:data.samples,updated:Date.now()}});
}

export function matchLayout(facts, keys, samples) {
  let text = facts.replace(/无双V10|v\d+/ig,"贵族").replaceAll("荣耀水晶","典藏").replaceAll("珍传","珍品传说")
    .replaceAll("🈵","满").replaceAll("💰","售价").replaceAll("🍎q","QQ").replaceAll("安q","QQ");
  const features = keywords.filter(word=>{
    if (!text.includes(word)) return false;
    text=text.replaceAll(word,"");
    return true;
  });
  let best = 0, selected;
  for (const sample of samples) {
    if (!sample.rules.some(r=>keys.includes(r.key))) continue;
    const union = new Set([...features,...sample.features]);
    const score = features.filter(f=>sample.features.includes(f)).length/union.size;
    if (score>best) {best=score;selected=sample;}
  }
  return selected;
}
