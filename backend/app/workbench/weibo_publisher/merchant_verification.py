"""云端氪金联盟登录窗口的手动操作。只在官网短信页接受输入，不识别拼图。"""
from urllib.parse import urlsplit


def at_login(page):
    url = urlsplit(page.url)
    return (url.scheme, url.netloc, url.path.rstrip("/")) == ("https", "kejinlianmeng.com", "/u/login")


async def interact(login, pointer, digit):
    page = login.page
    if not at_login(page):
        return
    if digit is not None:
        # 不支持任意文本、密码框、剪贴板、组合键或脚本。
        numeric = page.locator('form input[type="number"]:focus')
        if await numeric.count() == 1 and at_login(page):
            await numeric.press(digit, timeout=1200)
        return
    if not pointer:
        return
    kind = pointer["kind"]
    if kind == "cancel":
        if login.dragging:
            await page.mouse.up()
        login.dragging = False
        return
    if kind != "down" and not login.dragging:
        return
    size = page.viewport_size
    x = pointer["x"] * (size["width"] - 1)
    y = pointer["y"] * (size["height"] - 1)
    if kind == "down":
        # 仅登录表单及官方验证浮层。禁止借窗口跳转到注册、导航、下载或其他业务。
        allowed = await page.evaluate("""([x,y]) => {
            const el = document.elementFromPoint(x,y);
            if (!el || el.closest('a,nav,header,footer,input[type=password],input[type=file]')) return false;
            const form = el.closest('form');
            if (form?.querySelector('.Login__protocol')) return true;
            for (let node=el; node && node!==document.body; node=node.parentElement) {
                if (node.querySelector('form')) break;
                if (node.matches('iframe,[role=dialog],dialog,canvas,[class*="captcha" i],[class*="verify" i]') ||
                    (getComputedStyle(node).position==='fixed' &&
                     node.querySelector('canvas,img,iframe,[class*="slider" i]'))) return true;
            }
            return false;
        }""", [x, y])
        if not allowed or not at_login(page):
            return
        if login.dragging:
            await page.mouse.up()
        await page.mouse.move(x, y)
        await page.mouse.down()
        login.dragging = True
    else:
        await page.mouse.move(x, y)
        if kind == "up":
            await page.mouse.up()
            login.dragging = False
