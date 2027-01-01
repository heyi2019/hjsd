"""云端执行进程。模型调用和图片合成不持有数据库连接。"""
import logging
from functools import partial
from threading import Event, Thread

from sqlalchemy import select

from app.shared.team_scope import bind_team, current_team
from app.core.database import get_session_factory
from app.domain.artwork import ArtworkAsset, ArtworkConfig
from app.settings.ai_configuration.credentials import cipher
from app.shared.ai.openai_network import NetworkUnavailable, open_model
from app.workbench.artwork import assets
from app.workbench.artwork.execution import dispatch
from app.workbench.artwork.recognition import vision

log = logging.getLogger(__name__)


def _open_cloud(request, direct, *, timeout, team_id=None):
    try:
        return open_model(request, direct, timeout=timeout, team_id=team_id)
    except NetworkUnavailable as exc:
        raise vision.ServiceError(str(exc)) from exc


def _input_files(db, ids):
    if not ids:
        return []
    keys = dict(db.execute(select(ArtworkAsset.id, ArtworkAsset.storage_key).where(
        ArtworkAsset.id.in_(set(ids)),
    )).all())
    if any(key not in keys for key in ids):
        raise vision.ServiceError("作图素材缺失，请重新选择")
    root = assets.root()
    return [root / keys[key] for key in ids]


def run_once():
    factory = get_session_factory()
    with factory.begin() as db:
        task = dispatch.claim(db, None)
        team_id = current_team(db)
    if not task:
        return False

    def leased(session):
        bind_team(session, team_id)
        return dispatch.lease(session, None, task["id"], task["lease"])

    def report(*args):
        with factory.begin() as session:
            dispatch.report(session, leased(session), *args)

    def references(plan):
        with factory.begin() as session:
            return dispatch.references(session, leased(session), len(plan["items"]))

    result, output, error = {}, None, ""
    try:
        with factory.begin() as db:
            bind_team(db, team_id)
            config = db.get(ArtworkConfig, task["config_id"])
            key = cipher().decrypt(config.secret).decode()
            files = _input_files(db, task["inputs"])
        images = [vision.opened(p.read_bytes()) for p in files]
        task["config"]["open_model"] = partial(_open_cloud, team_id=team_id)
        result, output = vision.execute(task, images, key, report, references)
    except vision.ServiceError as exc:
        error = str(exc)
    except Exception as exc:
        log.warning("作图任务 %s 处理异常 %s", task["id"], type(exc).__name__)
        error = "请检查模型响应格式与截图内容"
    with factory.begin() as db:
        dispatch.finish(db, leased(db), result, output, error)
    return True


def start_worker():
    stop = Event()

    def run():
        while not stop.is_set():
            try:
                if run_once():
                    continue
            except Exception as exc:
                log.warning("作图执行端暂不可用 %s", type(exc).__name__)
            stop.wait(5)

    worker = Thread(target=run, daemon=True, name="artwork-cloud")
    worker.start()
    return stop
