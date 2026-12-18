// 同一行等高，保持截图比例。余数排在首行，避免尾部空位，按从左到右、从上到下的顺序排列。
async function decode(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

export async function collage(items) {
  const ratios = [];
  for (const {src} of items) {
    const img = await decode(src);
    ratios.push(img.naturalHeight / img.naturalWidth);
  }
  const columns = Math.min(5, Math.max(1, Math.round(Math.sqrt(items.length * Math.min(1,Math.max(...ratios)) / 4))));
  const gap = 0.005;
  const rows = [];
  let h = 0;
  for (let i=0; i<items.length;) {
    const n = i===0 ? (items.length%columns || columns) : columns;
    const aspects = ratios.slice(i,i+n).map(ratio=>1/ratio);
    const height = (columns-(n-1)*gap)/aspects.reduce((sum,v)=>sum+v,0);
    rows.push({aspects,height});
    h += height+gap;
    i += n;
  }
  h -= gap;
  const unit = Math.min(1440,4096/columns,12000/h,Math.sqrt(24000000/(columns*h)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(columns*unit);
  canvas.height = Math.round(h*unit);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#f1f3f7";
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.imageSmoothingQuality = "high";
  let y = 0, index = 0;
  for (const {aspects,height} of rows) {
    let x = 0;
    const top = Math.round(y*unit);
    for (const aspect of aspects) {
      const img = await decode(items[index++].src);
      const left = Math.round(x*unit);
      x += height*aspect;
      ctx.drawImage(img,left,top,Math.round(x*unit)-left,Math.round((y+height)*unit)-top);
      x += gap;
    }
    y += height+gap;
  }
  for (const quality of [0.93,0.87,0.8,0.72,0.64]) {
    const src = canvas.toDataURL("image/jpeg",quality);
    if (src.startsWith("data:image/jpeg;") && src.length*0.75 < 5*1024*1024) return src;
  }
  const compact = document.createElement("canvas");
  compact.width = Math.floor(canvas.width*0.72);
  compact.height = Math.floor(canvas.height*0.72);
  compact.getContext("2d").drawImage(canvas,0,0,compact.width,compact.height);
  const src = compact.toDataURL("image/jpeg",0.75);
  if (src.startsWith("data:image/jpeg;") && src.length*0.75 < 5*1024*1024) return src;
  throw new Error("拼图超过 5 MB，请减少所选截图后重试。");
}
