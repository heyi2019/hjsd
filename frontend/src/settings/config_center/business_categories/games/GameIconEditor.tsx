import { PermissionButton } from "@/shared/ui";
import { Alert, Space } from "antd";
import { useRef, useState } from "react";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { GameIcon } from "@/shared/ui/game_icon/GameIcon";

export function GameIconEditor({ name, value, onChange, disabled, onLoading }: {
  name: string; value?: string | null; onChange?: (value: string | null) => void;
  disabled: boolean; onLoading: (loading: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const session = useRequestSession(input);
  const [error, setError] = useState("");
  async function choose(file: File) {
    setError("");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
      setError("请选择 5 MB 以内的 JPG、PNG 或 WebP 图片");
      return;
    }
    const token = session.start();
    onLoading(true);
    try {
      const image = await createImageBitmap(file);
      try {
        if (!session.isCurrent(token)) return;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 144;
        const size = Math.min(image.width, image.height);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error();
        ctx.drawImage(image, (image.width - size) / 2, (image.height - size) / 2, size, size, 0, 0, 144, 144);
        onChange?.(canvas.toDataURL("image/png"));
      } finally {
        image.close();
      }
    } catch {
      if (session.isCurrent(token)) setError("无法读取图片，请重新选择");
    } finally {
      if (session.isCurrent(token)) onLoading(false);
    }
  }
  return <Space wrap>
    <GameIcon name={name} icon={value} />
    <input hidden ref={input} type="file" accept="image/png,image/jpeg,image/webp" disabled={disabled}
      onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void choose(file);
      }} />
    <PermissionButton permission="order-type.manage" disabled={disabled} onClick={() => input.current?.click()}>{value ? "更换图标" : "上传图标"}</PermissionButton>
    {value && <PermissionButton permission="order-type.manage" disabled={disabled} onClick={() => { setError(""); onChange?.(null); }}>恢复默认</PermissionButton>}
    {error && <Alert type="error" message={error} />}
  </Space>;
}
