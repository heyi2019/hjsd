"""提交后在持有账号会话的 ERP 进程内执行。每次数据库操作独立提交，不跨浏览器等待持有事务。"""
from __future__ import annotations

import asyncio
import logging
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from dataclasses import replace
from app.shared.team_scope import bind_team
from app.workbench.weibo_publisher.scoped_store import get_scoped
from app.settings.auth.team_context import select_team
from app.core.errors import AppError, PermissionDenied, Conflict, ErrorCode, NotFound
from app.core.time import now_second
from app.core.security import PERM_WEIBO_USE
from app.settings.auth.session import current_for_account
from app.domain.users import User
from app.domain.weibo import WeiboCommand, WeiboProduct
from app.shared.audit import record_audit
from app.workbench.weibo_publisher import browser, login_view, review_queue, scheduled_review, schemas, service, sessions

_log = logging.getLogger(__name__)
_ACTIVE = ("QUEUED", "RUNNING")
_PRIVATE = {"phone", "otp", "key"}


def output(row):
    return schemas.CommandOut.model_validate(row, from_attributes=True)


def _audit(db, user, row, event):
    record_audit(db, actor=user.username, action="WEIBO_COMMAND_" + event,
                 entity_type="weibo_command", entity_id=row.id,
                 after={"action": row.action, "status": row.status})


def command_permission(action: str) -> str:
    if action in {"collect", "syncPrice", "recheck"}:
        return "weibo.collect"
    if action in {"collage", "generateCopy"}:
        return "weibo.edit"
    if action in {"publish", "enqueue", "enqueueReviewed", "lookup", "resolve", "verifyPublication", "findPost"}:
        return "weibo.publish"
    raise PermissionDenied("未知铺货操作")


def submit(db, user, action, payload, tasks, *, scheduled_slot=None):
    if not user.has(command_permission(action)):
        raise PermissionDenied("无权提交该铺货任务")
    # 与鉴权持有的用户共享锁分离，避免并发请求同时升级行锁。
    db.scalar(select(func.pg_advisory_xact_lock(57421, user.id)))
    stored = {k: "***" if k in _PRIVATE else v for k, v in payload.items()}
    if action == "recheck" and "missingGoods" in stored:
        result = scheduled_review.check_missing(db, user, stored)
        previous = db.scalar(select(WeiboCommand).where(
            WeiboCommand.user_id == user.id, WeiboCommand.action == action, WeiboCommand.status == "SUCCEEDED",
            WeiboCommand.payload == stored).order_by(WeiboCommand.id.desc()).limit(1))
        if previous:
            return output(previous)
        row = WeiboCommand(user_id=user.id, action=action, payload=stored, status="SUCCEEDED",
                           result=result, attempt=1, created_by=user.username, updated_by=user.username)
        db.add(row)
        db.flush()
        _audit(db, user, row, "FINISH")
        response = output(row)
        db.commit()
        return response
    if scheduled_slot:
        # 锁内按时刻核对已结束任务，另一 ERP 进程即便晚到也不会重复采集。
        if db.scalar(select(WeiboCommand.id).where(
            WeiboCommand.user_id == user.id, WeiboCommand.action == "collect",
            WeiboCommand.payload["_scheduledSlot"].astext == scheduled_slot,
        ).limit(1)):
            return None
        stored["_scheduledSlot"] = scheduled_slot
    else:
        stored.pop("_scheduledSlot", None)
    active = db.scalars(select(WeiboCommand).where(
        WeiboCommand.user_id == user.id, WeiboCommand.status.in_(_ACTIVE),
    ).with_for_update())
    for row in active:
        if row.lease_until and row.lease_until < now_second():
            row.status = "FAILED"
            row.error = "后台任务中断，请先核对实际结果。"
            _audit(db, user, row, "FINISH")
        elif row.action == action and row.payload == stored:
            return output(row)
    row = WeiboCommand(user_id=user.id, action=action, status="QUEUED", payload=stored,
                       lease_until=now_second() + timedelta(hours=1),
                       created_by=user.username, updated_by=user.username)
    db.add(row)
    db.flush()
    _audit(db, user, row, "CREATE")
    response = output(row)
    bind = db.get_bind()
    db.commit()
    key = browser.scoped_key(browser.session_key(user.id, action, stored), user.active_team_id)
    tasks.add_task(run, bind, user, response.id, {k: payload[k] for k in _PRIVATE if k in payload}, key)
    return response


def history(db, user, command_id=None, summary=False):
    command = WeiboCommand
    if summary:
        # 任务面板不查询原图、二维码或拼图，避免随每次刷新返回大字段。
        query = select(command.id, command.action, command.status, command.progress,
                       command.error, command.attempt, command.result["message"].astext.label("message"),
                       command.result["reviewGroups"].label("review_groups"))
    else:
        query = select(command)
    query = query.where(command.user_id == user.id)
    if command_id is not None:
        query = query.where(command.id == command_id)
    query = query.order_by(command.id.desc()).limit(100).execution_options(populate_existing=True)
    if summary:
        return schemas.CommandsOut(items=[
            schemas.CommandOut(id=r.id, action=r.action, status=r.status, progress=r.progress,
                               error=r.error, attempt=r.attempt, payload={},
                               result={"message": r.message, **({"reviewGroups": r.review_groups}
                                       if r.review_groups else {})} if r.message else None)
            for r in db.execute(query)
        ])
    return schemas.CommandsOut(items=[output(row) for row in db.scalars(query)])


def _row(db, user, cid):
    row = db.get(WeiboCommand, cid, with_for_update=True, populate_existing=True)
    if row is None or row.user_id != user.id:
        raise NotFound("任务不存在")
    return row


def cancel(db, user, cid):
    row = _row(db, user, cid)
    if not user.has(command_permission(row.action)):
        raise PermissionDenied("无权取消该铺货任务")
    if row.status != "QUEUED":
        raise Conflict("只能取消尚未开始的任务", code=ErrorCode.ORDER_STATUS_CONFLICT)
    row.status = "CANCELLED"
    row.lease_until = None
    _audit(db, user, row, "CANCEL")
    return output(row)


def _start(bind, key, cid, private):
    with Session(bind) as db, db.begin():
        row = db.get(WeiboCommand, cid, with_for_update=True)
        if not row or row.status != "QUEUED" or browser.scoped_key(
                browser.session_key(row.user_id, row.action, row.payload), row.team_id) != key:
            return None
        # 共享的是商户登录，数据、审计与权限始终属于本条任务的发起人。
        account = db.get(User, row.user_id)
        user = current_for_account(account, db)
        if row.team_id is not None:
            select_team(db, user, str(row.team_id))
            user = replace(user, active_team_id=row.team_id)
        if not account.is_active or not user.has(PERM_WEIBO_USE) or not user.has(command_permission(row.action)):
            raise PermissionError("铺货权限已变更")
        row.status = "RUNNING"
        row.attempt += 1
        row.lease_until = now_second() + timedelta(hours=1)
        payload = dict(row.payload)
        for key in _PRIVATE.intersection(payload):
            payload[key] = private.get(key)
        _audit(db, user, row, "START")
        return user, {"id": cid, "action": row.action, "payload": payload}


def _finish(bind, user, cid, result, error, *, queued_only=False):
    with Session(bind) as db, db.begin():
        bind_team(db, user.active_team_id, actor=user)
        row = _row(db, user, cid)
        if row.status not in _ACTIVE or (queued_only and row.status != "QUEUED"):
            return
        row.status = "FAILED" if error else "SUCCEEDED"
        row.error, row.result, row.lease_until = error, result, None
        _audit(db, user, row, "FINISH")


async def _route(bind, key, cid, private):
    # 首个请求可能是登录页或普通命令。持锁进程始终按当前请求分派。
    async def handle(command_id, data):
        if command_id is None:
            return await login_view.render(key, **data)
        await _execute(bind, key, command_id, data)

    return await sessions.route(key, cid, private, handle)


async def view(db, user, request):
    key = browser.MERCHANT if request.platform == "merchant" else user.id
    bind = db.get_bind()
    await asyncio.to_thread(db.commit)
    return await render_view(bind, key, user, request)


async def render_view(bind, key, user, request, *, streaming=False):
    key = browser.scoped_key(key, user.active_team_id)
    try:
        async with asyncio.timeout(24):
            return await _route(bind, key, None, {
                "uid": user.id, "is_admin": user.is_admin, "mode": request.mode, "streaming": streaming,
                "window": request.window, "digit": request.key,
                "pointer": request.pointer.model_dump() if request.pointer else None,
                "moves": [point.model_dump() for point in request.moves] if request.moves else None,
            })
    except (TimeoutError, OSError, ValueError, browser.Error):
        return {"error": "暂时无法打开官网登录页，请稍后重试。"}


async def run(bind, user, cid, private, key):
    try:
        await _route(bind, key, cid, private)
    except Exception as exc:
        _log.error("微博会话 %s 异常 %s", cid, type(exc).__name__)
        await asyncio.to_thread(_finish, bind, user, cid, None, "账号会话中断，请核对任务状态。", queued_only=True)


async def _execute(bind, key, cid, private):
    started = await asyncio.to_thread(_start, bind, key, cid, private)
    if not started:
        return
    user, command = started

    def progress(value):
        with Session(bind) as db, db.begin():
            bind_team(db, user.active_team_id, actor=user)
            row = _row(db, user, cid)
            row.progress = value
            row.lease_until = now_second() + timedelta(hours=1)

    synced = {}

    def save(value):
        with Session(bind) as db, db.begin():
            bind_team(db, user.active_team_id, actor=user)
            state = schemas.StateIn.model_validate(value)
            revision = service.save_state(db, user, state).revision
            if browser.is_merchant(key):
                changes = []
                for row in state.captures:
                    data = row.payload
                    if (not row.synced_at or row.synced_at <= synced.get(row.goods, 0)
                            or not data.get("warehouse") or not data.get("discounted") or data.get("error")):
                        continue
                    fields = {field.alias: data[field.alias] for field in schemas.Capture.model_fields.values()
                              if data.get(field.alias) not in (None, "")}
                    capture = schemas.Capture.model_validate({**fields, "syncedAt": row.synced_at})
                    changes.append(schemas.ProductItem(goods=row.goods, capture=capture))
                for start in range(0, len(changes), 100):
                    service.sync_products(db, user, schemas.SyncRequest(items=changes[start:start+100]))
                synced.update((item.goods, item.capture.synced_at) for item in changes)
            return revision

    def stock(goods):
        with Session(bind) as db:
            bind_team(db, user.active_team_id, actor=user)
            product = get_scoped(db, WeiboProduct, goods=goods)
            return product.capture if product else None

    def load():
        if command["action"] == "enqueueReviewed":
            return review_queue.prepare(bind, user, command["payload"])
        # 登录、拼图、短文案等独立操作不读整库配图。
        if command["action"] in {"collage", "generateCopy"}:
            return {}
        with Session(bind) as db:
            bind_team(db, user.active_team_id, actor=user)
            if command["action"] == "recheck":
                return scheduled_review.prepare(db, user, command["payload"])
            return service.load_state(db, user).model_dump(mode="json", by_alias=True)

    result, error = None, "操作中断，请先核对第三方平台的实际结果。"
    try:
        state = await asyncio.to_thread(load)
        synced.update((row["goods"], row["syncedAt"]) for row in state.get("captures", []))
        outcome = await browser.run(user, command=command, state=state, save=save, stock=stock, progress=progress)
        if outcome["ok"]:
            if command["action"] == "recheck":
                summary, groups = await asyncio.to_thread(
                    scheduled_review.complete, bind, user, outcome["review"], recheck=command["payload"])
                result, error = {"message": summary, "reviewGroups": groups}, ""
            elif command["action"] == "enqueueReviewed":
                result = await asyncio.to_thread(review_queue.append, bind, user, command["payload"], outcome["result"])
                error = ""
            else:
                result, error = outcome["result"], ""
            if not isinstance(result, dict):
                result = {"message": str(result)}
            if command["action"] == "collect" and command["payload"].get("_scheduledSlot") and "review" in outcome:
                report = outcome["review"]
                try:
                    summary, groups = await asyncio.to_thread(scheduled_review.complete, bind, user, report)
                    if groups:
                        result["reviewGroups"] = groups
                except Exception as exc:
                    _log.warning("定时采集已保存，自动审核未完成 %s", type(exc).__name__)
                    summary = "自动审核未完成，请打开批量预览核对"
                result["message"] = result.get("message", "") + " · " + summary
        else:
            error = outcome.get("error") or "执行失败"
            for value in private.values():
                if value:
                    error = error.replace(str(value), "***")
    except AppError as exc:
        error = exc.message
    except Exception as exc:
        _log.error("微博铺货任务 %s 异常 %s", cid, type(exc).__name__)
    finally:
        await asyncio.to_thread(_finish, bind, user, cid, result, error)
