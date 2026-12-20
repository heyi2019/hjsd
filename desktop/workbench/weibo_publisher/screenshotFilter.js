import { isGameScreen } from "./chrome/gameScreen.js";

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
