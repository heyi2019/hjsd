// 只从本机档案选取允许共享的字段，服务端结果只保留在当前 ERP 页的内存中。
function fields(row, names) {
  const result = {};
  for (const name of names) {
    const value = row[name];
    if (typeof value === "string" && value && value.length <= 256 &&
        !/\0|:\/\/|\/\/[a-z0-9]|www\.|(?:data|blob|javascript|mailto):/i.test(value))
      result[name] = value;
  }
  return result;
}

function prices(row, names) {
  const result = {};
  for (const name of names) {
    const value = row[name];
    if (typeof value === "string" && /^\d{1,9}(\.\d{1,2})?$/.test(value) && /[1-9]/.test(value))
      result[name] = value;
  }
  return result;
}

const stamp = row => row?.syncedAt || row?.capturedAt || 0;
function pendingItems({collected=[], products=[]}, remote) {
  const items = new Map();
  for (const row of collected) {
    const {goods} = row;
    if (!/^\d{1,18}$/.test(goods)) continue;
    const previous = remote.get(goods)?.capture;
    if (previous && stamp(row) <= previous.syncedAt) continue;
    const capture = {
      syncedAt:stamp(row),
      ...fields(row,["game","camp","listedAt","shelfStatus","syncIssue"]),
      ...prices(row,["original","display"]),
    };
    if (row.capturedAt) capture.capturedAt = row.capturedAt;
    if (row.priceUpdatedAt) capture.priceUpdatedAt = row.priceUpdatedAt;
    if (row.warehouse && row.discounted) Object.assign(capture,prices(row,["cost"]));
    items.set(goods,{goods,capture});
  }
  for (const row of products) {
    const {goods} = row;
    if (!/^\d{1,18}$/.test(goods)) continue;
    const updatedAt = row.updatedAt || 0;
    const previous = remote.get(goods)?.product;
    if (previous && updatedAt <= previous.updatedAt) continue;
    const product = {
      updatedAt,
      ...fields(row,["code","peerCode","camp","system","peer","crab","platform"]),
      ...prices(row,["floorPrice","privatePrice","price"]),
    };
    if (typeof row.floorPriceAuto === "boolean") product.floorPriceAuto = row.floorPriceAuto;
    items.set(goods,{...items.get(goods),goods,product});
  }
  return [...items.values()];
}

// API 省略空字段。新版快照应清掉上次的价格和同行信息，仅保留本机图片、文案及版本校验字段。
function replaceMetadata(local, remote, names) {
  const result = {...local};
  for (const key of names) delete result[key];
  return {...result,...remote};
}

function catalog(remote, collected, products) {
  const captures = new Map(collected.map(row=>[row.goods,{...row,priceAlert:undefined}]));
  const archives = new Map(products.map(row=>[row.goods,row]));
  const local = new Set([...captures.keys(),...archives.keys()]);
  for (const {goods,capture,product,priceAlert} of remote.values()) {
    const current = captures.get(goods);
    if (capture && (!current || capture.syncedAt > stamp(current))) {
      const data = replaceMetadata(current,capture,["original","cost","display","game","camp","listedAt",
        "shelfStatus","syncIssue","capturedAt","syncedAt","priceUpdatedAt"]);
      captures.set(goods,{...data,goods,discounted:!!capture.cost,warehouse:true,sharedOnly:!local.has(goods),
        remoteCapture:!current});
    }
    if (captures.has(goods)) {
      const visible = captures.get(goods);
      visible.priceAlert = priceAlert;
      if (capture?.priceUpdatedAt && capture.syncedAt >= stamp(visible)) visible.priceUpdatedAt = capture.priceUpdatedAt;
    }
    const saved = archives.get(goods);
    if (product && (!saved || product.updatedAt > (saved.updatedAt || 0))) {
      const data = replaceMetadata(saved,product,["code","peerCode","camp","system","peer","crab",
        "platform","floorPrice","floorPriceAuto","privatePrice","price","updatedAt"]);
      archives.set(goods,{...data,goods,sharedOnly:!local.has(goods),remoteArchive:!saved});
    }
  }
  return {collected:[...captures.values()],products:[...archives.values()]};
}

function requests(port) {
  let sequence = 0;
  const pending = new Map();
  port.onmessage = ({data}) => {
    const request = pending.get(data?.id);
    if (!request) return;
    pending.delete(data.id);
    clearTimeout(request.timer);
    if (data.error) request.reject(new Error(data.error));
    else request.resolve(data.result);
  };
  return (method, values={}) => new Promise((resolve,reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("ERP 连接超时，请刷新页面。"));
    },30000);
    pending.set(id,{resolve,reject,timer});
    port.postMessage({id,method,...values});
  });
}

export function bindSharedProducts(port, repaint) {
  const request = requests(port);
  const state = document.getElementById("productSharedState");
  const retry = document.getElementById("retrySharedProducts");
  let remote = new Map();
  let sequence = Promise.resolve();
  let timer;
  let loaded = false;
  let lastChecked = 0;
  let checking;
  function version(goods) {
    const row = remote.get(goods);
    return row && JSON.stringify([row.product?.updatedAt,row.capture?.syncedAt]);
  }
  function serial(operation) {
    const pending = sequence.then(operation);
    sequence = pending.catch(error=>{
      state.textContent = error.message;
      retry.hidden = false;
    });
    return pending;
  }
  function refresh(full=true) {
    clearTimeout(timer);
    return serial(async () => {
      retry.hidden = true;
      state.textContent = "正在同步 ERP 商品…";
      if (full || !loaded) {
        lastChecked = 0;
        const {items} = await request("list");
        remote = new Map(items.map(row=>[row.goods,row]));
        loaded = true;
      }
      const changes = pendingItems(await chrome.storage.local.get(["collected","products"]),remote);
      for (let i=0; i<changes.length; i+=100) {
        const {items} = await request("sync",{items:changes.slice(i,i+100)});
        for (const row of items) remote.set(row.goods,row);
      }
      if (full) lastChecked = Date.now();
      await repaint();
      state.textContent = "ERP 已同步 · 已读仅对当前账号生效";
    });
  }
  const reload = () => refresh().catch(()=>{});
  retry.onclick = reload;
  document.getElementById("tab-products").addEventListener("click",reload);
  document.addEventListener("visibilitychange",()=>{ if (!document.hidden) reload(); });
  setInterval(()=>{ if (!document.hidden && !document.getElementById("products").hidden) reload(); },30000);
  reload();
  return {
    changed() {
      clearTimeout(timer);
      timer = setTimeout(()=>refresh(false).catch(()=>{}),200);
    },
    catalog:(collected,products)=>catalog(remote,collected,products),
    async capture(goods) {
      // 逐条发布和预约都在执行前核对，共用同一次批量读取。
      if (!lastChecked || Date.now()-lastChecked>1000) {
        checking ??= refresh().finally(()=>{ checking = undefined; });
        await checking;
      }
      return remote.get(goods)?.capture;
    },
    async open(goods) {
      await refresh();
      return version(goods);
    },
    async check(goods,expected) {
      await refresh();
      if (version(goods)!==expected)
        throw new Error("共享商品已更新，请保留需要的草稿，返回商品列表重新核对后再保存或入队。");
    },
    read(goods,alertId) {
      return serial(async () => {
        const row = await request("read",{goods,alertId});
        remote.set(goods,row);
        await repaint();
      }).catch(error=>{
        reload();
        throw error;
      });
    },
  };
}
