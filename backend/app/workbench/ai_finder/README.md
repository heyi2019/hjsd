# AI 找号后端模块

本目录负责找号业务：`router.py` 提供接口，`service.py` 解析需求并编排搜索，
`matching.py` 核验商品条件并排序，
`catalog_suggestions.py` 生成游戏资料预览，`glossary.py` 从公共游戏知识库读取当前启用的资料并扩展同义词，`client.py` 访问选号站，`image_proxy.py`
处理图片访问，`schemas.py` 定义接口数据；`samples.py` 管理话术样本及识别参考，
`evaluation.py` 独立评测模型识别结果。

选号站地址由本模块的 `website_configuration.py` 管理；模型密钥仍由系统设置的
`ai_configuration.py` 管理。系统设置通过共享编码保护网址配置，避免反向依赖
工作台。游戏资料由设置中的「游戏知识库」管理。找号专项反馈及话术样本在「AI 配置 → 专项训练 → 找号训练」维护，保存后直接生效。本模块目前依赖 ERP 的认证、权限、数据库、
审计和系统配置，不能单独复制目录运行。

迁移范围、数据与密钥处理和验证步骤见
[AI 找号迁移清单](../../../../docs/AI找号迁移清单.md)。
