# 宜游轩独立游客站

公网只分享 HTTPS 的 `/experience/`。员工端和游客端共用 HTTPS 网关与证书。游客进程只在 `yyx-guest-isolated` 内网监听，由网关转发。网关不向游客容器传递认证头，浏览器沙箱禁止访问同源员工存储。区分大小写的路径以斜杠结尾。

## 发码与停用

在服务器 `/opt/yyx-guest` 执行。与 ERP 里的本地游客邀请分别管理。发码覆盖上一个码，明文只显示一次。已打开的模拟快照最多显示 30 分钟。

```sh
python3 invite.py status
python3 invite.py issue --hours 24
python3 invite.py revoke
```

以上三条分别用于查剩余秒数、发码和停用，按需单独执行。不要把明文码、invites 目录或生产网关备份提交到仓库。

## 更新游客版

从仓库根目录执行以下命令打包。仅上传新目录中的 app、compose.yaml 和 invite.py，保留线上 invites 目录。

```sh
stage=$(mktemp -d)
mkdir -p "$stage/app"
cp deploy/guest/compose.yaml deploy/guest/invite.py "$stage/"
cp deploy/guest/server.py backend/app/settings/auth/guest_snapshot.py "$stage/app/"
(cd frontend && ../node_modules/.bin/vite build --mode guest --outDir "$stage/app/public")
find "$stage" -type f
```

服务器使用已安装的 heijin-backend 运行时，应用目录由只读挂载替换，未加载 ERP 环境文件。检查固定版本镜像仍在，确保 app 及 invites 下的文件可供容器 UID 65534 读取，主目录仅允许运维进入。执行 `docker compose up -d --force-recreate preview`。仅重建游客容器，不停止整套编排。

如果 ERP 发布重建了 frontend 容器，检查 HTTPS 网关的游客路由及专用内网连接。缺失连接时执行以下命令重新挂接，当前网关名称由 ERP 编排获取。

```sh
gateway=$(cd /opt/heijin/deploy && docker compose ps -q frontend)
docker network connect yyx-guest-isolated "$gateway"
```

验证 HTTPS 游客入口、错误码拒绝、正确码展示、退出和员工站点根路径。停止演示优先使用 revoke。需要撤除路由时仅移除游客路径和 guest_preview 限流区，检查 nginx -t 后平滑重载，保留其他业务改动。
