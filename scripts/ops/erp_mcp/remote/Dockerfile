# 复用线上 Python 3.12 镜像层，不注入 ERP 环境文件，启动时 -S 禁用原 site-packages。
ARG RUNTIME
FROM ${RUNTIME}
WORKDIR /srv
COPY lib /srv/lib
COPY gateway.py ledger.py fields.json /srv/
ENV PYTHONPATH=/srv/lib
USER 65532:65532
CMD ["python", "-S", "/srv/gateway.py"]
