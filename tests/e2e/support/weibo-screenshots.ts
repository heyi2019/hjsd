import type { Page } from "@playwright/test";

// 构造同尺寸的游戏界面与平台封面，避免依赖真实商户图片、文件名或排列位置。
export async function screenshotSamples(page: Page) {
  return page.evaluate(() => {
    const make = (kind:string, width:number, height:number, emulator=false) => {
      const c = document.createElement("canvas");
      c.width = width;
      c.height = height;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#102c52";
      ctx.fillRect(0,0,width,height);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 22px sans-serif";
      ctx.fillText(kind==="cover"?"王者荣耀":"←   个人主页",12,25);
      for (let i=0;i<12;i++) {
        ctx.fillStyle = "hsl("+(i*30)+",60%,57%)";
        ctx.fillRect(135+i%6*82,55+135*Math.floor(i/6),76,120);
      }
      if (kind==="cover") {
        ctx.fillStyle = "#141414";
        ctx.fillRect(0,height-19,width,19);
        ctx.fillStyle = "#fff";
        ctx.font = "10px sans-serif";
        ctx.fillText("让游戏交易更安全！",width-105,height-6);
      }
      if (kind==="blueCover" || kind==="blueGame") {
        ctx.fillStyle="#2b61a6";
        ctx.fillRect(0,height*.92,width,height*.08);
        ctx.fillStyle="#4c95fc";
        ctx.fillRect(0,height*.914,width,height*.013);
        if (kind==="blueCover") {
          ctx.fillStyle="#0c3265";
          ctx.fillRect(0,0,width,height*.14);
          ctx.fillStyle="#368aee";
          ctx.fillRect(width*.39,height*.05,width*.22,height*.05);
          ctx.fillStyle="#6addff";
          ctx.fillRect(width*.46,height*.087,width*.08,height*.016);
        }
      }
      if (!emulator) return c.toDataURL().split(",")[1];
      const window = document.createElement("canvas");
      window.width = width;
      window.height = height+90;
      const frame = window.getContext("2d")!;
      frame.fillStyle = "#262626";
      frame.fillRect(0,0,width,window.height);
      frame.fillStyle = "#000";
      frame.fillRect(0,0,width,43);
      frame.fillStyle = "#ddd";
      frame.fillText("模拟器    键位设置    全屏",12,59);
      frame.drawImage(c,0,66);
      return window.toDataURL().split(",")[1];
    };
    return {phone:make("phone",640,360), wide:make("phone",800,360),
      blueCover:make("blueCover",720,400),blueGame:make("blueGame",720,400),
      cover:make("cover",640,360), poster:make("cover",640,2650),
      emulator:make("phone",640,360,true), framedCover:make("cover",640,360,true)};
  });
}
