# Playwright 的 Linux 驱动使用 glibc。Chromium 由 ERP 按账号按需启动。
FROM python:3.12-slim-bookworm AS runtime-deps
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 TZ=Asia/Shanghai \
    WEIBO_PROFILE_DIR=/app/data/weibo-publisher
# 本地 OCR 依赖（凭证识别，图片不出内网）：tesseract 引擎 + 简体中文语言包。
# 与 Playwright 的 --with-deps 共用 bookworm apt 源，统一在构建阶段联网安装。
RUN apt-get update \
    && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-chi-sim \
    && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.lock.txt .
RUN pip install --no-compile -r requirements.lock.txt \
    && find /usr/local/lib/python3.12/site-packages -name '*.pyc' -delete

FROM runtime-deps AS runtime
RUN python -m playwright install --with-deps --no-shell chromium \
    && rm -rf /var/lib/apt/lists/*

COPY desktop/workbench/weibo_publisher /desktop/workbench/weibo_publisher
COPY backend/app ./app
COPY backend/alembic ./alembic
COPY backend/alembic.ini ./alembic.ini
COPY backend/scripts ./scripts
COPY VERSION /VERSION

EXPOSE 8123

# 启动：先执行完整迁移链（幂等），再起服务。DATABASE_URL 由 compose env_file 注入。
# 迁移失败必须阻止服务启动，不能伪造版本戳绕过全新基线初始化。
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn app.main:app --host 0.0.0.0 --port 8123 --workers 2"]
