"""线上 ERP 独立会话。登录仅由本机终端发起。"""
import argparse
import getpass
import sys

import httpx
from keyring.backends.macOS import Keyring
from keyring.errors import KeyringError

ORIGIN = "https://jr1y.work/api"
SERVICE = "com.yiyouxuan.erp.mcp.jr1y.work"
ACCOUNT = "access_token"
LOGIN_HINT = "请在本机运行 scripts/ops/erp_mcp/login.command 登录。"


def token():
    try:
        value = Keyring().get_password(SERVICE, ACCOUNT)
    except KeyringError:
        raise RuntimeError("无法读取 macOS 钥匙串。") from None
    if not value:
        raise RuntimeError(LOGIN_HINT)
    return value


def request(path, *, auth=None, team=None, params=None, credentials=None, finder_payload=None):
    headers = {}
    if auth:
        headers["Authorization"] = f"Bearer {auth}"
    if team is not None:
        headers["X-Team-Id"] = str(team)
    try:
        with httpx.Client(trust_env=False, follow_redirects=False, timeout=12) as client:
            if finder_payload is not None:
                if not auth or not team or path not in ("/ai-finder/search", "/ai-finder/samples"):
                    raise RuntimeError("找号操作需要登录并选择团队及有效接口。")
                response = client.post(ORIGIN + path, headers=headers, json=finder_payload, timeout=90)
            elif credentials is None:
                response = client.get(ORIGIN + path, headers=headers, params=params)
            else:
                response = client.post(ORIGIN + "/auth/login", json=credentials)
        if response.status_code == 401:
            raise RuntimeError("登录失败，请核对账号和密码。" if credentials else "会话已失效。" + LOGIN_HINT)
        if response.status_code == 403:
            raise RuntimeError("ERP 拒绝访问，请检查团队和账号权限。")
        if response.status_code != 200:
            raise RuntimeError(f"ERP 请求失败，HTTP {response.status_code}")
        result = response.json()
        if not isinstance(result, dict):
            raise ValueError
        return result
    except (httpx.HTTPError, ValueError):
        raise RuntimeError("ERP 连接失败或返回格式异常，请检查网络和 HTTPS 证书。") from None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--forget", action="store_true", help="移除本机保存的 MCP 令牌")
    args = parser.parse_args()
    store = Keyring()
    if args.forget:
        if store.get_password(SERVICE, ACCOUNT):
            store.delete_password(SERVICE, ACCOUNT)
        print("已清除本机 MCP 令牌。")
        return
    if not sys.stdin.isatty():
        raise RuntimeError("请在交互终端登录。")
    print(f"登录宜游轩生产环境 {ORIGIN}，请使用仅具备本次操作所需权限的账号。")
    username = input("用户名：").strip()
    password = getpass.getpass("密码（不回显）：")
    if not username or not password:
        raise RuntimeError("用户名和密码不能为空。")
    result = request("/auth/login", credentials={"username": username, "password": password})
    user = request("/auth/me", auth=result["access_token"])
    if user["must_change_password"]:
        raise RuntimeError("请先在网页修改初始密码。")
    store.set_password(SERVICE, ACCOUNT, result["access_token"])
    print("MCP 登录成功，当前账号", user["username"])


if __name__ == "__main__":
    try:
        main()
    except KeyringError:
        sys.exit("无法更新 macOS 钥匙串。")
    except RuntimeError as error:
        sys.exit(str(error))
