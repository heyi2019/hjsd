# 宜游轩独立游客站

公网只分享 HTTPS 的 `/experience/`。员工端和游客端共用 HTTPS 网关与证书。游客进程只在 `yyx-guest-isolated` 内网监听，由网关转发。网关不向游客容器传递认证头，浏览器沙箱禁止访问同源员工存储。区分大小写的路径以斜杠结尾。

## 发码与停用

在正式员工 ERP 的「设置 → 人员与团队 → 团队 → 游客邀请」管理，或打开 [公网邀请管理](https://8.155.132.208/#/guest-invitation)。5188 打开同一个正式窗口。管理员选择正式工作室，核对到期时间再操作。每个团队一个有效码，默认 24 小时。换码会覆盖上一个码，明文只显示一次。已打开的模拟快照最多显示 30 分钟。停用工作室前应先停用邀请码。

员工管理进程仅接入 deploy_default。它通过现有后端核验员工身份和工作室，不接收开发身份，不读取数据库密码。只读游客进程仅接入独立网络。两个进程只通过 invites 目录共享摘要、版本和到期时间。网关只在 HTTPS 转发 `POST /api/guest/public-invitation`。本机测试用的 `/api/guest/invitation` 不写公网。

应急命令在服务器 `/opt/yyx-guest` 执行，默认团队 1（宜游轩）。其他工作室加 `--team` 和正式团队 ID。

```sh
python3 invite.py status
python3 invite.py issue --hours 24
python3 invite.py revoke
```

以上三条分别用于查剩余秒数、发码和停用，按需单独执行。不要把明文码、invites 目录或生产网关备份提交到仓库。

## 体验范围与验证

游客使用正式 ERP 的 AppShell、PC 和 H5 业务组件。独立站只提供邀请码验证和 1000 笔模拟订单。浏览器使用临时账本，支持回收、提号、代挂建单与入库、全款售出、客户和合作方查询、需求池、资金总览与资金明细。支持分期售出和收款、押金占用和释放、登记损失、返点登记、工作室收支、对账登记和校准。经营总览、业务分析、资金与库存、投资与收益读取同一份账本。刷新、退出或过期后重新验证，模拟操作不写入任何工作室。不得录入真实资料。模拟资金期初为 100 万元。

正式前端镜像从同一候选分别构建员工端和游客端。HTTPS 网关从 /usr/share/nginx/guest 提供游客页面和静态资源，仅将邀请码预览接口转发给独立服务。首次切换须同时更新独立服务的 guest_snapshot.py 和前端镜像。后续完整前端镜像会同步页面，员工端文件增量不会更新游客资源。保留 sandbox 和只允许预览接口的 connect-src，静态分包不占用邀请码请求额度。旧网关会阻断样式和部分资源，更新后检查 nginx -t 并验证游客页。

本机验收时确认 PC 和 H5 都能看到 1000 笔订单（回收 600、提号 250、代挂 150）、200 个库存账号、160 位客户、16 家合作方和 32 条需求。回收 123.45 元后库存增加一笔，全款售出 223.45 元后库存恢复，资金总额增加 100 元。代挂成交 3200 元、佣金 100 元时只增加 100 元收入。6 笔分期合约取自 800 笔出库订单，剩余 794 笔计入经营利润。10 笔返点合计 300 元，只计一次。两类押金各占用 500 元，前一天保留一笔未核销差异。注资、利润提取和余额校准均不改变经营利润。重新进入后恢复初始数据。检查网络只请求本站静态资源和邀请码预览，未出现员工接口。新增业务入口须同时适配模拟数据和权限。

## 更新独立邀请码和模拟数据服务

从仓库根目录执行以下命令打包。仅上传新目录中的 app、manager、compose.yaml、invitations.py 和 invite.py，保留线上 invites 目录。

```sh
stage=$(mktemp -d)
mkdir -p "$stage/app" "$stage/manager"
cp deploy/guest/compose.yaml deploy/guest/invite.py deploy/guest/invitations.py "$stage/"
cp deploy/guest/manager.py deploy/guest/invitations.py "$stage/manager/"
cp deploy/guest/invitations.py "$stage/app/"
cp deploy/guest/server.py backend/app/settings/auth/guest_snapshot.py "$stage/app/"
(cd frontend && ../node_modules/.bin/vite build --mode guest --outDir "$stage/app/public")
find "$stage" -type f
```

服务器使用已安装的 heijin-backend 运行时，应用目录由只读挂载替换，未加载 ERP 环境文件。检查固定版本镜像仍在，确保 app、manager 及 invites 下的文件可供容器 UID 65534 读取，invites 目录属主为 UID 65534，主目录仅允许运维进入。执行 `docker compose up -d --force-recreate manager preview`。仅重建游客和邀请管理容器，不停止整套编排。

如果 ERP 发布重建了 frontend 容器，检查 HTTPS 网关的游客路由及专用内网连接。缺失连接时执行以下命令重新挂接，当前网关名称由 ERP 编排获取。

```sh
gateway=$(cd /opt/heijin/deploy && docker compose ps -q frontend)
docker network connect yyx-guest-isolated "$gateway"
```

验证 HTTPS 游客入口、错误码拒绝、正确码展示、退出和员工站点根路径。停止演示优先使用 revoke。需要撤除路由时仅移除游客路径和 guest_preview 限流区，检查 nginx -t 后平滑重载，保留其他业务改动。


## 员工端增量发布记录

员工端 1.7.8 的页面从 2a4d17398a59 对应版本单独构建，仅合入邀请窗口、团队入口和管理员快捷路由，保留旧哈希资源。生产服务器 /opt/yyx-guest/public-manager-01 保存增量静态资源及 backup/index.html。1.7.8 已将员工端增量固化到版本目录。正式发布按 [增量合并流程](../../docs/发布流程.md#正式发布自动合并增量) 核对源码，并复核游客路由与隔离网络。不要向其他版本复制 1.7.8 首页。
