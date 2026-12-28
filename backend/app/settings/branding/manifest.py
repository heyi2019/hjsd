"""已定制系统的安装信息，应用入口与内置清单保持一致。"""
from urllib.parse import quote

from app.settings.branding.service import DEFAULT_BRANDING, BrandingOut


def _icons(branding: BrandingOut) -> list[dict[str, str]]:
    if branding.logo:
        return [{"src": f"/api/settings/branding/logo/{branding.logo}", "sizes": "512x512", "type": "image/png"}]
    if branding.name == DEFAULT_BRANDING.name:
        return [
            {"src": f"/android-icon-{size}.png", "sizes": f"{size}x{size}", "type": "image/png", "purpose": "any maskable"}
            for size in (192, 512)
        ]
    # 文字图标只写入首字的数字引用，不插入用户提交的原文。
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
        '<rect width="64" height="64" rx="12" fill="#0757c7"/>'
        '<text x="32" y="46" font-family="sans-serif" font-size="40" text-anchor="middle" fill="white">'
        f'&#{ord(branding.name[0])};</text></svg>'
    )
    return [{"src": "data:image/svg+xml," + quote(svg, safe=""), "sizes": "any", "type": "image/svg+xml"}]


def build_manifest(branding: BrandingOut) -> dict:
    return {
        "name": branding.name,
        "short_name": branding.name.removesuffix(" ERP") if branding.name == DEFAULT_BRANDING.name else branding.name,
        "description": f"{branding.name} 移动端",
        "lang": "zh-CN", "scope": "/", "start_url": "/",
        "display": "standalone", "display_override": ["standalone", "minimal-ui"],
        "orientation": "portrait", "theme_color": "#0b1220", "background_color": "#0b1220",
        "icons": _icons(branding),
    }
