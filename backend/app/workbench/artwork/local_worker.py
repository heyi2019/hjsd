"""本地执行程序。python -m app.workbench.artwork.local_worker https://erp.example.com/api"""
import argparse
from base64 import b64encode
from getpass import getpass
from hashlib import sha256
import json
import os
from pathlib import Path
from time import sleep
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener

from .recognition.vision import NoRedirect, ServiceError, execute, opened


class Worker:
    def __init__(self, url, folder):
        self.url = url.rstrip("/") + "/artwork-executor/"
        self.folder = folder
        self.token = ""

    def request(self, path, data=None, lease="", raw=False):
        headers = {"Content-Type": "application/json", "X-Artwork-Device": self.token, "X-Artwork-Lease": lease}
        request = Request(self.url + path, data=None if data is None else json.dumps(data).encode(), headers=headers)
        with build_opener(NoRedirect).open(request, timeout=60) as response:
            return response.read() if raw else json.load(response)

    def process(self, job, api_key, endpoint):
        path = f"jobs/{job['id']}/"
        lease = job["lease"]

        def report(key, stage, model, status, usage):
            self.request(path + "calls", dict(key=key, stage=stage, model=model, status=status, usage=usage), lease)

        def references(plan):
            return self.request(path + f"references?count={len(plan['items'])}", {}, lease)

        try:
            if job["config"]["endpoint"] != endpoint:
                raise ServiceError("电脑上的密钥绑定地址与任务服务商不一致")
            images = [opened(self.request(path + f"assets/{i}", lease=lease, raw=True)) for i in job["inputs"]]
            result, output = execute(job, images, api_key, report, references)
            payload = {"result": result, "output": b64encode(output).decode() if output else None}
        except ServiceError as exc:
            payload = {"result": {}, "error": str(exc)}
        except Exception:
            payload = {"result": {}, "error": "本地执行中断，请核对模型调用和素材"}
        write_private(self.folder / "pending", json.dumps([path + "finish", payload, lease]))

    def run(self, api_key, endpoint):
        pending = self.folder / "pending"
        while True:
            try:
                if pending.is_file():
                    path, payload, lease = json.loads(pending.read_text())
                    prefix = path.removesuffix("finish")
                    receipt = self.request(prefix + "receipt", lease=lease)
                    if not receipt["received"]:
                        try:
                            self.request(path, payload, lease)
                        except HTTPError as exc:
                            if exc.code != 409:
                                raise
                            renewed = self.request(prefix + "renew", {}, lease)
                            write_private(pending, json.dumps([path, payload, renewed["lease"]]))
                            continue
                    pending.unlink()
                    continue
                job = self.request("claim", {})["job"]
                if job:
                    self.process(job, api_key, endpoint)
                    continue
            except HTTPError as exc:
                if exc.code in (401, 403, 409, 422):
                    raise SystemExit(f"执行授权或回传需核对，HTTP {exc.code}。已保留未确认的结果。") from exc
            except (OSError, ValueError):
                print("连接中断，稍后重试")
            sleep(8)


def write_private(path, text):
    temp = path.with_suffix(".new")
    with os.fdopen(os.open(temp, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600), "w") as file:
        file.write(text)
    temp.replace(path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("url")
    parser.add_argument("--endpoint", default="https://dashscope.aliyuncs.com/compatible-mode/v1")
    args = parser.parse_args()
    url = urlsplit(args.url)
    if url.scheme != "https" and not (url.scheme == "http" and url.hostname in ("127.0.0.1", "localhost")):
        raise SystemExit("请提供 ERP HTTPS 地址")
    folder = Path.home() / ".heijin-artwork" / sha256(args.url.encode()).hexdigest()[:16]
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    worker = Worker(args.url, folder)
    credentials = folder / "device"
    if not credentials.exists():
        result = worker.request("pair", {"code": getpass("设备配对码：")})
        write_private(credentials, result["token"])
    worker.token = credentials.read_text()
    worker.run(getpass("本地模型 API Key："), args.endpoint)


if __name__ == "__main__":
    main()
