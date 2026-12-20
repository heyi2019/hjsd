// 王者荣耀号库的「游戏截图」混排了模板海报、图鉴和游戏界面。
// 只在本机按画面特征判断，不依赖链接格式、固定张数或位置。
export function isGameScreen(image) {
  const width = image.naturalWidth ?? image.width;
  const height = image.naturalHeight ?? image.height;
  if (width < 480 || height < 240 || width <= height || width/height > 2.8) return false;

  const canvas = document.createElement("canvas");
  canvas.width = 192;
  canvas.height = 108;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  let pixels = ctx.getImageData(0,0,canvas.width,canvas.height).data;
  function fraction(x,y,w,h,match) {
    let count = 0;
    for (let j=y; j<y+h; j++) {
      for (let i=x; i<x+w; i++) {
        const k = 4*(j*canvas.width+i);
        if (match(pixels[k],pixels[k+1],pixels[k+2])) count++;
      }
    }
    return count/(w*h);
  }
  const dark = (r,g,b) => Math.max(r,g,b)<45 && Math.abs(b-r)<12;
  const bright = (r,g,b) => r>=155 && g>=175 && b>=180;
  const blue = (r,g,b) => b-r>22 && b-g>7 && b>=55;
  // 仅在检测到连续的深灰标题栏时，才从识别区域排除模拟器边框。原图不裁剪。
  const neutral = (r,g,b) => Math.max(r,g,b)<70 && Math.max(r,g,b)-Math.min(r,g,b)<12;
  let top = 0;
  let bottom = canvas.height;
  while (top < canvas.height && fraction(0,top,canvas.width,1,neutral)>0.78) top++;
  if (top>=4 && top<=canvas.height/4) {
    // 底边必须与最后一行同色，避免将其上方的模板宣传栏一起裁掉。
    const gray = pixels[(bottom-1)*canvas.width*4];
    const border = (r,g,b) => neutral(r,g,b) && Math.abs(r-gray)<9;
    while (bottom>top && fraction(0,bottom-1,canvas.width,1,border)>0.90) bottom--;
    const gameHeight = height*(bottom-top)/canvas.height;
    if (gameHeight<240 || width/gameHeight<1.3 || width/gameHeight>2.8) return false;
    ctx.drawImage(image,0,height*top/canvas.height,width,gameHeight,0,0,canvas.width,canvas.height);
    pixels = ctx.getImageData(0,0,canvas.width,canvas.height).data;
  } else if (width/height<1.3) return false;
  // 横版模板有通栏黑底宣传语或大面积白色游戏标识，比例与游戏截图很接近。
  const footer = fraction(0,104,156,4,dark);
  const logo = fraction(0,0,64,11,bright);
  if (footer>0.68 || logo>0.115) return false;
  // 蓝框展示模板有居中的高亮蓝色顶饰，两侧深蓝，底边贯穿一整条渐变蓝带。
  // 单独出现蓝色界面、皮肤卡片或蓝色底栏不作为排除依据。
  const glow = (r,g,b) => r<140 && g>=110 && b>=196 && b-r>114;
  const strip = (r,g,b) => r<89 && g>68 && g<145 && b>136 && b-r>85 && b-g>42;
  const navy = (r,g,b) => r<55 && g<110 && b>=70 && b<175 && b-r>50;
  if (fraction(78,6,36,5,glow)>0.58 && fraction(6,9,55,5,navy)>0.76 &&
      fraction(133,9,53,5,navy)>0.76 && fraction(6,101,180,6,strip)>0.85) return false;
  // 图鉴弹窗会压暗导航栏。商城等暖色页面则保留左上角返回控件。
  const interfaceBlue = fraction(0,0,192,108,blue);
  const header = fraction(0,0,64,11,blue);
  return interfaceBlue>0.4 || (interfaceBlue>0.11 && header>0.04 && logo>0.002);
}

export async function gameScreens(sources) {
  const accepted = [];
  for (const src of sources) {
    const img = new Image();
    img.src = src;
    await img.decode();
    if (isGameScreen(img)) accepted.push(src);
  }
  return accepted;
}
