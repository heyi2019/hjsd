import { DetailLoading } from "@/shared/ui/PageLoading";
import { useRef, type PointerEvent } from "react";
import type { LoginInput, LoginPlatform } from "@/shared/api/weiboWorkbench.api";

type Props = { platform: LoginPlatform; image: string; send: (input: LoginInput) => void };

export function OfficialWindow({ platform, image, send }: Props) {
  const pointer = useRef<number | null>(null);
  const merchant = platform === "merchant";
  const forward = (kind: NonNullable<LoginInput["pointer"]>["kind"], e: PointerEvent<HTMLImageElement>) => {
    if (!merchant) return;
    if (kind === "down") {
      if (!e.isPrimary || e.button !== 0 || pointer.current !== null) return;
      pointer.current = e.pointerId;
      e.currentTarget.focus();
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (pointer.current !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const bound = (n: number) => Math.max(0, Math.min(1, n));
    send({ pointer: { kind, x: bound((e.clientX - rect.left) / rect.width), y: bound((e.clientY - rect.top) / rect.height) } });
    if (kind === "cancel" || kind === "up") pointer.current = null;
  };
  return <main className="weibo-official-window">
    <header><strong>微博助手 · {merchant ? "kejinlianmeng.com" : "passport.weibo.com"}</strong>
      {merchant ? "请在官网输入手机号、手动验证并登录。登录后由有铺货权限的成员共用。" : "仅支持本人使用微博 App 扫码，请勿输入密码。"}
    </header>
    {image ? <img src={image} alt={merchant ? "氪金联盟官网" : "微博官网登录页"} draggable={false}
      tabIndex={merchant ? 0 : -1}
      onPointerDown={e => forward("down", e)} onPointerMove={e => forward("move", e)}
      onPointerUp={e => forward("up", e)} onPointerCancel={e => forward("cancel", e)}
      onLostPointerCapture={e => forward("cancel", e)}
      onKeyDown={e => {
        if (!merchant || e.ctrlKey || e.metaKey || e.altKey || !/^([0-9]|Backspace|Delete|Tab|ArrowLeft|ArrowRight)$/.test(e.key)) return;
        e.preventDefault();
        send({ key: e.key });
      }} /> : <DetailLoading message="正在连接官网，请稍候…" />}
  </main>;
}
