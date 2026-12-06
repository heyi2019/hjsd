"""Shared isolated database template for finance concurrency tests."""

from uuid import uuid4

import pytest
from sqlalchemy import create_engine

from app.domain.base import Base


@pytest.fixture(scope="module")
def concurrency_schema_template(v1_engine):
    """为并发测试创建可复制的临时数据库模板。"""
    database = f"heijin_cashflow_template_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    created = False
    try:
        with admin.connect() as connection:
            connection.exec_driver_sql(f'CREATE DATABASE "{database}"')
        created = True
        template_engine = create_engine(v1_engine.url.set(database=database))
        try:
            Base.metadata.create_all(template_engine)
        finally:
            # PostgreSQL 不允许复制仍有活动连接的模板库。
            template_engine.dispose()
        yield database
    finally:
        try:
            if created:
                with admin.connect() as connection:
                    connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        finally:
            admin.dispose()
