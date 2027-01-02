"""在 ERP 事件循环按北京时间唤醒采集计划，按配置审核，不入队、不发布。"""
import asyncio
import logging
import re
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import BackgroundTasks
from sqlalchemy import select

from dataclasses import replace
from app.settings.auth.team_context import select_team
from app.core.database import get_session_factory
from app.core.security import PERM_WEIBO_USE
from app.domain.users import User
from app.domain.weibo import WeiboSetting
from app.settings.auth.session import current_for_account
from app.workbench.weibo_publisher import commands
from app.workbench.weibo_publisher.scoped_store import get_scoped

_timers = {}
_running = set()
_log = logging.getLogger(__name__)


def next_time(plan, now):
    times = plan.get("times") if plan and plan.get("enabled") is True else None
    candidates = []
    for value in times if isinstance(times, list) else []:
        if not isinstance(value, str) or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", value):
            continue
        hour, minute = map(int, value.split(":"))
        at = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
        candidates.append(at if at > now else at + timedelta(days=1))
    return min(candidates, default=None)


def _wake(uid, plan, slot, team_id):
    timer = _timers[team_id, uid]
    task = asyncio.create_task(_collect(uid, plan, slot, team_id, timer))
    _running.add(task)
    task.add_done_callback(_running.discard)


async def update(uid, plan, team_id=None):
    key = (team_id, uid)
    previous = _timers.pop(key, None)
    if previous:
        previous.cancel()
    now = datetime.now(ZoneInfo("Asia/Shanghai"))
    at = next_time(plan, now)
    if at:
        _timers[key] = asyncio.get_running_loop().call_later((at - now).total_seconds(), _wake, uid, plan, at.isoformat(), team_id)


def _submit(uid, plan, slot, team_id=None):
    tasks = BackgroundTasks()
    with get_session_factory()() as db:
        account = db.get(User, uid)
        if not account or not account.is_active:
            return None
        user = current_for_account(account, db)
        if team_id is not None:
            select_team(db, user, str(team_id))
            user = replace(user, active_team_id=team_id)
        settings = get_scoped(db, WeiboSetting, user_id=uid)
        if not settings or settings.collection_plan != plan:
            return None
        if not user.has(PERM_WEIBO_USE) or not user.has("weibo.collect") or account.must_change_password:
            return None
        commands.submit(db, user, "collect", {
            "fresh": True, "pages": plan.get("pages", 1), "filters": plan.get("filters", {}),
        }, tasks, scheduled_slot=slot)
    return tasks


async def _collect(uid, plan, slot, team_id, timer):
    key = (team_id, uid)
    if _timers.get(key) is not timer:
        return
    try:
        tasks = await asyncio.to_thread(_submit, uid, plan, slot, team_id)
        # 数据库提交期间用户可能已修改或停用计划，只续排本次唤醒的计时器。
        if _timers.get(key) is timer:
            if tasks is None:
                _timers.pop(key)
            else:
                await update(uid, plan, team_id)
        if tasks:
            await tasks()
    except Exception as exc:
        _log.error("微博定时采集失败 uid=%s %s", uid, type(exc).__name__)
        if _timers.get(key) is timer:
            await update(uid, plan, team_id)


def _plans():
    with get_session_factory()() as db:
        return db.execute(select(WeiboSetting.user_id, WeiboSetting.collection_plan, WeiboSetting.team_id)
                          .where(WeiboSetting.collection_plan.is_not(None))).all()


async def restore():
    try:
        for uid, plan, team_id in await asyncio.to_thread(_plans):
            await update(uid, plan, team_id)
    except Exception as exc:
        _log.warning("微博采集计划未恢复 %s", type(exc).__name__)


async def shutdown():
    for timer in _timers.values():
        timer.cancel()
    _timers.clear()
    for task in _running:
        task.cancel()
    await asyncio.gather(*_running, return_exceptions=True)
