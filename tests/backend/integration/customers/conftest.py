"""客户中心共用的合并核对请求与独立并发测试库。"""
from uuid import uuid4

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.domain.base import Base
from app.domain.users import User
from app.settings.field_definitions.seeds import seed_foundation


@pytest.fixture
def concurrent_customer_factory(v1_engine):
    """每个用例独立建库，允许多个连接提交事务并核对实际锁冲突。"""
    database = f"heijin_customer_race_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        Base.metadata.create_all(engine)
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(username="pytest", display_name="测试", password_hash="unused"))
            session.commit()
        yield factory
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()


@pytest.fixture
def merge_payload(seeded_client, headers):
    def snapshot(source_id, target_id, reason, *, counterparty=False):
        path = "/api/counterparties" if counterparty else "/api/customers"
        target = "target_counterparty_id" if counterparty else "target_customer_id"

        def revision(party_id):
            response = seeded_client.get(f"{path}/{party_id}", headers=headers)
            assert response.status_code == 200, response.text
            return response.json()["revision"]

        return {target: target_id, "reason": reason, "expected_source_revision": revision(source_id),
                "expected_target_revision": revision(target_id)}

    return snapshot
