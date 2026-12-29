import { waitForStableLayout } from "./ux-boundaries.mjs";
import { inspectContrast } from "./ux-accessibility.mjs";

// 黑白两次填充的差分标记真实字形。前后去字取背景并核对一致性，避免把抗锯齿边缘当作前景。
// 截图仅在内存中使用。Playwright 在每张截图完成后恢复样式。
export async function measureContrast(page, scope = true) {
  await waitForStableLayout(page);
  const scan = await page.evaluateHandle(inspectContrast, scope);
  try {
    // DOM 引用留在浏览器内，避免滚动后按同名文字或变化的节点顺序错配。
    const result = await scan.evaluate(({scanned,fails,review}) => ({
      scanned, fails, review: review.map(({probe,...entry}) => entry),
    }));
    const pending = new Set(await scan.evaluate(({review}) => review.flatMap((entry,i) => entry.probe ? [i] : [])));
    const measured = new Map();
    result.pixels = {checked:0,failed:0,revealed:0};
    let target = null;
    while (pending.size) {
      const batch = await scan.evaluate(async (state,{indices,target}) => {
        if (target !== null) {
          const el = state.review[target].probe.el;
          state.restore ??= new Map();
          for (let p = el.parentElement; p; p = p.parentElement) {
            if (!state.restore.has(p) && (p === document.scrollingElement || p.scrollWidth > p.clientWidth || p.scrollHeight > p.clientHeight))
              state.restore.set(p,[p.scrollLeft,p.scrollTop]);
          }
          el.scrollIntoView({block:"center",inline:"center",behavior:"instant"});
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
        const root = document.documentElement;
        const viewportBody = getComputedStyle(root).overflow === "visible";
        return indices.flatMap(index => {
          const {el,fg,need,field,svg} = state.review[index].probe;
          if (!el.isConnected) return [];
          const range = document.createRange(), boxes = [];
          if (field) {
            const box = el.getBoundingClientRect();
            boxes.push([box.left,box.top,box.right,box.bottom]);
          } else for (const node of el.childNodes) {
            if (node.nodeType !== 3 || !node.data.trim()) continue;
            range.selectNodeContents(node);
            for (const box of range.getClientRects()) if (box.width && box.height)
              boxes.push([box.left,box.top,box.right,box.bottom]);
          }
          // 点击层可以透明，仍由目标自身的字形差分确认是否真正可读。
          const exposed = (x,y) => {
            for (const hit of document.elementsFromPoint(x,y)) {
              if (el.contains(hit) || (hit.contains(el) && (svg || getComputedStyle(el).pointerEvents === "none"))) return true;
              const css = getComputedStyle(hit);
              if (css.backgroundImage !== "none" || css.backgroundColor !== "rgba(0, 0, 0, 0)" ||
                  css.backdropFilter !== "none" || css.mixBlendMode !== "normal") return false;
            }
            return false;
          };
          if (!boxes.length || boxes.some(([l,t,r,b]) => l < 0 || t < 0 || r > innerWidth || b > innerHeight ||
              !exposed((l+r)/2,(t+b)/2))) return [];
          for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
            if (p === document.body && viewportBody) continue;
            const css = getComputedStyle(p), rect = p.getBoundingClientRect();
            if (boxes.some(([l,t,r,b]) =>
              (css.overflowX !== "visible" && (l < rect.left-1 || r > rect.right+1)) ||
              (css.overflowY !== "visible" && (t < rect.top-1 || b > rect.bottom+1)))) return [];
          }
          return [{index,boxes,fg,need}];
        });
      }, {indices:[...pending],target});
      // 一次滚动可同时露出多个目标。每个目标至多主动滚动一次。
      if (target !== null && !batch.some(item => item.index === target)) {
        result.review[target].reason += "（滚动后仍被裁切、遮挡或无法定位）";
        pending.delete(target);
      }
      if (batch.length) {
        const ratios = await measureFrame(page,batch,scan);
        for (const [i,{index,need}] of batch.entries()) {
          pending.delete(index);
          if (ratios[i] === "unstable") {
            result.review[index].reason += "（截图期间背景变化）";
            continue;
          }
          if (ratios[i] == null) {
            result.review[index].reason += "（有效字形像素不足）";
            continue;
          }
          if (target !== null) result.pixels.revealed++;
          measured.set(index,{ratio:ratios[i],need});
        }
      }
      target = pending.values().next().value;
    }
    result.review = result.review.filter((entry,index) => {
      if (!measured.has(index)) return true;
      const {ratio,need} = measured.get(index);
      result.pixels.checked++;
      if (ratio < need) {
        result.pixels.failed++;
        result.fails.push({text:entry.text,source:"pixels",ratio:Math.round(ratio*100)/100,need});
      }
      return false;
    });
    return result;
  } finally {
    await scan.evaluate(state => {
      for (const [node,[left,top]] of state.restore ?? []) node.scrollTo({left,top,behavior:"instant"});
    });
    await scan.dispose();
  }
}

async function measureFrame(page,probes,scan) {
  // 只改当前目标的文字填充。其它覆盖层及图形不参与差分，输入值始终留在页面内。
  const marker = "data-ux-probe-" + Date.now();
  await scan.evaluate(({review},{indices,marker}) => {
    for (const i of indices) review[i].probe.el.setAttribute(marker,"");
  },{indices:probes.map(p=>p.index),marker});
  try {
    return await readPixels(page,probes,"["+marker+"]");
  } finally {
    await scan.evaluate(({review},key) => {
      for (const {probe} of review) probe?.el.removeAttribute(key);
    },marker);
  }
}

async function readPixels(page,probes,selector) {
  // 模拟粗体的同色文字阴影也要移除，否则透明帧仍保留文字轮廓。
  const frames = [];
  for (const color of ["transparent","black","white","transparent"]) {
    const image = await page.screenshot({scale:"css",animations:"disabled",caret:"hide",
      style:`${selector},${selector}::placeholder { -webkit-text-fill-color:${color} !important;
        text-shadow:none !important; transition:none !important }
        ${selector}::placeholder { opacity:1 !important }
        svg ${selector} { fill:${color} !important; fill-opacity:1 !important }`});
    frames.push(image.toString("base64"));
  }
  return page.evaluate(async ({frames,probes}) => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d",{willReadFrequently:true});
    const layers = [];
    for (const frame of frames) {
      const img = new Image();
      img.src = "data:image/png;base64," + frame;
      await img.decode();
      canvas.width = img.width;
      canvas.height = img.height;
      if (img.width !== innerWidth || img.height !== innerHeight) return [];
      ctx.drawImage(img,0,0);
      layers.push(ctx.getImageData(0,0,img.width,img.height).data);
    }
    const [before,black,white,background] = layers;
    const lum = values => values.reduce((sum,v,i) => sum + [0.2126,0.7152,0.0722][i] *
      (v <= 10 ? v/3294.6 : ((v/255+0.055)/1.055)**2.4),0);
    return probes.map(probe => {
      if (!probe) return null;
      const {boxes,fg} = probe;
      let worst = Infinity;
      for (const [l,t,r,b] of boxes) {
        let hits = 0;
        for (let y=Math.floor(t);y<b;y++) for (let x=Math.floor(l);x<r;x++) {
          const index = (y*canvas.width+x)*4;
          const channels = [0,1,2];
          if (!channels.every(i => white[index+i]-black[index+i] >= 64)) continue;
          // 输入外框还可能包含后缀、清空按钮或光标，只有字形覆盖的像素用于对比度。
          if (channels.some(i=>Math.abs(before[index+i]-background[index+i]) > 1)) return "unstable";
          const bg = channels.map(i => background[index+i]);
          const ink = [fg.r,fg.g,fg.b].map((v,i) => v*fg.a+bg[i]*(1-fg.a));
          const a = lum(ink), c = lum(bg);
          worst = Math.min(worst,(Math.max(a,c)+0.05)/(Math.min(a,c)+0.05));
          hits++;
        }
        if (hits < 3) return null;
      }
      return worst;
    });
  },{frames,probes});
}
