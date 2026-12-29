import { inspectContrast } from "./ux-accessibility.mjs";

// 黑白两次填充的差分标记真实字形。第三次去字取背景，避免把抗锯齿边缘当作前景。
// 截图仅在内存中使用。Playwright 在每张截图完成后恢复样式。
export async function measureContrast(page, scope = true) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const result = await page.evaluate(inspectContrast,scope);
  const probes = result.review.map(entry => entry.probe);
  result.pixels = {checked:0,failed:0};
  if (!probes.some(Boolean)) return result;
  // 模拟粗体的同色文字阴影也要移除，否则透明帧仍保留文字轮廓。
  const frames = [];
  for (const color of ["black","white","transparent"]) {
    const image = await page.screenshot({scale:"css",animations:"disabled",caret:"hide",
      style:"body * { -webkit-text-fill-color:" + color + " !important; text-shadow:none !important; transition:none !important }"});
    frames.push(image.toString("base64"));
  }
  const ratios = await page.evaluate(async ({frames,probes}) => {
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
    const [black,white,background] = layers;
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
  result.review = result.review.filter((entry,index) => {
    const probe = entry.probe;
    delete entry.probe;
    const ratio = ratios[index];
    if (ratio == null) return true;
    result.pixels.checked++;
    if (ratio < probe.need) {
      result.pixels.failed++;
      result.fails.push({text:entry.text,source:"pixels",ratio:Math.round(ratio*100)/100,need:probe.need});
    }
    return false;
  });
  return result;
}
