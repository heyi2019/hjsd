import { expect, type Locator } from "@playwright/test";

export async function uploadDeliveryProof(dialog: Locator) {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const mp4 = Buffer.from("0000000c6674797069736f6d0000000c6d6f6f7676696465000000096d64617400", "hex");
  await dialog.locator('input[type="file"]').setInputFiles([
    { name: "换绑截图.png", mimeType: "image/png", buffer: png },
    { name: "换绑录屏.mp4", mimeType: "video/mp4", buffer: mp4 },
  ]);
  await expect(dialog.getByRole("button", { name: "播放视频", exact: true })).toBeVisible();
}
