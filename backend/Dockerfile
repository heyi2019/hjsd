# Playwright 的 Linux 驱动使用 glibc。Chromium 由 ERP 按账号按需启动。
FROM python:3.12-slim-bookworm
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 TZ=Asia/Shanghai \
    WEIBO_PROFILE_DIR=/app/data/weibo-publisher
COPY backend/requirements.lock.txt .
RUN pip install -r requirements.lock.txt \
    && python -m playwright install --with-deps --no-shell chromium \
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
