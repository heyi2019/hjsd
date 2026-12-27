# AI 作图真实测试集素材

来源：选号网（`file.hswlkj.com`）账号详情接口的 **游戏内截图 `gameImage.screenshots`**，
即玩家皮肤墙的真实游戏截图。用途：`app.workbench.artwork.recognition.skin_grid` 皮肤墙卡框识别的真实图测试素材，
补充现有 `test_artwork.py` 只用 PIL 合成规则卡墙的缺口。

## 组织结构

按账号分目录：`accounts/account_XXXXX/shot_NN.jpg`
- 目录名数字 = 选号网列表商品序号（`/tmp/xuanhao_all_items.json` 索引）。
- 30 个账号中 27 个有图，共 **208 张**（JPEG q80，约 114MB）。
- **每账号最多保留前 9 张**，对齐前端 `service.py::get_detail` 的 `screenshots[:9]` 截断口径
  （用户裁决 A：与前端展示一致）。分布：20 个账号满 9 张，其余 1/4/5/6 张。

## 图片形态（两类，均保留）

- **竖版皮肤墙长图**（`h ≥ 1.5w`，74 张）：如 1280×5412，一列列皮肤卡按稀有度分组。
  `skin_grid()` 可直接识别，实测单张出 65~84 个卡框。
- **横版稀有度视图**（134 张）：如 1920×882、2400×1080，游戏内「稀有度/套系」筛选页，
  5 列皮肤卡，部分带分享弹窗遮挡。当前 `skin_grid()` 识别为 0，属需适配的边界样本。

## 采集与过滤

- 详情接口 `propertyDetail.gameImage.screenshots`，28/30 个账号有图（另 2 个旧账号为 0）。
- 48 张非皮肤墙小图（贵族页 951×434、311×562 等）已过滤未下载；每账号第 10 张起共 174 张已按前端口径裁掉。

## 注意

- 素材仅作算法测试输入，含账号展示信息，非真实账号凭证。
- 采集脚本：`/tmp/xuanhao_shots_manifest.py`（拉详情清单）、`/tmp/wzry_shots_download.py`（下载），临时不入仓。
- 本目录当前仅落素材，测试代码未接入（按需求「先不测试」）。
