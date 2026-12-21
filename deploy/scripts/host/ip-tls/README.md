# 宜游轩 ERP 1.7.8 生产增量归档

归档时间为 2026 年 12 月 22 日，使用北京时间。服务入口为 [jr1y.work](https://jr1y.work/)，原 IP 入口为 [8.155.132.208](https://8.155.132.208/)。

## 本轮范围

- 工资分润从 2026 年 11 月 16 日起算，之前四期使用历史工资。工资发放、扣款和扣款退回从工作室运营面板移出。工资和利润提取扣减所选账户，不参与经营损益。投资款增加余额，不计经营收入。
- 超级管理员默认有 `studio.invest` 与 `studio.withdraw` 两项独立授权。线上仅将 `admin` 升级为 `CUSTOM_SUPER_ADMIN`。账号变更和历史记账已经完成，重新部署时不要重复执行。
- 最终取消的订单按实际收支核算，退款回库待售仍暂缓核算。验收时 TH0110 于 12 月 20 日确认亏损 95.40 元。经营利润 89,297.68 元减已发工资 65,289.18 元，加投资款 100,000 元后，资金总额为 124,008.50 元。以上为发布时点数据。
- 本地 dev 包含后续开发中的团队功能。线上使用 1.7.8 基线构建，随附的摘要用于核对当时运行的文件，不能用来校验其他版本的完整构建。

## 1.7.8 静态资源核对

2026-12-22 只读核对时，生产没有本轮标准增量回执。以排行快照的 628 个文件为起点，按顺序应用 [首次构建](capital-initial.sha256) 和 [同源 API 修订构建](capital-fixed.sha256)，分别新增 137 和 136 个资源，两次均替换 index.html。合并结果与生产目录的 901 个相对路径及 SHA-256 逐项相符。最终入口摘要与 production.sha256 一致。

本地源码归档提交为 9b58d05a424c75e5e4da79547168bf2424519114。该提交包含后续开发环境的适配，不能当作原生产构建的精确 Git 版本。increment_inventory.py 仅在 1.7.8 无有效标准回执、排行快照及整个增量目录摘要均匹配时识别该批历史来源。后续若有新文件增量，需要重新核对基线，不能直接替换摘要。

## 生产前端

正式镜像按 `frontend/Dockerfile` 使用同源 API。单独构建员工端增量时，在已核准的源码目录执行以下命令，保留既有构建参数。

```sh
cd frontend
VITE_API_BASE=/api npm run build
```

发布前检查生成的 JS 不含 `127.0.0.1:8123/api`。按仓库《发布流程》核对版本、增量来源与摘要。验收时分别检查桌面和手机浏览器实际发出的 `/api/health`、`/api/workbench/login-background` 请求及登录流程。首页正常不代表页面能够请求后端。

## 网关和证书

- `frontend/nginx.conf` 保留域名专用的 308 跳转和 HTTP-01 验证例外。域名跳转使用固定目标与原始请求路径及参数，原 IP 入口保留。服务器使用 `/opt/heijin/frontend/nginx.conf`，通过只读文件挂载加载。更新前备份，核对挂载实际内容，执行 `nginx -t` 后再热加载。
- 本目录的 `issue`、`challenge`、`activate` 对应主机 `/opt/heijin/ip-tls/` 下同名脚本，部署时由 root 持有，权限 0700。使用该目录的 Certbot 虚拟环境，归档时版本为 5.11.0。两个 systemd 单元对应 `/etc/systemd/system/` 下同名文件。
- 证书名 `heijin-ip`，短期证书包含域名和 IP。续期依赖两者的 80 端口可达及域名解析正确。定时器每天 02:15、14:15 检查，附加最多 15 分钟随机延迟。续期后由 `activate` 检查域名、IP 和证书链，更新挂载目录并热加载，失败恢复上次文件。
- 本目录不包含证书、私钥、ACME 账号、环境变量文件或业务备份。已配置的服务器无需重新签发。恢复时先确认真实证书目录、钩子路径和容器名称，保留原配置，切勿以 IP 单域证书覆盖双入口证书。

只读检查和模拟续期可在生产主机执行。

```sh
systemctl is-active heijin-ip-renew.timer
/opt/heijin/ip-tls/venv/bin/certbot renew --cert-name heijin-ip --dry-run --no-random-sleep-on-renew
curl -sSI 'http://jr1y.work/api/health?check=1'
curl -fsS https://jr1y.work/api/health
curl -fsS https://8.155.132.208/api/health
```

## 核验与回退

最终后端镜像 ID 为 `sha256:ec2ca5f0b6d4453533df34b376d35649220cac5eb0485b0f2933dde682601eaa`。`production.sha256` 前两项对应主机文件，其余路径位于 `deploy-backend-1` 容器内。按各自环境核对。生产备份保留在主机 `/opt/heijin/backups/` 下。

| 范围 | 备份目录名 |
|---|---|
| 工资起算日 | `payroll1116_xyqh2vkt` |
| 投资款损益 | `capital_3KNXdHCz` |
| 角色和权限 | `capital-role-MbAXhB1o` |
| 工作室工资展示 | `capital-role-MbAXhB1o-salary` |
| 工资损益 | `capital-role-MbAXhB1o-salary-pnl` |
| 取消订单 | `capital-role-MbAXhB1o-cancel-profit` |
| 同源 API 修复 | `capital-role-MbAXhB1o-api-repair` |
| 双入口证书 | `jr1y-tls-g8hyTAV4` |
| HTTP 跳转 | `jr1y-redirect-ziQGaYLx` |

回退前核对正在运行的版本、镜像和目标差异。旧权限版本可能无法识别超级管理员角色，修复前的静态入口可能指向本机 API。不要直接恢复旧数据库或未验证的页面。回退后复核入口、权限、工资、资金与利润。
