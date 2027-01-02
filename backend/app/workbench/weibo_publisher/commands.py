"""生产由微博助手执行浏览器操作，ERP 管理任务与数据。每次数据库操作独立提交，不跨浏览器等待持有事务。"""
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
from app.workbench.weibo_publisher import assistant, browser, review_queue, scheduled_review, schemas, service, sessions
from app.workbench.weibo_publisher import capture_snapshot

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
    if action in {"collect", "syncPrice", "syncInventory", "recheck"}:
        return "weibo.collect"
    if action in {"collage", "generateCopy"}:
        return "weibo.edit"
    if action in {"publish", "enqueue", "enqueueReviewed", "lookup", "resolve", "verifyPublication", "findPost"}:
        return "weibo.publish"
    raise PermissionDenied("未知铺货操作")


def _expire(db, user, row):
    if row.lease_until is None or row.lease_until >= now_second():
        return False
    row.status = "FAILED"
    row.error = "后台任务中断，请先核对实际结果。"
    row.lease_until = None
    _audit(db, user, row, "FINISH")
    return True


def submit(db, user, action, payload, tasks, *, scheduled_slot=None):
    if action == "syncInventory" and not assistant.required():
        raise PermissionDenied("请在连接微博助手的 ERP 中同步库存")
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
        if _expire(db, user, row):
            continue
        if row.action == action and row.payload == stored:
            return output(row)
    row = WeiboCommand(user_id=user.id, action=action, status="QUEUED", payload=stored,
                       lease_until=now_second() + timedelta(hours=1),
                       created_by=user.username, updated_by=user.username)
    db.add(row)
    db.flush()
    _audit(db, user, row, "CREATE")
    response = output(row)
    bind = db.get_bind()
    key = browser.scoped_key(browser.session_key(user.id, action, stored), user.active_team_id)
    # 先注册再提交。响应发出或调度事务结束后才执行任务，注册失败可回滚。
    tasks.add_task(run, bind, user, response.id, {k: payload[k] for k in _PRIVATE if k in payload}, key)
    db.commit()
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


def _start(bind, key, cid, private, owner=None):
    with Session(bind) as db, db.begin():
        row = db.get(WeiboCommand, cid, with_for_update=True)
        if owner and (not row or row.user_id != owner.id or row.team_id != owner.active_team_id):
            raise PermissionDenied("任务不属于当前微博助手")
        if not row or row.status != "QUEUED" or (not owner and browser.scoped_key(
                browser.session_key(row.user_id, row.action, row.payload), row.team_id) != key):
            return None
        # 共享的是商户登录，数据、审计与权限始终属于本条任务的发起人。
        account = db.get(User, row.user_id)
        user = current_for_account(account, db)
        if row.team_id is not None:
            select_team(db, user, str(row.team_id))
            user = replace(user, active_team_id=row.team_id)
        if not account.is_active or not user.has(PERM_WEIBO_USE) or not user.has(command_permission(row.action)):
            raise PermissionError("铺货权限已变更")
        if _expire(db, user, row):
            return None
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
            from app.workbench.weibo_publisher import login_view
            try:
                return await login_view.render(key, **data)
            except login_view.Error as exc:
                raise OSError from exc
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
            data = {
                "uid": user.id, "is_admin": user.is_admin, "mode": request.mode, "streaming": streaming,
                "window": request.window, "digit": request.key,
                "pointer": request.pointer.model_dump() if request.pointer else None,
                "moves": [point.model_dump() for point in request.moves] if request.moves else None,
            }
            if assistant.required():
                return await assistant.dispatch(user, None, {**data, "platform": request.platform})
            return await _route(bind, key, None, data)
    except (TimeoutError, OSError, ValueError):
        if assistant.required():
            return {"error": assistant.OFFLINE}
        return {"error": "暂时无法打开官网登录页，请稍后重试。"}


async def run(bind, user, cid, private, key):
    try:
        if assistant.required():
            await assistant.dispatch(user, cid, private)
        else:
            await _route(bind, key, cid, private)
    except Exception as exc:
        _log.error("微博会话 %s 异常 %s", cid, type(exc).__name__)
        message = assistant.OFFLINE if assistant.required() else "账号会话中断，请核对任务状态。"
        await asyncio.to_thread(_finish, bind, user, cid, None, message, queued_only=True)


def _check_assistant_save(action, state, previous):
    if state.revision != previous.revision:
        raise Conflict("工作台状态已在其他窗口更新，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    current = schemas.StateIn.model_validate(previous.model_dump())
    collect = action in {"collect", "syncPrice"}
    publish = action in {"enqueue", "publish", "resolve", "lookup"}
    if not collect and not publish:
        raise PermissionDenied("此操作不能修改工作台")
    if collect and (state.jobs != current.jobs or state.archives != current.archives):
        raise PermissionDenied("采集不能修改发布队列")
    if publish and state.captures != current.captures:
        raise PermissionDenied("发布不能改写采集记录")
    allowed = {"collection_report"} if collect else {"next_code"}
    if state.settings.model_dump(exclude=allowed) != current.settings.model_dump(exclude=allowed):
        raise PermissionDenied("微博助手不能更改采集计划或发布设置")
    def protected_assets(value):
        return {a.storage_key: a.images for a in value.assets
                if a.storage_key.startswith("shots:") != collect}
    if protected_assets(state) != protected_assets(current):
        raise PermissionDenied("不能改写其他操作的配图")


def _sync_inventory(bind, user, inventory):
    if not isinstance(inventory, list):
        raise ValueError("助手库存格式错误")
    with Session(bind) as db, db.begin():
        bind_team(db, user.active_team_id, actor=user)
        return service.sync_assistant_inventory(db, user, inventory)


async def handle_assistant(channel, bind, user, cid, data):
    if cid is None:
        return await channel.exchange({"type": "login", **data}, "weibo.settings")
    await _execute(bind, None, cid, data, channel=channel)
    return {"finished": True}


async def _execute(bind, key, cid, private, *, channel=None):
    started = await asyncio.to_thread(_start, bind, key, cid, private, channel.user if channel else None)
    if not started:
        return
    user, command = started
    action = command["action"]
    key = browser.session_key(user.id, action, command["payload"])

    def progress(value):
        if not isinstance(value, dict):
            raise ValueError("任务进度格式错误")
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
            if channel:
                _check_assistant_save(action, state, service.load_state(db, user))
            revision = service.save_state(db, user, state).revision
            if browser.is_merchant(key):
                changes = []
                for row in state.captures:
                    data = row.payload
                    if row.synced_at <= synced.get(row.goods, 0) or not capture_snapshot.ready(data):
                        continue
                    capture = schemas.Capture.model_validate(capture_snapshot.capture_fields(data, row.synced_at))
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
        if command["action"] in {"collage", "generateCopy", "syncInventory"}:
            return {}
        with Session(bind) as db:
            bind_team(db, user.active_team_id, actor=user)
            if command["action"] == "recheck":
                return scheduled_review.prepare(db, user, command["payload"])
            return service.load_state(db, user).model_dump(mode="json", by_alias=True)

    result, error = None, "操作中断，请先核对第三方平台的实际结果。"
    try:
        state = await asyncio.to_thread(load)
        # 失败记录可携带此前核价的时间。重试补齐截图后仍须首次同步该版本。
        synced.update((row["goods"], row["syncedAt"]) for row in state.get("captures", [])
                      if capture_snapshot.ready(row["payload"]))
        if channel:
            permission = command_permission(action)
            await channel.authorize(permission)
            if action == "publish" and (command["payload"].get("revision") != state["revision"]
                    or not (command["payload"].get("preview") is True or command["payload"].get("confirmed") is True)):
                raise PermissionDenied("请刷新队列并重新确认发布")
            outcome = await channel.exchange(
                {"type": "command", "command": command, "state": state}, permission,
                {} if action == "syncInventory" else {"save": save, "stock": stock, "progress": progress})
        else:
            outcome = await browser.run(user, command=command, state=state, save=save, stock=stock, progress=progress)
        if outcome["ok"] is True:
            if action == "syncInventory":
                # 回传时重新核验过的账号可能已经失去商品编辑权限。
                result = await asyncio.to_thread(_sync_inventory, bind, channel.user, outcome["inventory"])
                error = ""
            elif command["action"] == "recheck":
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
            error = str(outcome.get("error") or "执行失败")[:500]
            for value in private.values():
                if value:
                    error = error.replace(str(value), "***")
    except AppError as exc:
        error = exc.message
    except Exception as exc:
        _log.error("微博铺货任务 %s 异常 %s", cid, type(exc).__name__)
    finally:
        await asyncio.to_thread(_finish, bind, user, cid, result, error)
