# -*- coding: utf-8 -*-
"""
core.py —— Flask 核心层：基础设施 + 业务服务层（角色档案展柜管理系统）
====================================================================
说明：原单文件 app.py 经重构拆分——
  · 本模块：常量 / 配置 / 鉴权装饰器 / 通用工具 / 各领域业务服务函数；
  · routes/*.py：按功能域拆分的 Blueprint 路由层（视图），经命名空间引导引用本模块设施；
  · app.py：薄壳入口（`python app.py` 启动 + `import app` 兼容导出）。
功能范围：
  · 角色档案 CRUD / 标签 / 分组 / 结构化属性 / 图集 / 封面 / 拖拽排序
  · 图片上传：白名单后缀校验 + 文件头校验 + 安全文件名 + Pillow 等比压缩（仅存压缩版）
  · 浏览模式 / 编辑模式双模式（后端持久化 + 可选密码解锁 + 编辑保护装饰器）
  · 人物关系 CRUD（配合前端 ECharts 力导向图，删除角色级联删除关系）
  · 世界观资料库 CRUD（富文本标记 / 剧透 / @角色引用 / 配图）
  · 最近浏览记录 / 今日随机角色 / 批量操作
  · 备份导出（zip = 全量 JSON + 图片资源）/ 导入恢复（覆盖/追加 + 进度通道 + 防 zip 炸弹）
  · 系统名称/副标题自定义（settings 表持久化）、编辑器草稿自动保存
  · 简单防并发：WAL + busy_timeout + 写事务重试（run_tx）

运行方式：python app.py  → 浏览器访问 http://127.0.0.1:5000
"""
import base64
import hashlib
import io
import json
import math
import os
import random
import re
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
import uuid
import zlib
import zipfile
from collections import Counter, defaultdict
from datetime import datetime
from functools import wraps

from flask import Flask, abort, jsonify, render_template, request, send_file, session
from PIL import Image, ImageOps, ImageSequence

from db import close_db, get_db, init_db

# ---------------------------------------------------------------------------
# 基础配置
# ---------------------------------------------------------------------------
# PyInstaller 打包环境的双根拆分：
#   BASE_DIR（数据根）= exe 所在目录，存放可写数据（data/、static/uploads/、backups/）；
#   ASSET_DIR（资源根）= 打包内只读资源（css/js/vendor/favicon/templates）。
# 源码环境两者同根，行为与历史版本完全一致。
if getattr(sys, "frozen", False):
    BASE_DIR = os.path.dirname(sys.executable)           # 数据根：exe 所在目录（可写）
    ASSET_DIR = getattr(sys, "_MEIPASS", BASE_DIR)       # 资源根：解包临时目录（只读）
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))
    ASSET_DIR = BASE_DIR
UPLOAD_DIR = os.path.join(BASE_DIR, "static", "uploads")   # 图片物理存储目录
FALLBACK_COLOR = "#8b7355"                                  # 全站默认主题棕（js 侧同款兜底色）
ALLOWED_EXT = {"jpg", "jpeg", "png", "gif", "webp"}        # 上传图片后缀白名单
STATUS_LIST = {"alive", "dead", "missing", "unknown"}      # 角色状态可选值


def valid_status(value, default="unknown"):
    """状态值合法化：非法/缺失时回退到 default（创建侧传 alive，导入/回滚侧传 unknown/原值）"""
    return value if value in STATUS_LIST else default


# 状态名长度上限（创建 / 新增 / 改态 / 导入归一化统一引用，杜绝三处口径分叉）
MAX_STATE_NAME_LEN = 30


def validate_state_name(value):
    """状态名校验（创建/新增/改态统一入口）：去首尾空白、非空、≤30 字。
    合法返回净化后的名称；非法（空 / 纯空白 / 超长 / 非字符串）返回 None，由调用端 400"""
    s = norm_name(value)
    if not s or len(s) > MAX_STATE_NAME_LEN:
        return None
    return s


# 角色名长度上限（创建 / 改名统一引用，与 validate_state_name 同范式）
MAX_CHAR_NAME_LEN = 100


def validate_char_name(value):
    """角色名校验（创建/改名统一入口）：去首尾空白、非空、≤100 字。
    合法返回净化后的名称；非法（空 / 纯空白 / 超长）返回 None，由调用端 400"""
    s = norm_name(value)
    if not s or len(s) > MAX_CHAR_NAME_LEN:
        return None
    return s


def normalize_state_name(value):
    """状态名归一化（导入/解析侧）：非空文本、去首尾空白、截断 30 字，兜底「默认状态」。
    与 validate_state_name 的区别：导入端不因单条名字超长拒绝整包，静默截断，
    调用方（角色包导入）应比对原长度给出 warning 提示用户"""
    return (value.strip() if isinstance(value, str) else "")[:MAX_STATE_NAME_LEN] or "默认状态"


def parse_archive_no(value):
    """档案编号解析：正整数 → int；空/非正/非法 → NULL（显示端回退角色 ID）"""
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    return n if n > 0 else None

MAX_EDGE = 1600        # 图片压缩：长边最大像素（等比缩放，不改变比例）
JPEG_QUALITY = 85      # 图片压缩质量
MAX_UPLOAD = 512 * 1024 * 1024     # 单次请求体上限 512MB（备份包可能较大）
MAX_ZIP_UNCOMPRESSED = 8 * 1024 ** 3   # 导入 zip 解压前总大小上限（防 zip 炸弹）
MAX_LOGS = 2000                    # 操作日志最多保留条数（超出自动淘汰最旧）
DEFAULT_BACKUP_DIR = os.path.join(BASE_DIR, "backups")   # 自动备份默认目录（设置为空时使用）

app = Flask(__name__, static_folder=None)   # 静态文件由下方自定义路由处理（兼容打包环境的双资源根）
app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD
app.json.ensure_ascii = False   # API 返回中文保持可读


def static_fs_path(rel):
    """相对 static/ 的文件在磁盘上的真实路径：数据根优先（用户上传的 uploads/ 在这里），
    资源根兜底（打包内置的 css/js/vendor/favicon）。源码环境两根相同，行为不变。"""
    rel = rel.replace("/", os.sep)
    for root in (BASE_DIR, ASSET_DIR):
        full = os.path.join(root, "static", rel)
        if os.path.isfile(full):
            return full
    return os.path.join(BASE_DIR, "static", rel)


@app.route("/static/<path:filename>")
def _static_files(filename):
    full = static_fs_path(filename)
    if os.path.isfile(full):
        return send_file(full)
    abort(404)


# 坏 JSON / 错误 Content-Type 统一转 JSON 响应：前端 api() 的 res.json() 才能读到
# 具体错误信息并 toast 出来，否则收到 Flask 默认 HTML 错误页只能提示「HTTP 400」。
# fail() 走 jsonify 元组不经过 abort()，全库无 abort 调用，此 handler 只会命中框架抛出的解析类错误
@app.errorhandler(400)
@app.errorhandler(415)
def _bad_json_request(e):
    return jsonify({"ok": False, "error": "请求体不是合法 JSON（%s）" % (e.description or e.name)}), e.code

# 会话密钥：用于“编辑模式密码解锁”状态；首次启动生成并持久化到 data/.secret
_SECRET_FILE = os.path.join(BASE_DIR, "data", ".secret")
os.makedirs(os.path.dirname(_SECRET_FILE), exist_ok=True)
if not os.path.exists(_SECRET_FILE):
    with open(_SECRET_FILE, "w", encoding="utf-8") as _f:
        _f.write(uuid.uuid4().hex)
with open(_SECRET_FILE, "r", encoding="utf-8") as _f:
    app.secret_key = _f.read().strip()

# 确保上传目录存在（characters 角色图 / world 资料图 / restore 备份恢复临时区）
for _sub in ("characters", "world", "restore"):
    os.makedirs(os.path.join(UPLOAD_DIR, _sub), exist_ok=True)

init_db()   # 启动时自动初始化数据表（表不存在才创建，幂等）
app.teardown_appcontext(close_db)   # 请求结束自动关闭数据库连接（未关闭的写事务会持锁阻塞后续写请求）


# ---------------------------------------------------------------------------
# 通用工具函数
# ---------------------------------------------------------------------------
def ok(data=None, msg="success"):
    """成功响应统一格式"""
    return jsonify({"ok": True, "data": data, "msg": msg})


def fail(msg, code=400):
    """失败响应统一格式"""
    return jsonify({"ok": False, "error": msg}), code


def nv(v):
    """空值规范化：'' 与 None 一律按 None 处理（非必填字段允许为空）"""
    return v if v not in (None, "") else None


def norm_name(v):
    """名称规范化：去首尾空白，纯空白视为空（None）；非字符串输入一律按 None 处理。
    标签 / 分组 / 角色 / 状态等所有名称入口统一使用（策略一致性，杜绝「看不见的空白名称」）"""
    s = nv(v)
    return s.strip() if isinstance(s, str) else None


def now_str():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def load_json():
    """解析 JSON body，区分「空 body」与「坏 JSON」：
    - 空 body（无请求体，如 PUT 部分更新）仍回 {}，保留「键缺失=保持原值」的既有语义；
    - 有 body 但解析失败（坏 JSON / 非 JSON Content-Type）→ get_json() 抛 400/415，
      由统一 errorhandler 转 {ok:false} JSON，杜绝坏 body 被静默吞成 {} 后当作合法空更新入库。
    """
    data = request.get_json(silent=True)
    if data is None and request.get_data(cache=True):
        request.get_json()   # 有 body 但解析失败：此处抛 BadRequest / UnsupportedMediaType
    return data or {}


def get_setting(key, default=None):
    """读取系统设置项（settings 表）"""
    row = get_db().execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row and row["value"] is not None else default


def set_setting(key, value):
    """写入系统设置项（UPSERT）"""
    db = get_db()
    db.execute(
        "INSERT INTO settings(key, value) VALUES(?,?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, str(value)))
    db.commit()


def set_progress(payload):
    """更新备份导入进度（写入 settings.import_progress，前端轮询读取）"""
    set_setting("import_progress", json.dumps(payload, ensure_ascii=False))


def run_tx(fn, retries=4):
    """
    简单防并发：写事务包装器
    · BEGIN IMMEDIATE 立即获取写锁，避免读写交错产生脏数据
    · 遇到 "database is locked"（快速连续点击所致）短暂等待后自动重试
    """
    db = get_db()
    for attempt in range(retries):
        try:
            db.execute("BEGIN IMMEDIATE")
            try:
                result = fn(db)
                db.commit()
                return result
            except Exception:
                db.rollback()
                raise
        except sqlite3.OperationalError as e:
            if "locked" in str(e).lower() and attempt < retries - 1:
                time.sleep(0.15 * (attempt + 1))
                continue
            raise


def require_edit(fn):
    """
    编辑保护装饰器：浏览模式为只读，所有写操作 API 必须处于编辑模式；
    另：设置了编辑密码时，未解锁会话（session.unlocked）一律拒绝写操作——
    密码不只保护「切换模式」，也保护实际写入（新会话/隐身窗口须先经 /api/unlock 解锁）
    """
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if request.method in ("POST", "PUT", "DELETE", "PATCH"):
            if (get_setting("edit_mode", "0") or "0") != "1":
                return fail("当前为浏览模式（只读），请到「系统设置」开启编辑模式后再执行此操作", 403)
            if get_setting("edit_password", "") and not session.get("unlocked"):
                return fail("编辑模式已启用密码保护，请先输入编辑密码解锁", 403)
        return fn(*args, **kwargs)
    return wrapper


def safe_download_name(name):
    """安全文件名：用于备份压缩包等下载命名，过滤 Windows 非法字符"""
    name = re.sub(r'[\\/:*?"<>|\r\n\s]+', "_", name or "").strip("_")
    return name or "角色档案"


# ---------------------------------------------------------------------------
# 人际关系（单向好感度）：独立于人物关系网络图，两套数据互不绑定
# ---------------------------------------------------------------------------
# 好感度区间标签默认值（文字/范围/配色可在设置页自定义；数值范围 -100 ~ 100）
DEFAULT_AFFECT_BINS = [
    {"label": "厌恶", "min": -100, "max": -1, "color": "#47617c"},
    {"label": "低好感", "min": 0, "max": 30, "color": "#5b88a5"},
    {"label": "普通", "min": 31, "max": 50, "color": "#8a9b6e"},
    {"label": "友好", "min": 51, "max": 70, "color": "#d9a13f"},
    {"label": "亲密", "min": 71, "max": 100, "color": "#c96a4e"},
]
# 人际关系分组默认名称（家人/恋人/朋友/同事/敌人/其他，可在设置页自定义）
DEFAULT_AFFECT_GROUPS = ["家人", "恋人", "朋友", "同事", "敌人", "师徒", "君臣", "上下级", "其他"]
# 保证始终可选的预设关系（用户自定义分组配置里缺了也会自动补上）
AFFECT_PRESET_EXTRA = ["师徒", "君臣", "上下级"]


def affect_bins():
    """读取好感度区间标签配置（非法 JSON 回退默认值）"""
    try:
        data = json.loads(get_setting("affect_bins", "") or "")
        if isinstance(data, list) and data:
            return data
    except (ValueError, TypeError):
        pass
    return DEFAULT_AFFECT_BINS


def affect_groups():
    """读取人际关系分组名称列表（非法 JSON 回退默认值）；
    始终补充「师徒/君臣/上下级」预设与「其他」兜底，保证预设选项恒定可选"""
    try:
        data = json.loads(get_setting("affect_groups", "") or "")
        if isinstance(data, list) and data:
            base = list(data)
        else:
            base = list(DEFAULT_AFFECT_GROUPS)
    except (ValueError, TypeError):
        base = list(DEFAULT_AFFECT_GROUPS)
    seen, out = set(), []
    for g in base:
        if g not in seen:
            seen.add(g)
            out.append(g)
    for g in AFFECT_PRESET_EXTRA:
        if g not in seen:
            seen.add(g)
            out.append(g)
    # 「其他」兜底恒定置末
    if "其他" in seen:
        out = [g for g in out if g != "其他"] + ["其他"]
    return out


def parse_aff_value(v):
    """好感度校验：仅允许 -100 ~ 100 整数，空值回退默认 50；非法返回 None"""
    if v in (None, ""):
        return 50
    try:
        v = int(str(v).strip())
    except (TypeError, ValueError):
        return None
    return v if -100 <= v <= 100 else None


def affection_rows(cid, state_id=None):
    """
    读取角色（指定状态）的人际关系。
    返回 (out, inn)：
      · out = TA（指定状态）对别人的好感（按 sort_order 排序；含目标角色状态标注）
      · inn = 别人对 TA（指定状态）的好感（to_state_id 匹配当前查看状态，供反向视图）
    端侧角色 Left Join（可能已被彻底删除，供前端标记「对方已删除」）。
    """
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    db = get_db()
    out = db.execute(
        "SELECT a.id, a.from_id, a.to_id, a.to_state_id, a.value, a.note, a.rel_group, a.sort_order, "
        "       a.created_at, c.name AS to_name, "
        "       COALESCE(NULLIF((SELECT s.cover FROM character_states s WHERE s.id=a.to_state_id), ''), "
        "                (SELECT s.cover FROM character_states s WHERE s.character_id=c.id AND s.is_default=1 LIMIT 1), "
        "                (SELECT ci.path FROM character_images ci JOIN character_albums al ON al.id=ci.album_id "
        "                 WHERE ci.character_id=c.id AND ci.deleted=0 AND al.deleted=0 AND ci.path IS NOT NULL "
        "                 ORDER BY al.sort_order, al.id, ci.sort_order, ci.id LIMIT 1)) AS to_cover, "
        "       COALESCE(NULLIF((SELECT s.status FROM character_states s WHERE s.id=a.to_state_id), ''), "
        "                (SELECT s.status FROM character_states s WHERE s.character_id=c.id AND s.is_default=1 LIMIT 1)) AS to_status, "
        "       (SELECT CASE WHEN s2.is_default=1 THEN NULL ELSE s2.name END "
        "        FROM character_states s2 WHERE s2.id=a.to_state_id) AS to_state_name, "
        "       c.deleted AS to_deleted "
        "FROM affections a LEFT JOIN characters c ON c.id = a.to_id "
        "WHERE a.from_id = ? AND a.state_id = ? ORDER BY a.sort_order, a.id", (cid, state_id)).fetchall()
    inn = db.execute(
        "SELECT a.id, a.from_id, a.to_id, a.to_state_id, a.value, a.note, a.rel_group, a.sort_order, "
        "       a.created_at, a.state_id AS from_state_id, c.name AS from_name, "
        "       COALESCE(NULLIF((SELECT s.cover FROM character_states s WHERE s.id=a.state_id), ''), "
        "                (SELECT s.cover FROM character_states s WHERE s.character_id=c.id AND s.is_default=1 LIMIT 1), "
        "                (SELECT ci.path FROM character_images ci JOIN character_albums al ON al.id=ci.album_id "
        "                 WHERE ci.character_id=c.id AND ci.deleted=0 AND al.deleted=0 AND ci.path IS NOT NULL "
        "                 ORDER BY al.sort_order, al.id, ci.sort_order, ci.id LIMIT 1)) AS from_cover, "
        "       COALESCE(NULLIF((SELECT s.status FROM character_states s WHERE s.id=a.state_id), ''), "
        "                (SELECT s.status FROM character_states s WHERE s.character_id=c.id AND s.is_default=1 LIMIT 1)) AS from_status, "
        "       (SELECT CASE WHEN s3.is_default=1 THEN NULL ELSE s3.name END "
        "        FROM character_states s3 WHERE s3.id=a.state_id) AS from_state_name, "
        "       c.deleted AS from_deleted "
        "FROM affections a LEFT JOIN characters c ON c.id = a.from_id "
        "WHERE a.to_id = ? AND a.to_state_id = ? ORDER BY c.name, a.value DESC",
        (cid, state_id)).fetchall()
    return [dict(r) for r in out], [dict(r) for r in inn]


def replace_affections(cid, items, state_id=None):
    """
    保存角色（指定状态）时整体替换 TA 的人际关系（None 表示不修改）。
    items: [{id?, to_id, to_state_id?, value, note, rel_group}]，按传入顺序重写 sort_order。
    对比更新：带 id 的更新、无 id 的插入、未提交的旧条目删除。
    校验：目标角色不可为自身 / 同一目标同一状态不可重复录入 / 好感度 -100~100 整数（空默认 50）；
    to_state_id 不属于目标角色或非法时回退对方默认状态（与 _resolve_state_id 同策略）。
    """
    if items is None:
        return
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    db = get_db()
    exist = {r["id"] for r in db.execute(
        "SELECT id FROM affections WHERE from_id=? AND state_id=?", (cid, state_id)).fetchall()}
    keep, seen = set(), set()
    for i, it in enumerate(items or []):
        to_id = it.get("to_id")
        try:
            to_id = int(to_id)
        except (TypeError, ValueError):
            raise ValueError("人际关系中存在无效的目标角色，请重新选择")
        if to_id == cid:
            raise ValueError("不能添加角色自身作为认识对象")
        to_state = _resolve_state_id(to_id, it.get("to_state_id"))   # 非法回退对方默认状态
        if (to_id, to_state) in seen:
            raise ValueError("同一目标角色的同一状态不可重复录入")
        seen.add((to_id, to_state))
        v = parse_aff_value(it.get("value"))
        if v is None:
            raise ValueError("好感度仅允许 -100 至 100 的整数（留空默认 50）")
        grp = (it.get("rel_group") or "").strip() or "其他"
        aid = it.get("id")
        try:
            aid = int(aid) if aid not in (None, "") else None
        except (TypeError, ValueError):
            aid = None
        if aid in exist:
            clash = db.execute(
                "SELECT 1 FROM affections WHERE from_id=? AND to_id=? AND state_id=? AND to_state_id=? "
                "AND id != ?", (cid, to_id, state_id, to_state, aid)).fetchone()
            if clash:
                raise ValueError("该目标角色的同一状态已存在好感记录，不可重复添加")
            db.execute(
                "UPDATE affections SET to_id=?, to_state_id=?, value=?, note=?, rel_group=?, sort_order=? "
                "WHERE id=?", (to_id, to_state, v, nv(it.get("note")), grp, i, aid))
            keep.add(aid)
        else:
            row = db.execute(
                "SELECT id FROM affections WHERE from_id=? AND to_id=? AND state_id=? AND to_state_id=?",
                (cid, to_id, state_id, to_state)).fetchone()
            if row:
                # 未携带 id 但目标记录已存在：视为更新该条（值留空已按默认 50 回落），不再拒绝
                db.execute(
                    "UPDATE affections SET value=?, note=?, rel_group=?, sort_order=? WHERE id=?",
                    (v, nv(it.get("note")), grp, i, row["id"]))
                keep.add(row["id"])
            else:
                cur = db.execute(
                    "INSERT INTO affections(from_id, to_id, state_id, to_state_id, value, note, rel_group, sort_order) "
                    "VALUES(?,?,?,?,?,?,?,?)",
                    (cid, to_id, state_id, to_state, v, nv(it.get("note")), grp, i))
                keep.add(cur.lastrowid)
    for aid in exist - keep:
        db.execute("DELETE FROM affections WHERE id=?", (aid,))


def delete_files(paths):
    """删除磁盘图片文件（逐个容错，文件已被手动删除时不报错）"""
    for p in paths or []:
        if not p:
            continue
        # 防路径穿越：只允许删除 uploads/ 下相对路径
        if not p.startswith("uploads/"):
            continue
        full = os.path.normpath(os.path.join(BASE_DIR, "static", p))
        if not full.startswith(os.path.normpath(UPLOAD_DIR)):
            continue
        if os.path.isfile(full):
            try:
                os.remove(full)
            except OSError:
                pass


# ---------------------------------------------------------------------------
# 操作日志（只记摘要，封顶 MAX_LOGS 条，避免数据库无限膨胀）
# ---------------------------------------------------------------------------
def add_log(op_type, target_type=None, target_id=None, summary=""):
    """记录一条关键操作日志（自动截断超长摘要，自动淘汰旧日志）"""
    db = get_db()
    db.execute(
        "INSERT INTO op_logs(op_type, target_type, target_id, summary) VALUES(?,?,?,?)",
        (op_type, target_type, target_id, (summary or "")[:200]))
    db.execute(
        "DELETE FROM op_logs WHERE id NOT IN "
        "(SELECT id FROM op_logs ORDER BY id DESC LIMIT ?)", (MAX_LOGS,))
    db.commit()


# ---------------------------------------------------------------------------
# 版本快照：每次保存角色 / 资料条目时自动留存一份完整数据
# ---------------------------------------------------------------------------
def snapshot_payload(target_type, tid, state_id=0):
    """组装快照完整数据（含全部关联信息；图集只存引用路径，不复制图片文件）
    character 快照：颗粒度细化到「角色-角色状态」，data 为该状态全套数据"""
    db = get_db()
    if target_type == "character":
        row = db.execute("SELECT * FROM characters WHERE id=?", (tid,)).fetchone()
        if not row:
            return None
        if not state_id:
            state_id = _state_default_id(db, tid)
        d = char_full(row, state_id)
        # 出场身份：记录该角色（指定状态）在全部有效合集内的身份标记（合集维度附属属性）
        d["collections"] = [dict(r) for r in db.execute(
            "SELECT cc.collection_id AS collection_id, col.name AS collection_name, "
            "       cc.role_tag AS role_tag "
            "FROM collection_characters cc JOIN collections col ON col.id=cc.collection_id "
            "WHERE cc.character_id=? AND cc.state_id=? AND col.deleted=0", (tid, state_id)).fetchall()]
        d["state_id"] = state_id
        return d
    if target_type == "branch":
        row = db.execute(
            "SELECT b.*, c.name AS character_name FROM story_branches b "
            "LEFT JOIN characters c ON c.id = b.character_id WHERE b.id=?", (tid,)).fetchone()
        if not row:
            return None
        return dict(row)
    if target_type == "chapter":
        row = db.execute(
            "SELECT ch.*, col.name AS collection_name FROM chapters ch "
            "LEFT JOIN collections col ON col.id = ch.collection_id WHERE ch.id=?", (tid,)).fetchone()
        if not row:
            return None
        return dict(row)
    row = db.execute("SELECT * FROM world_entries WHERE id=?", (tid,)).fetchone()
    if not row:
        return None
    d = dict(row)
    try:
        d["images"] = json.loads(d.get("images") or "[]")
    except (ValueError, TypeError):
        d["images"] = []
    # 多图集纳入快照（旧快照无 albums 键，回滚不触碰图集）
    d["albums"] = _world_albums_payload(db, tid)
    return d


# 快照存储策略：
#   · zlib 压缩：JSON 长度 ≥ SNAP_ZLIB_MIN 且压缩收益 ≥ SNAP_ZLIB_GAIN 时启用，
#     存储格式为 "ZLIB1:" 前缀 + base64(zlib)；旧快照（无前缀）按纯 JSON 兼容读取；
#   · 时间衰减：每次落快照后，对同对象（+状态）超过 7 天的快照按「天」抽样，
#     每天仅保留最新一条，近 7 天全部保留（在 snapshot_limit 条数修剪之前执行）。
SNAP_ZLIB_PREFIX = "ZLIB1:"
SNAP_ZLIB_MIN = 2048       # JSON 字节数低于该阈值不压缩（小快照压缩得不偿失）
SNAP_ZLIB_GAIN = 0.2       # 压缩后体积收益不足 20% 不压缩（base64 有 33% 膨胀）
SNAP_DECAY_DAYS = 7        # 近 N 天全保留，更早按天抽样


def _snap_encode(data_json):
    """按需 zlib 压缩快照 JSON（收益不足时原样返回，兼容读取端）"""
    if len(data_json) < SNAP_ZLIB_MIN:
        return data_json
    try:
        packed = base64.b64encode(zlib.compress(data_json.encode("utf-8"), 9)).decode("ascii")
    except Exception:
        return data_json
    if len(packed) >= len(data_json) * (1 - SNAP_ZLIB_GAIN):
        return data_json
    return SNAP_ZLIB_PREFIX + packed


def _snap_decode(stored):
    """还原快照 JSON（兼容无前缀的纯 JSON 旧快照）"""
    if isinstance(stored, str) and stored.startswith(SNAP_ZLIB_PREFIX):
        try:
            return zlib.decompress(base64.b64decode(stored[len(SNAP_ZLIB_PREFIX):])).decode("utf-8")
        except Exception:
            return "{}"
    return stored


def make_snapshot(target_type, tid, state_id=0):
    """保存一次版本快照，并按「时间衰减抽样 + snapshot_limit 条数」自动修剪该对象（+状态）的旧快照"""
    try:
        data = snapshot_payload(target_type, tid, state_id=state_id)
        if data is None:
            return
        db = get_db()
        row = db.execute(
            "SELECT COALESCE(MAX(version_no),0) AS m FROM version_snapshots "
            "WHERE target_type=? AND target_id=? AND state_id=?",
            (target_type, tid, state_id)).fetchone()
        no = (row["m"] or 0) + 1
        db.execute(
            "INSERT INTO version_snapshots(target_type, target_id, state_id, version_no, data, created_at) "
            "VALUES(?,?,?,?,?,?)",
            (target_type, tid, state_id, no, _snap_encode(json.dumps(data, ensure_ascii=False)), now_str()))
        # —— 时间衰减：近 7 天全保留；更早的按天抽样（每天仅保留最新一条）——
        decay_cut = f"datetime('now','localtime','-{SNAP_DECAY_DAYS} day')"
        scope = "target_type=? AND target_id=? AND state_id=?"
        sargs = [target_type, tid, state_id]
        db.execute(
            f"DELETE FROM version_snapshots WHERE {scope} "
            f"  AND created_at < {decay_cut} "
            "  AND id NOT IN (SELECT MAX(id) FROM version_snapshots "
            f"    WHERE {scope} AND created_at < {decay_cut} "
            "    GROUP BY substr(created_at, 1, 10))",
            sargs + sargs)
        try:
            limit = max(1, int(get_setting("snapshot_limit", "30") or "30"))
        except ValueError:
            limit = 30
        db.execute(
            "DELETE FROM version_snapshots WHERE target_type=? AND target_id=? AND state_id=? AND id NOT IN "
            "(SELECT id FROM version_snapshots WHERE target_type=? AND target_id=? AND state_id=? "
            " ORDER BY version_no DESC LIMIT ?)",
            (target_type, tid, state_id, target_type, tid, state_id, limit))
        db.commit()
    except sqlite3.Error:
        # 快照失败不阻断正常保存流程
        pass


def list_snapshots(target_type, tid, state_id=None):
    if state_id is None:
        rows = get_db().execute(
            "SELECT id, version_no, created_at, state_id FROM version_snapshots "
            "WHERE target_type=? AND target_id=? ORDER BY version_no DESC",
            (target_type, tid)).fetchall()
    else:
        rows = get_db().execute(
            "SELECT id, version_no, created_at, state_id FROM version_snapshots "
            "WHERE target_type=? AND target_id=? AND state_id=? ORDER BY version_no DESC",
            (target_type, tid, state_id)).fetchall()
    return [dict(r) for r in rows]


def get_snapshot(vid):
    """读取单条快照（data 字段已按存储格式透明解压，调用方拿到的一律是 JSON 字符串）"""
    row = get_db().execute("SELECT * FROM version_snapshots WHERE id=?", (vid,)).fetchone()
    if row is None:
        return None
    d = dict(row)
    d["data"] = _snap_decode(d.get("data"))
    return d


# ---------------------------------------------------------------------------
# 回收站：软删除 / 恢复 / 彻底删除
# ---------------------------------------------------------------------------
# 回收站类型 → (表名, 中文名)
RECYCLE_TYPES = {
    "character": ("characters", "角色"),
    "group": ("story_groups", "分组"),
    "relation": ("relations", "关系"),
    "world": ("world_entries", "资料条目"),
    "world_album": ("world_albums", "世界观图集"),
    "collection": ("collections", "故事合集"),
    "chapter": ("chapters", "章节"),
}


def soft_delete_character(cid):
    """软删除角色：保留全部档案数据；关联的有效关系一并软删除（双方都恢复后可自动回来）"""
    ts = now_str()

    def _do(db):
        db.execute("UPDATE characters SET deleted=1, deleted_at=? WHERE id=? AND deleted=0", (ts, cid))
        db.execute(
            "UPDATE relations SET deleted=1, deleted_at=? "
            "WHERE deleted=0 AND (from_id=? OR to_id=?)", (ts, cid, cid))
    run_tx(_do)


def soft_delete_row(table, rid):
    """软删除分组 / 关系 / 资料条目（关联行与图片文件保留）"""
    db = get_db()
    db.execute(f"UPDATE {table} SET deleted=1, deleted_at=? WHERE id=? AND deleted=0",
               (now_str(), rid))
    db.commit()


def _recycle_characters(db, q):
    sql = ("SELECT id, name, deleted_at, status FROM characters "
           "WHERE deleted=1 AND (?='' OR name LIKE ? ESCAPE '\\') ORDER BY deleted_at DESC, id DESC")
    like = f"%{q}%"
    return [{"type": "character", "id": r["id"], "name": r["name"],
             "deleted_at": r["deleted_at"], "extra": ("状态：%s" % r["status"])}
            for r in db.execute(sql, (q, like)).fetchall()]


def _recycle_groups(db, q):
    sql = ("SELECT id, name, deleted_at FROM story_groups "
           "WHERE deleted=1 AND (?='' OR name LIKE ? ESCAPE '\\') ORDER BY deleted_at DESC, id DESC")
    like = f"%{q}%"
    return [{"type": "group", "id": r["id"], "name": r["name"], "deleted_at": r["deleted_at"],
             "extra": "故事分组"} for r in db.execute(sql, (q, like)).fetchall()]


def _recycle_relations(db, q):
    sql = (
        "SELECT r.id, r.deleted_at, r.description, r.bidirectional, "
        "       a.name AS from_name, b.name AS to_name "
        "FROM relations r "
        "LEFT JOIN characters a ON a.id=r.from_id "
        "LEFT JOIN characters b ON b.id=r.to_id "
        "WHERE r.deleted=1 AND (?='' OR IFNULL(r.description,'') LIKE ? ESCAPE '\\') "
        "ORDER BY r.deleted_at DESC, r.id DESC")
    like = f"%{q}%"
    out = []
    for r in db.execute(sql, (q, like)).fetchall():
        arrow = "↔" if r["bidirectional"] else "→"
        nm = r["description"] or "（未命名关系）"
        out.append({"type": "relation", "id": r["id"], "name": nm, "deleted_at": r["deleted_at"],
                    "extra": "%s %s %s" % (r["from_name"] or "？", arrow, r["to_name"] or "？")})
    return out


def _recycle_world(db, q):
    sql = ("SELECT id, title, deleted_at FROM world_entries "
           "WHERE deleted=1 AND (?='' OR IFNULL(title,'') LIKE ? ESCAPE '\\') "
           "ORDER BY deleted_at DESC, id DESC")
    like = f"%{q}%"
    return [{"type": "world", "id": r["id"], "name": r["title"] or "未命名资料",
             "deleted_at": r["deleted_at"], "extra": "世界观资料"}
            for r in db.execute(sql, (q, like)).fetchall()]


def _recycle_world_albums(db, q):
    sql = ("SELECT a.id, a.name, a.deleted_at, w.title AS world_title "
           "FROM world_albums a LEFT JOIN world_entries w ON w.id = a.world_id "
           "WHERE a.deleted=1 AND (?='' OR IFNULL(a.name,'') LIKE ? ESCAPE '\\') "
           "ORDER BY a.deleted_at DESC, a.id DESC")
    like = f"%{q}%"
    return [{"type": "world_album", "id": r["id"],
             "name": r["name"] or "未命名图集",
             "deleted_at": r["deleted_at"],
             "extra": "世界观图集 · " + (r["world_title"] or "所属条目已删除")}
            for r in db.execute(sql, (q, like)).fetchall()]


def _recycle_collections(db, q):
    sql = ("SELECT id, name, deleted_at FROM collections "
           "WHERE deleted=1 AND (?='' OR IFNULL(name,'') LIKE ? ESCAPE '\\') "
           "ORDER BY deleted_at DESC, id DESC")
    like = f"%{q}%"
    out = []
    for r in db.execute(sql, (q, like)).fetchall():
        n = db.execute(
            "SELECT COUNT(*) c FROM chapters WHERE collection_id=?", (r["id"],)).fetchone()["c"]
        out.append({"type": "collection", "id": r["id"], "name": r["name"] or "未命名合集",
                    "deleted_at": r["deleted_at"], "extra": "故事合集 · %d 章" % n})
    return out


def _recycle_chapters(db, q):
    sql = ("SELECT ch.id, ch.title, ch.deleted_at, col.name AS col_name "
           "FROM chapters ch LEFT JOIN collections col ON col.id = ch.collection_id "
           "WHERE ch.deleted=1 AND (?='' OR IFNULL(ch.title,'') LIKE ? ESCAPE '\\' OR IFNULL(col.name,'') LIKE ? ESCAPE '\\') "
           "ORDER BY ch.deleted_at DESC, ch.id DESC")
    like = f"%{q}%"
    return [{"type": "chapter", "id": r["id"], "name": r["title"] or "未命名章节",
             "deleted_at": r["deleted_at"],
             "extra": "章节 · %s" % (r["col_name"] or "合集已删除")}
            for r in db.execute(sql, (q, like, like)).fetchall()]


def list_recycle(typ="", q=""):
    # W4 修复（2026-10-10）：回收站关键词搜索统一 LIKE 转义（防 %/_ 通配符语义泄漏），
    # 与全局搜索 /api/search 的 _like_escape 口径一致；空串判断不受影响（转义不改变空串）
    q = _like_escape(q or "")
    db = get_db()
    builders = {"character": _recycle_characters, "group": _recycle_groups,
                "relation": _recycle_relations, "world": _recycle_world,
                "world_album": _recycle_world_albums,
                "collection": _recycle_collections, "chapter": _recycle_chapters}
    if typ in builders:
        return builders[typ](db, q)
    items = []
    for fn in builders.values():
        items.extend(fn(db, q))
    items.sort(key=lambda x: x.get("deleted_at") or "", reverse=True)
    return items


def restore_item(typ, rid):
    """从回收站恢复单条；返回 (ok, msg)"""
    db = get_db()
    ts = now_str()
    if typ == "character":
        row = db.execute("SELECT id FROM characters WHERE id=? AND deleted=1", (rid,)).fetchone()
        if not row:
            return False, "该角色不在回收站中（可能已被彻底删除）"
        # 角色名唯一性：现存档案中已有同名角色时阻止恢复（与分组恢复同名拦截策略一致）
        cur_name = db.execute("SELECT name FROM characters WHERE id=?", (rid,)).fetchone()["name"]
        clash = db.execute(
            "SELECT id FROM characters WHERE name=? AND deleted=0 AND id<>?",
            (cur_name, rid)).fetchone()
        if clash:
            return False, ("已存在同名角色「%s」（#%s），无法恢复；请先将现存同名角色改名，"
                           "或彻底删除回收站中的该角色后再恢复" % (cur_name, clash["id"]))

        def _do(d):
            d.execute("UPDATE characters SET deleted=0, deleted_at=NULL WHERE id=?", (rid,))
            # 恢复「双方角色都已在库」的关联关系（对方仍在回收站的关系等其恢复后再自动回来）
            d.execute(
                "UPDATE relations SET deleted=0, deleted_at=NULL WHERE deleted=1 "
                "AND (from_id=? OR to_id=?) "
                "AND NOT EXISTS (SELECT 1 FROM characters c WHERE c.id=relations.from_id AND c.deleted=1) "
                "AND NOT EXISTS (SELECT 1 FROM characters c WHERE c.id=relations.to_id AND c.deleted=1)",
                (rid, rid))
        run_tx(_do)
        return True, "角色及其标签、分组、属性已恢复，关联人物关系按双方在库情况恢复"

    if typ == "group":
        row = db.execute("SELECT name FROM story_groups WHERE id=? AND deleted=1", (rid,)).fetchone()
        if not row:
            return False, "该分组不在回收站中"
        clash = db.execute(
            "SELECT id FROM story_groups WHERE name=? AND deleted=0", (row["name"],)).fetchone()
        if clash:
            return False, "已存在同名分组「%s」，请先改名或彻底删除回收站中的旧分组" % row["name"]
        db.execute("UPDATE story_groups SET deleted=0, deleted_at=NULL WHERE id=?", (rid,))
        db.commit()
        return True, "分组及其角色归属已恢复"

    if typ == "relation":
        row = db.execute("SELECT * FROM relations WHERE id=? AND deleted=1", (rid,)).fetchone()
        if not row:
            return False, "该关系不在回收站中"
        a = db.execute("SELECT deleted FROM characters WHERE id=?", (row["from_id"],)).fetchone()
        b = db.execute("SELECT deleted FROM characters WHERE id=?", (row["to_id"],)).fetchone()
        if not a or not b or a["deleted"] or b["deleted"]:
            return False, "关系两端的角色尚未全部恢复，无法恢复该关系"
        db.execute("UPDATE relations SET deleted=0, deleted_at=NULL WHERE id=?", (rid,))
        db.commit()
        return True, "人物关系已恢复"

    if typ == "world":
        row = db.execute("SELECT id FROM world_entries WHERE id=? AND deleted=1", (rid,)).fetchone()
        if not row:
            return False, "该资料条目不在回收站中"
        db.execute("UPDATE world_entries SET deleted=0, deleted_at=NULL WHERE id=?", (rid,))
        # 图集与图片随条目一并还原
        db.execute("UPDATE world_albums SET deleted=0, deleted_at=NULL WHERE world_id=? AND deleted=1", (rid,))
        db.execute("UPDATE world_images SET deleted=0, deleted_at=NULL WHERE world_id=? AND deleted=1", (rid,))
        db.commit()
        return True, "资料条目（含图集）已恢复"

    if typ == "world_album":
        row = db.execute("SELECT world_id, name FROM world_albums WHERE id=? AND deleted=1", (rid,)).fetchone()
        if not row:
            return False, "该图集不在回收站中"
        owner = db.execute("SELECT deleted FROM world_entries WHERE id=?", (row["world_id"],)).fetchone()
        if owner and owner["deleted"]:
            return False, "所属资料条目仍在回收站中，请先恢复条目"
        db.execute("UPDATE world_albums SET deleted=0, deleted_at=NULL WHERE id=?", (rid,))
        db.execute("UPDATE world_images SET deleted=0, deleted_at=NULL WHERE album_id=? AND deleted=1", (rid,))
        db.commit()
        return True, "世界观图集（含图片与标注）已恢复"

    if typ == "collection":
        row = db.execute("SELECT name FROM collections WHERE id=? AND deleted=1", (rid,)).fetchone()
        if not row:
            return False, "该故事合集不在回收站中"
        n = db.execute("SELECT COUNT(*) c FROM collections WHERE deleted=0").fetchone()["c"]
        if n >= MAX_COLLECTIONS:
            return False, "当前正常合集数量已达上限（%d），无法恢复" % MAX_COLLECTIONS
        db.execute("UPDATE collections SET deleted=0, deleted_at=NULL WHERE id=?", (rid,))
        db.commit()
        return True, "故事合集及其全部章节已恢复"

    if typ == "chapter":
        row = db.execute("SELECT collection_id FROM chapters WHERE id=? AND deleted=1", (rid,)).fetchone()
        if not row:
            return False, "该章节不在回收站中"
        col = db.execute("SELECT deleted FROM collections WHERE id=?", (row["collection_id"],)).fetchone()
        if not col:
            return False, "所属合集已不存在，无法恢复该章节"
        if col["deleted"]:
            return False, "所属合集在回收站中，请先恢复该合集"
        db.execute("UPDATE chapters SET deleted=0, deleted_at=NULL WHERE id=?", (rid,))
        db.commit()
        return True, "章节已恢复"
    return False, "未知的回收站类型"


def _purge_character(db, cid):
    """物理删除角色全部数据库记录（调用方负责事务与磁盘文件处理），返回候选图片路径"""
    paths = [r["path"] for r in db.execute(
        "SELECT path FROM character_images WHERE character_id=?", (cid,)).fetchall() if r["path"]]
    # 各状态封面也纳入候选图片路径（角色主表 cover 遗留列镜像默认状态，一并收集）
    for r in db.execute(
            "SELECT cover FROM character_states WHERE character_id=?", (cid,)).fetchall():
        if r["cover"]:
            paths.append(r["cover"])
    cover = db.execute("SELECT cover FROM characters WHERE id=?", (cid,)).fetchone()
    if cover and cover["cover"]:
        paths.append(cover["cover"])
    for t in ("relations", "character_images", "character_albums", "character_attrs",
              "character_tags", "character_groups", "visit_logs", "character_states"):
        col = "character_id" if t != "relations" else None
        if col:
            db.execute(f"DELETE FROM {t} WHERE character_id=?", (cid,))
        else:
            db.execute("DELETE FROM relations WHERE from_id=? OR to_id=?", (cid, cid))
    # 合集-角色绑定随之失效（相关故事栏目不再展示已删除角色）
    db.execute("DELETE FROM collection_characters WHERE character_id=?", (cid,))
    # 出场登记随角色清理（提及索引不得残留指向已删角色的幽灵项）；
    # 自定义连线按 from/to 双端清理，与 relations 口径一致
    db.execute("DELETE FROM collection_char_appearances WHERE character_id=?", (cid,))
    db.execute("DELETE FROM collection_graph_edges WHERE from_char=? OR to_char=?", (cid, cid))
    # 世界观-角色绑定随之失效（角色页/世界观页软索引清理）
    db.execute("DELETE FROM world_chars WHERE character_id=?", (cid,))
    # 草稿已按「角色-状态」分 key 缓存：char_<cid> 与 char_<cid>_s<sid> 一并清理
    db.execute("DELETE FROM drafts WHERE draft_key=? OR draft_key LIKE ?", (f"char_{cid}", f"char_{cid}_%"))
    # P1-B4 修复（2026-10-10）：故事分支行、branch 快照与好感记录此前未随角色
    # 彻底删除而清理，残留孤儿数据（回收站不可见、无法清理；与 _purge_collection
    # 清 chapter 快照、_purge_world 清 world 快照的既有口径对齐）。
    # branch 快照必须在分支行删除前按行 id 清除（子查询依赖分支行存在）；
    # 好感按 from/to 双向清除，与 relations 口径一致，不误删他方好感。
    db.execute(
        "DELETE FROM version_snapshots WHERE target_type='branch' AND target_id IN "
        "(SELECT id FROM story_branches WHERE character_id=?)", (cid,))
    db.execute("DELETE FROM story_branches WHERE character_id=?", (cid,))
    db.execute("DELETE FROM affections WHERE from_id=? OR to_id=?", (cid, cid))
    db.execute("DELETE FROM version_snapshots WHERE target_type='character' AND target_id=?", (cid,))
    db.execute("DELETE FROM characters WHERE id=?", (cid,))
    return paths


def _purge_world(db, wid):
    row = db.execute("SELECT images FROM world_entries WHERE id=?", (wid,)).fetchone()
    paths = []
    if row and row["images"]:
        try:
            paths = [p for p in json.loads(row["images"]) if p]
        except (ValueError, TypeError):
            paths = []
    # 多图集图片文件一并纳入候选（磁盘删除由调用方二次确认后执行）
    for r in db.execute("SELECT path FROM world_images WHERE world_id=?", (wid,)).fetchall():
        if r["path"]:
            paths.append(r["path"])
    # 世界观物理删除：彻底解除合集/角色绑定（软关联索引失效），
    # 图集/图片表记录随条目一并物理删除
    db.execute("DELETE FROM world_images WHERE world_id=?", (wid,))
    db.execute("DELETE FROM world_albums WHERE world_id=?", (wid,))
    db.execute("DELETE FROM collection_worlds WHERE world_id=?", (wid,))
    db.execute("DELETE FROM world_chars WHERE world_id=?", (wid,))
    db.execute("DELETE FROM version_snapshots WHERE target_type='world' AND target_id=?", (wid,))
    db.execute("DELETE FROM world_entries WHERE id=?", (wid,))
    return paths


def _purge_world_album(db, aid):
    """物理删除单个世界观图集（图片文件纳入候选路径，调用方负责确认删盘）"""
    alb = db.execute("SELECT world_id FROM world_albums WHERE id=? AND deleted=1", (aid,)).fetchone()
    if not alb:
        return None
    paths = [r["path"] for r in db.execute(
        "SELECT path FROM world_images WHERE album_id=? AND deleted=1", (aid,)).fetchall() if r["path"]]
    db.execute("DELETE FROM world_images WHERE album_id=?", (aid,))
    db.execute("DELETE FROM world_albums WHERE id=?", (aid,))
    return paths


def _purge_collection(db, cid):
    """物理删除合集：连带删除全部章节（含章节快照）与角色/世界观绑定；封面文件列入候选清理"""
    db.execute(
        "DELETE FROM version_snapshots WHERE target_type='chapter' AND target_id IN "
        "(SELECT id FROM chapters WHERE collection_id=?)", (cid,))
    db.execute("DELETE FROM chapters WHERE collection_id=?", (cid,))
    db.execute("DELETE FROM collection_characters WHERE collection_id=?", (cid,))
    db.execute("DELETE FROM collection_worlds WHERE collection_id=?", (cid,))
    # 出场登记 / 自定义连线 / 阅读日志随合集一并清理，不得残留指向已删合集/章节的孤儿行
    db.execute("DELETE FROM collection_char_appearances WHERE collection_id=?", (cid,))
    db.execute("DELETE FROM collection_graph_edges WHERE collection_id=?", (cid,))
    db.execute("DELETE FROM collection_read_logs WHERE collection_id=?", (cid,))
    db.execute("DELETE FROM drafts WHERE draft_key=?", (f"col_{cid}",))
    cover = db.execute("SELECT cover FROM collections WHERE id=?", (cid,)).fetchone()
    db.execute("DELETE FROM collections WHERE id=?", (cid,))
    paths = []
    if cover and cover["cover"]:
        paths.append(cover["cover"])
    return paths


def purge_item(typ, rid):
    """彻底删除单条；返回候选图片路径（尚未确认是否删除磁盘文件）"""
    db = get_db()
    paths = []
    if typ == "character":
        if not db.execute("SELECT 1 FROM characters WHERE id=? AND deleted=1", (rid,)).fetchone():
            return None, "角色不在回收站中，无法彻底删除"
        paths = run_tx(lambda d: _purge_character(d, rid))
    elif typ == "group":
        if not db.execute("SELECT 1 FROM story_groups WHERE id=? AND deleted=1", (rid,)).fetchone():
            return None, "分组不在回收站中，无法彻底删除"
        def _pg(d):
            d.execute("DELETE FROM character_groups WHERE group_id=?", (rid,))
            d.execute("DELETE FROM story_groups WHERE id=?", (rid,))
        run_tx(_pg)
    elif typ == "relation":
        if not db.execute("SELECT 1 FROM relations WHERE id=? AND deleted=1", (rid,)).fetchone():
            return None, "关系不在回收站中，无法彻底删除"
        db.execute("DELETE FROM relations WHERE id=?", (rid,))
        db.commit()
    elif typ == "world":
        if not db.execute(
                "SELECT 1 FROM world_entries WHERE id=? AND deleted=1", (rid,)).fetchone():
            return None, "资料条目不在回收站中，无法彻底删除"
        paths = run_tx(lambda d: _purge_world(d, rid))
    elif typ == "world_album":
        if not db.execute(
                "SELECT 1 FROM world_albums WHERE id=? AND deleted=1", (rid,)).fetchone():
            return None, "图集不在回收站中，无法彻底删除"
        got = run_tx(lambda d: _purge_world_album(d, rid))
        if got is None:
            return None, "图集不在回收站中，无法彻底删除"
        paths = got
    elif typ == "collection":
        if not db.execute(
                "SELECT 1 FROM collections WHERE id=? AND deleted=1", (rid,)).fetchone():
            return None, "故事合集不在回收站中，无法彻底删除"
        # 删除前收集全部章节正文插图（全局引用比对在 orphan_files 中完成，
        # 克隆合集/其他章节共享的文件实例不会被误删）
        rows = db.execute(
            "SELECT content FROM chapters WHERE collection_id=? AND content LIKE '%[img]%'",
            (rid,)).fetchall()
        img_paths = [p for r in rows for p in CHAPTER_IMG_RE.findall(r["content"] or "")]
        paths = run_tx(lambda d: _purge_collection(d, rid)) + img_paths
    elif typ == "chapter":
        if not db.execute(
                "SELECT 1 FROM chapters WHERE id=? AND deleted=1", (rid,)).fetchone():
            return None, "章节不在回收站中，无法彻底删除"
        row = db.execute("SELECT content FROM chapters WHERE id=?", (rid,)).fetchone()
        img_paths = CHAPTER_IMG_RE.findall(row["content"] or "") if row else []
        def _pch(d):
            d.execute("DELETE FROM version_snapshots WHERE target_type='chapter' AND target_id=?", (rid,))
            d.execute("DELETE FROM chapters WHERE id=?", (rid,))
        run_tx(_pch)
        paths = paths + img_paths
    else:
        return None, "未知的回收站类型"
    return orphan_files(paths), None


def _all_referenced_paths(db):
    """收集数据库当前全部图片引用路径（含回收站中的角色/资料，恢复后仍需要这些图）"""
    refs = set()
    for r in db.execute("SELECT path FROM character_images WHERE path IS NOT NULL").fetchall():
        refs.add(r["path"])
    for r in db.execute("SELECT cover FROM characters WHERE cover IS NOT NULL").fetchall():
        refs.add(r["cover"])
    # 各状态封面（真实封面存储列，characters.cover 为遗留镜像）
    for r in db.execute("SELECT cover FROM character_states WHERE cover IS NOT NULL").fetchall():
        refs.add(r["cover"])
    for r in db.execute("SELECT images FROM world_entries").fetchall():
        try:
            refs.update(p for p in json.loads(r["images"] or "[]") if p)
        except (ValueError, TypeError):
            pass
    for r in db.execute("SELECT custom_cover FROM story_groups WHERE custom_cover IS NOT NULL").fetchall():
        refs.add(r["custom_cover"])
    for r in db.execute("SELECT cover FROM collections WHERE cover IS NOT NULL").fetchall():
        refs.add(r["cover"])
    # 章节正文内嵌插图（含软删除章节：恢复后仍需这些图；克隆合集可能共享同一文件）
    for r in db.execute("SELECT content FROM chapters WHERE content LIKE '%[img]%'").fetchall():
        refs.update(CHAPTER_IMG_RE.findall(r["content"]))
    return refs


def orphan_files(paths):
    """从候选路径中筛出「数据库中已无任何引用」的图片（供前端确认后再删磁盘文件）"""
    if not paths:
        return []
    refs = _all_referenced_paths(get_db())
    out, seen = [], set()
    for p in paths:
        if p and p not in refs and p not in seen:
            seen.add(p)
            out.append(p)
    return out


# ---------------------------------------------------------------------------
# 数据完整性校验 / 一键修复（只清理数据库引用，绝不主动删除磁盘图片）
# ---------------------------------------------------------------------------
def _disk_missing(path):
    """图片相对路径在磁盘上是否丢失"""
    if not path or not str(path).startswith("uploads/"):
        return False
    return not os.path.isfile(os.path.join(BASE_DIR, "static", path.replace("/", os.sep)))


def run_integrity_check(repair=False):
    """
    扫描数据完整性问题：磁盘图片丢失、孤立外键、失效关联、脏数据。
    repair=True 时执行修复（仅数据库层面），返回结构化报告。
    """
    db = get_db()
    issues, fixed = {}, {}

    def add(bucket, n=1):
        if n <= 0:
            return
        issues[bucket] = issues.get(bucket, 0) + n

    def done(bucket, n=1):
        if n <= 0:
            return
        fixed[bucket] = fixed.get(bucket, 0) + n

    LABELS = {
        "missing_char_cover": "角色封面图片丢失",
        "missing_char_image": "角色图集图片丢失",
        "missing_world_image": "资料配图丢失",
        "orphan_relation": "孤立关系（指向不存在的角色）",
        "orphan_tag_link": "失效标签关联",
        "orphan_group_link": "失效分组关联",
        "orphan_image_row": "孤立图集记录（角色不存在）",
        "orphan_attr_row": "孤立属性记录（角色不存在）",
        "orphan_visit": "孤立浏览记录",
    }

    # ① 磁盘图片丢失：角色封面
    bad_covers = [r["id"] for r in db.execute(
        "SELECT id, cover FROM characters WHERE deleted=0 AND cover IS NOT NULL AND cover!=''").fetchall()
        if _disk_missing(r["cover"])]
    add("missing_char_cover", len(bad_covers))
    if repair and bad_covers:
        db.executemany("UPDATE characters SET cover=NULL WHERE id=?", [(i,) for i in bad_covers])
        done("missing_char_cover", len(bad_covers))

    # ② 磁盘图片丢失：角色图集
    bad_img_rows = db.execute(
        "SELECT ci.id, ci.path FROM character_images ci "
        "JOIN characters c ON c.id=ci.character_id "
        "WHERE c.deleted=0 AND ci.path IS NOT NULL AND ci.path!=''").fetchall()
    bad_imgs = [r["id"] for r in bad_img_rows if _disk_missing(r["path"])]
    add("missing_char_image", len(bad_imgs))
    if repair and bad_imgs:
        db.executemany("DELETE FROM character_images WHERE id=?", [(i,) for i in bad_imgs])
        done("missing_char_image", len(bad_imgs))

    # ③ 磁盘图片丢失：资料配图（从 JSON 中剔除丢失项）
    bad_world = 0
    for r in db.execute("SELECT id, images FROM world_entries WHERE deleted=0").fetchall():
        try:
            imgs = json.loads(r["images"] or "[]")
        except (ValueError, TypeError):
            continue
        kept = [p for p in imgs if not _disk_missing(p)]
        if len(kept) != len(imgs):
            bad_world += len(imgs) - len(kept)
            if repair:
                db.execute("UPDATE world_entries SET images=? WHERE id=?",
                           (json.dumps(kept, ensure_ascii=False), r["id"]))
    add("missing_world_image", bad_world)
    if repair:
        done("missing_world_image", bad_world)

    # ④ 孤立关系：任一端角色物理不存在（含已软删除关系也一并清理）
    n = db.execute(
        "SELECT COUNT(*) AS c FROM relations WHERE "
        "from_id NOT IN (SELECT id FROM characters) OR to_id NOT IN (SELECT id FROM characters)"
    ).fetchone()["c"]
    add("orphan_relation", n)
    if repair and n:
        db.execute(
            "DELETE FROM relations WHERE "
            "from_id NOT IN (SELECT id FROM characters) OR to_id NOT IN (SELECT id FROM characters)")
        done("orphan_relation", n)

    # ⑤ 失效标签 / 分组关联
    n = db.execute(
        "SELECT COUNT(*) AS c FROM character_tags WHERE tag_id NOT IN (SELECT id FROM tags)"
    ).fetchone()["c"]
    add("orphan_tag_link", n)
    if repair and n:
        db.execute("DELETE FROM character_tags WHERE tag_id NOT IN (SELECT id FROM tags)")
        done("orphan_tag_link", n)

    n = db.execute(
        "SELECT COUNT(*) AS c FROM character_groups WHERE group_id NOT IN (SELECT id FROM story_groups)"
    ).fetchone()["c"]
    add("orphan_group_link", n)
    if repair and n:
        db.execute("DELETE FROM character_groups WHERE group_id NOT IN (SELECT id FROM story_groups)")
        done("orphan_group_link", n)

    # ⑥ 孤立图集 / 属性记录
    n = db.execute(
        "SELECT COUNT(*) AS c FROM character_images WHERE character_id NOT IN (SELECT id FROM characters)"
    ).fetchone()["c"]
    add("orphan_image_row", n)
    if repair and n:
        db.execute("DELETE FROM character_images WHERE character_id NOT IN (SELECT id FROM characters)")
        done("orphan_image_row", n)

    n = db.execute(
        "SELECT COUNT(*) AS c FROM character_attrs WHERE character_id NOT IN (SELECT id FROM characters)"
    ).fetchone()["c"]
    add("orphan_attr_row", n)
    if repair and n:
        db.execute("DELETE FROM character_attrs WHERE character_id NOT IN (SELECT id FROM characters)")
        done("orphan_attr_row", n)

    # ⑦ 孤立浏览记录
    n = db.execute(
        "SELECT COUNT(*) AS c FROM visit_logs WHERE character_id NOT IN (SELECT id FROM characters)"
    ).fetchone()["c"]
    add("orphan_visit", n)
    if repair and n:
        db.execute("DELETE FROM visit_logs WHERE character_id NOT IN (SELECT id FROM characters)")
        done("orphan_visit", n)

    if repair:
        db.commit()

    report = {
        "checked_at": now_str(),
        "repaired": bool(repair),
        "labels": LABELS,
        "issues": issues,
        "fixed": fixed,
        "total_issues": sum(issues.values()),
        "total_fixed": sum(fixed.values()),
    }
    set_setting("last_integrity_report", json.dumps(report, ensure_ascii=False))
    return report


# ---------------------------------------------------------------------------
# 备份打包（供页面下载与启动自动备份复用）
# ---------------------------------------------------------------------------
def build_backup_package():
    """构建完整备份 zip 字节流（全量 JSON + 图片资源），返回 (bytes, counts)"""
    db = get_db()
    tables_data = {}
    for t in BACKUP_TABLES:
        tables_data[t] = [dict(r) for r in db.execute(f"SELECT * FROM {t}").fetchall()]
    payload = {"app": "oc_archive", "version": 2, "exported_at": now_str(), "tables": tables_data}
    counts = {t: len(v) for t, v in tables_data.items()}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("backup.json", json.dumps(payload, ensure_ascii=False))
        # 图片资源一并打包（磁盘丢失的文件自动跳过，不中断导出）
        # groups/collections：分组与合集自定义封面（软关联素材，随备份一并带走）
        for sub in ("characters", "world", "groups", "collections", "restore"):
            base = os.path.join(UPLOAD_DIR, sub)
            for root, _, files in os.walk(base):
                for fn in files:
                    if fn.startswith("."):
                        continue
                    full = os.path.join(root, fn)
                    if os.path.isfile(full):
                        try:
                            rel_dir = os.path.relpath(root, os.path.join(UPLOAD_DIR))
                            arc = "uploads/" + rel_dir.replace(os.sep, "/") + "/" + fn
                            zf.write(full, arcname=arc)
                        except OSError:
                            pass
    return buf.getvalue(), counts


def referenced_upload_paths(db):
    """收集全部表中引用的 uploads/ 相对路径集合（供 restore 暂存区孤儿清理比对）。
    覆盖：角色/状态/合集封面、角色与世界观图集、分组自定义封面、章节正文 [img] 标记
    （含软删除章节——其插图文件仍被内容引用，不可视为孤儿）"""
    refs = set()

    def scan(sql):
        for r in db.execute(sql):
            v = r[0]
            if isinstance(v, str) and v.startswith("uploads/"):
                refs.add(v.replace("\\", "/").strip())

    scan("SELECT cover FROM characters WHERE cover IS NOT NULL")
    scan("SELECT cover FROM character_states WHERE cover IS NOT NULL")
    scan("SELECT path FROM character_images")
    scan("SELECT cover FROM collections WHERE cover IS NOT NULL")
    scan("SELECT custom_cover FROM story_groups WHERE custom_cover IS NOT NULL")
    scan("SELECT path FROM world_images")
    for (content,) in db.execute("SELECT content FROM chapters WHERE content IS NOT NULL"):
        for m in re.findall(r"\[img\](uploads/[^[\]]+?)\[/img\]", content or ""):
            refs.add(m.replace("\\", "/").strip())
    return refs


def cleanup_restore_orphans(db):
    """清理 static/uploads/restore/ 暂存区孤儿文件（未被任何数据引用的历史批次遗留）。
    只遍历 restore/ 子目录，正式目录（characters/world/...）绝不触碰；返回清理文件数"""
    refs = referenced_upload_paths(db)
    rdir = os.path.join(UPLOAD_DIR, "restore")
    removed = 0
    if os.path.isdir(rdir):
        for root, _, files in os.walk(rdir):
            for fn in files:
                if fn.startswith("."):
                    continue
                full = os.path.join(root, fn)
                rel = "uploads/" + os.path.relpath(full, UPLOAD_DIR).replace(os.sep, "/")
                if rel not in refs:
                    try:
                        os.remove(full)
                        removed += 1
                    except OSError:
                        pass
    return removed


def effective_backup_dir():
    """自动备份输出目录：设置为空时使用程序目录下 backups/"""
    d = (get_setting("autobackup_dir", "") or "").strip()
    return d or DEFAULT_BACKUP_DIR


def do_autobackup():
    """程序启动时自动备份：写入带时间戳的独立 zip，并按保留份数清理最旧自动备份"""
    out_dir = effective_backup_dir()
    os.makedirs(out_dir, exist_ok=True)
    data, _ = build_backup_package()
    fname = "%s_自动备份_%s.zip" % (safe_download_name(get_setting("system_name")),
                                   datetime.now().strftime("%Y%m%d_%H%M%S"))
    fpath = os.path.join(out_dir, fname)
    with open(fpath, "wb") as f:
        f.write(data)
    # 保留份数裁剪（仅管理自动备份文件，手动下载的备份不参与）
    try:
        keep = max(1, min(500, int(get_setting("backup_keep", "10") or "10")))
    except ValueError:
        keep = 10
    olds = sorted(
        (os.path.join(out_dir, f) for f in os.listdir(out_dir)
         if f.lower().endswith(".zip") and "_自动备份_" in f),
        key=lambda p: os.path.getmtime(p))
    for p in olds[:-keep] if len(olds) > keep else []:
        try:
            os.remove(p)
        except OSError:
            pass
    add_log("autobackup", "system", None, "启动自动备份：%s（保留最近 %d 份）" % (fname, keep))
    return fpath


def startup_tasks():
    """启动任务：先做数据完整性体检（只读），再按设置执行自动备份"""
    with app.app_context():
        try:
            rep = run_integrity_check(repair=False)
            if rep["total_issues"]:
                print("  [数据体检] 发现 %d 项可修复问题，可在系统设置页一键修复" % rep["total_issues"])
        except Exception as e:   # 体检失败不阻断启动
            print("  [数据体检] 启动校验跳过：%s" % e)
        if (get_setting("autobackup_on", "0") or "0") == "1":
            try:
                p = do_autobackup()
                print("  [自动备份] 已写入：%s" % p)
            except Exception as e:
                print("  [自动备份] 失败：%s" % e)


# ---------------------------------------------------------------------------
# 角色数据装配（列表摘要 / 详情全量）
# ---------------------------------------------------------------------------
def char_tags(cid, state_id=None):
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    rows = get_db().execute(
        "SELECT t.id, t.name, t.color FROM tags t "
        "JOIN character_tags ct ON ct.tag_id = t.id "
        "WHERE ct.character_id = ? AND ct.state_id = ? "
        "ORDER BY ct.disp_order, t.name",
        (cid, state_id)).fetchall()
    return [dict(r) for r in rows]


def char_groups(cid, state_id=None):
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    rows = get_db().execute(
        "SELECT g.id, g.name FROM story_groups g "
        "JOIN character_groups cg ON cg.group_id = g.id "
        "WHERE cg.character_id = ? AND cg.state_id = ? AND g.deleted=0 "
        "ORDER BY cg.disp_order, g.name",
        (cid, state_id)).fetchall()
    return [dict(r) for r in rows]


def char_attrs(cid, state_id=None):
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    rows = get_db().execute(
        "SELECT id, attr_key, attr_value FROM character_attrs "
        "WHERE character_id = ? AND state_id = ? ORDER BY sort_order, id",
        (cid, state_id)).fetchall()
    return [dict(r) for r in rows]


def char_images(cid, state_id=None):
    """角色（指定状态）全部未删除图片（按子图集顺序展平，供详情轮播/沉浸阅读/导出使用）"""
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    rows = get_db().execute(
        "SELECT ci.id, ci.path, ci.caption, ci.sort_order, ci.album_id FROM character_images ci "
        "LEFT JOIN character_albums al ON al.id = ci.album_id "
        "WHERE ci.character_id = ? AND ci.state_id = ? AND ci.deleted = 0 "
        "ORDER BY COALESCE(al.sort_order, 0), al.id, ci.sort_order, ci.id",
        (cid, state_id)).fetchall()
    return [dict(r) for r in rows]


def char_albums(cid, state_id=None):
    """角色（指定状态）的子图集列表（含每图集内未删除图片，按拖拽顺序）"""
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    db = get_db()
    rows = db.execute(
        "SELECT * FROM character_albums WHERE character_id=? AND state_id=? AND deleted=0 "
        "ORDER BY sort_order, id", (cid, state_id)).fetchall()
    out = []
    for a in rows:
        imgs = db.execute(
            "SELECT id, path, caption, sort_order FROM character_images "
            "WHERE album_id=? AND state_id=? AND deleted=0 ORDER BY sort_order, id",
            (a["id"], state_id)).fetchall()
        d = dict(a)
        d["images"] = [dict(r) for r in imgs]
        out.append(d)
    return out


def first_album_image(cid, state_id=None):
    """首个（排序最前）子图集的首张未删除图片（未设封面时的回退封面）"""
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    r = get_db().execute(
        "SELECT ci.path FROM character_images ci "
        "JOIN character_albums al ON al.id = ci.album_id "
        "WHERE ci.character_id=? AND ci.state_id=? AND ci.deleted=0 AND al.deleted=0 "
        "AND al.state_id=? AND ci.path IS NOT NULL "
        "ORDER BY al.sort_order, al.id, ci.sort_order, ci.id LIMIT 1",
        (cid, state_id, state_id)).fetchone()
    return r["path"] if r else None


# ---------------------------------------------------------------------------
# 角色多状态分支：状态查询 / 默认状态解析 / 状态列表
# ---------------------------------------------------------------------------
def _state_default_id(db, cid):
    """角色默认状态 ID（db 可为事务连接或普通连接）。

    优先取 is_default=1；无默认标记时取第一个状态；完全没有状态时
    按 characters 遗留列兜底创建「默认状态」（写入侧场景，读取侧不会触发）。
    """
    r = db.execute(
        "SELECT id FROM character_states WHERE character_id=? AND is_default=1 "
        "ORDER BY id LIMIT 1", (cid,)).fetchone()
    if r:
        return r["id"]
    r = db.execute(
        "SELECT id FROM character_states WHERE character_id=? ORDER BY id LIMIT 1",
        (cid,)).fetchone()
    if r:
        db.execute("UPDATE character_states SET is_default=1 WHERE id=?", (r["id"],))
        return r["id"]
    cr = db.execute(
        "SELECT intro, story, cover, status FROM characters WHERE id=?", (cid,)).fetchone()
    ts = now_str()
    cur = db.execute(
        "INSERT INTO character_states(character_id, name, is_default, intro, story, cover, status, "
        "sort_order, created_at, updated_at) VALUES(?,?,1,?,?,?,?,0,?,?)",
        (cid, "默认状态", (cr["intro"] if cr else None), (cr["story"] if cr else None),
         (cr["cover"] if cr else None), (cr["status"] if cr else "alive"), ts, ts))
    return cur.lastrowid


def _resolve_state_id(cid, sid):
    """解析请求传入的 state_id：不属于该角色 / 非法值时回退该角色默认状态"""
    if sid is not None:
        try:
            sid = int(sid)
        except (TypeError, ValueError):
            sid = None
    if sid is not None:
        row = get_db().execute(
            "SELECT id FROM character_states WHERE id=? AND character_id=?", (sid, cid)).fetchone()
        if row:
            return sid
    return _state_default_id(get_db(), cid)


def _char_state_id_by_name(conn, cid, sname):
    """按名称解析角色的状态 id（跨实例导入用）：名称未命中回退默认状态；
    角色无任何状态时兜底创建默认状态。返回状态 id。"""
    sname = (nv(sname) or "").strip()[:MAX_STATE_NAME_LEN]
    if sname:
        row = conn.execute(
            "SELECT id FROM character_states WHERE character_id=? AND name=? LIMIT 1",
            (cid, sname)).fetchone()
        if row:
            return row["id"]
    row = conn.execute(
        "SELECT id FROM character_states WHERE character_id=? AND is_default=1 LIMIT 1",
        (cid,)).fetchone()
    if row:
        return row["id"]
    cur = conn.execute(
        "INSERT INTO character_states(character_id, name, is_default) VALUES(?,?,1)",
        (cid, "默认状态"))
    return cur.lastrowid


def _state_list(cid):
    """角色状态列表（含默认标记与各状态摘要字段）。
    不携带 story 全文（列表/抽屉/下拉均无需正文，多态×长文会显著膨胀 payload）；
    以 story_len 提供字数供展示，正文一律经详情接口 char_full 获取"""
    rows = get_db().execute(
        "SELECT id, name, is_default, intro, cover, status, sort_order, "
        "length(story) AS story_len "
        "FROM character_states WHERE character_id=? "
        "ORDER BY is_default DESC, sort_order, id", (cid,)).fetchall()
    return [dict(r) for r in rows]


def char_worlds(cid):
    """角色关联的世界观条目列表（软关联索引；仅未删除条目，按标题排序）"""
    rows = get_db().execute(
        "SELECT w.id, w.title, w.category FROM world_entries w "
        "JOIN world_chars wc ON wc.world_id = w.id "
        "WHERE wc.character_id = ? AND w.deleted=0 ORDER BY w.title",
        (cid,)).fetchall()
    return [dict(r) for r in rows]


def char_collections_merged(cid, sid):
    """角色绑定的故事合集（跨全部状态合并，每合集一行）。

    口径与角色详情【相关故事】一致：绑定是「角色×状态」维度，同一合集可能绑定了
    该角色的多套状态（各带独立出场身份）——合并为一行，优先展示与 sid 匹配的绑定身份，
    绑定在其它状态时携带 bound_state_name 供导出页标注（如「随思漫记 · 成年版」）。
    此前打印/长图导出按单一状态过滤，导致绑定在其它状态的合集在档案书中消失。"""
    rows = get_db().execute(
        "SELECT col.id, col.name, cc.role_tag AS role_tag, cc.state_id AS bound_state_id, "
        "       CASE WHEN s.is_default=1 THEN NULL ELSE s.name END AS bound_state_name, "
        "       (SELECT COUNT(*) FROM chapters ch WHERE ch.collection_id=col.id AND ch.deleted=0) AS chapter_count "
        "FROM collections col JOIN collection_characters cc ON cc.collection_id = col.id "
        "LEFT JOIN character_states s ON s.id = cc.state_id "
        "WHERE cc.character_id=? AND col.deleted=0 "
        "ORDER BY col.sort_order, col.id, cc.rowid", (cid,)).fetchall()
    merged = {}
    for r in rows:
        d = dict(r)
        cur = merged.get(d["id"])
        if cur is None or (d["bound_state_id"] == sid and cur["bound_state_id"] != sid):
            merged[d["id"]] = d
    return sorted(merged.values(), key=lambda d: d["id"])


def char_summary(row, state_id=None):
    """角色列表摘要：默认状态数据（intro/story/cover/status 取指定状态）
    + 标签/分组/有效封面（cover_eff = 封面或首图集首图）+ 状态列表 + 关联世界观"""
    d = dict(row)
    cid = d["id"]
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    d["state_id"] = state_id
    st = get_db().execute(
        "SELECT intro, story, cover, status FROM character_states WHERE id=?", (state_id,)).fetchone()
    if st:
        d["intro"] = st["intro"]
        d["story"] = st["story"]
        d["cover"] = st["cover"]
        d["status"] = st["status"] or "unknown"
    d["states"] = _state_list(cid)
    d["tags"] = char_tags(cid, state_id)
    d["groups"] = char_groups(cid, state_id)
    d["worlds"] = char_worlds(cid)
    d["cover_eff"] = d.get("cover") or first_album_image(cid, state_id)
    return d


def char_summaries_batch(rows):
    """角色列表摘要批量化（替代逐角色 ~7 查询的 N+1，模式同 _collection_cores_batch）：
    6 个 IN 范围查询 + Python 合并；响应结构与逐角色调用 char_summary 完全一致。
    默认状态解析口径同 _state_default_id（is_default 优先、其次 id，角色内首行即默认状态）；
    完全无状态的角色回退单角色兜底路径（读取侧罕见：按遗留列建默认状态）"""
    db = get_db()
    ids = [r["id"] for r in rows]
    if not ids:
        return []
    marks = ",".join("?" * len(ids))
    # 全部状态（_state_list 字段口径与排序：is_default DESC, sort_order, id）
    _SL_KEYS = ("id", "name", "is_default", "intro", "cover", "status", "sort_order", "story_len")
    states = {}
    for r in db.execute(
            f"SELECT character_id, id, name, is_default, intro, cover, status, sort_order, "
            f"length(story) AS story_len FROM character_states WHERE character_id IN ({marks}) "
            f"ORDER BY character_id, is_default DESC, sort_order, id", ids):
        states.setdefault(r["character_id"], []).append({k: r[k] for k in _SL_KEYS})
    for cid in ids:   # 无状态角色：单角色兜底（建默认状态）后取全列表，与 char_summary 行为一致
        if cid not in states:
            _state_default_id(db, cid)
            states[cid] = _state_list(cid)
    # 默认状态解析口径同 _state_default_id：is_default=1 中取最小 id，无标记时取最小 id
    default_id = {}
    for cid, lst in states.items():
        marked = [r["id"] for r in lst if r["is_default"]]
        default_id[cid] = min(marked) if marked else min(r["id"] for r in lst)
    # 默认状态全文行（intro/story/cover/status 覆盖 characters 遗留列）
    dstates = {}
    smarks = ",".join("?" * len(default_id))
    for r in db.execute(
            f"SELECT id, intro, story, cover, status FROM character_states WHERE id IN ({smarks})",
            list(default_id.values())):
        dstates[r["id"]] = r
    # 标签 / 分组 / 世界观：按角色分组（保留原有 ORDER BY 的组内相对顺序）
    tags, groups, worlds = {}, {}, {}
    for r in db.execute(
            f"SELECT ct.character_id, ct.state_id, t.id, t.name, t.color FROM character_tags ct "
            f"JOIN tags t ON t.id = ct.tag_id WHERE ct.character_id IN ({marks}) "
            f"ORDER BY ct.character_id, ct.disp_order, t.name", ids):
        if r["state_id"] == default_id.get(r["character_id"]):
            tags.setdefault(r["character_id"], []).append(
                {"id": r["id"], "name": r["name"], "color": r["color"]})
    for r in db.execute(
            f"SELECT cg.character_id, cg.state_id, g.id, g.name FROM character_groups cg "
            f"JOIN story_groups g ON g.id = cg.group_id "
            f"WHERE cg.character_id IN ({marks}) AND g.deleted=0 "
            f"ORDER BY cg.character_id, cg.disp_order, g.name", ids):
        if r["state_id"] == default_id.get(r["character_id"]):
            groups.setdefault(r["character_id"], []).append({"id": r["id"], "name": r["name"]})
    for r in db.execute(
            f"SELECT wc.character_id, w.id, w.title, w.category FROM world_chars wc "
            f"JOIN world_entries w ON w.id = wc.world_id AND w.deleted=0 "
            f"WHERE wc.character_id IN ({marks}) ORDER BY wc.character_id, w.title", ids):
        worlds.setdefault(r["character_id"], []).append(
            {"id": r["id"], "title": r["title"], "category": r["category"]})
    # cover_eff 回退：仅对默认状态无封面的角色查首图集首图（每 (角色,状态) 取排序首行）
    base_cover = {r["id"]: r["cover"] for r in rows}   # characters 遗留列（无状态行时兜底）
    fallback_cids = [cid for cid in ids
                     if not (dstates[default_id[cid]]["cover"] if default_id[cid] in dstates
                             else base_cover.get(cid))]
    alb_img = {}
    if fallback_cids:
        fmarks = ",".join("?" * len(fallback_cids))
        for r in db.execute(
                f"SELECT ci.character_id, ci.state_id, al.state_id AS al_state, ci.path "
                f"FROM character_images ci "
                f"JOIN character_albums al ON al.id = ci.album_id "
                f"WHERE ci.character_id IN ({fmarks}) AND ci.deleted=0 AND al.deleted=0 "
                f"AND ci.path IS NOT NULL "
                f"ORDER BY ci.character_id, ci.state_id, al.sort_order, al.id, ci.sort_order, ci.id",
                fallback_cids):
            key = (r["character_id"], r["state_id"])
            if key not in alb_img and r["al_state"] == r["state_id"]:
                alb_img[key] = r["path"]
    out = []
    for row in rows:
        d = dict(row)
        cid = d["id"]
        sid = default_id[cid]
        d["state_id"] = sid
        st = dstates.get(sid)
        if st is not None:
            d["intro"] = st["intro"]
            d["story"] = st["story"]
            d["cover"] = st["cover"]
            d["status"] = st["status"] or "unknown"
        d["states"] = states[cid]
        d["tags"] = tags.get(cid, [])
        d["groups"] = groups.get(cid, [])
        d["worlds"] = worlds.get(cid, [])
        d["cover_eff"] = d.get("cover") or alb_img.get((cid, sid))
        out.append(d)
    return out


def char_full(row, state_id=None):
    """角色详情全量：指定状态数据 + 标签/分组/属性/图集/人际关系/故事分支 + 世界观/合集绑定"""
    db = get_db()
    d = char_summary(row, state_id)
    sid = d["state_id"]
    d["attrs"] = char_attrs(d["id"], sid)
    d["images"] = char_images(d["id"], sid)
    d["albums"] = char_albums(d["id"], sid)
    d["affections"], d["aff_in"] = affection_rows(d["id"], sid)
    # 人际关系分组展示顺序（该状态维度的 JSON 字符串数组；NULL/损坏时回退 []，展示端按设置页默认序）
    strow = db.execute("SELECT aff_group_order FROM character_states WHERE id=?", (sid,)).fetchone()
    try:
        order = json.loads(strow["aff_group_order"]) if strow and strow["aff_group_order"] else []
    except (ValueError, TypeError):
        order = []
    d["aff_group_order"] = [str(x) for x in order][:64] if isinstance(order, list) else []
    d["story_branches"] = branch_rows(d["id"], sid)
    # 绑定索引：角色级世界观（world_ids）+ 状态级故事合集（含出场身份 role_tag）
    d["world_ids"] = [w["id"] for w in d["worlds"]]
    d["collections"] = [dict(r) for r in db.execute(
        "SELECT cc.collection_id AS id, col.name AS name, col.cover AS cover, "
        "       cc.role_tag AS role_tag "
        "FROM collection_characters cc "
        "JOIN collections col ON col.id=cc.collection_id AND col.deleted=0 "
        "WHERE cc.character_id=? AND cc.state_id=? ORDER BY col.sort_order, col.id",
        (d["id"], sid)).fetchall()]
    return d


def replace_albums(cid, albums, state_id=None):
    """
    整体替换角色（指定状态）的子图集与图片（None 表示不修改；须在事务内调用）。
    入参结构：[{id|null, name, note, sort_order, images:[{id|null, path, caption, sort_order}]}]
    策略：已有条目按 id 更新（校验归属 cid + state_id）、无 id 插入；
    该角色该状态现存但未出现在入参中的图集/图片软删除（deleted=1，保留磁盘文件可恢复）。
    校验：子图集名称非空、备注 ≤500 字、图片路径须为 uploads/ 前缀。
    """
    if albums is None:
        return
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    db = get_db()
    ts = now_str()
    # 仅取未删除条目：软删（图集回收站中）的行视为不存在——
    # 若入参携带其 id（陈旧草稿 / 现场被污染 / 删除后未刷新等），一律走「插入新行」，
    # 绝不允许经 UPDATE deleted=0 把已删除图片原地复活（历史缺陷：删除过的图片整批重现）
    existing_albums = {r["id"]: r for r in db.execute(
        "SELECT * FROM character_albums WHERE character_id=? AND state_id=? AND deleted=0",
        (cid, state_id)).fetchall()}
    existing_imgs = {r["id"]: r for r in db.execute(
        "SELECT * FROM character_images WHERE character_id=? AND state_id=? AND deleted=0",
        (cid, state_id)).fetchall()}
    keep_al, keep_im = set(), set()
    for ai, a in enumerate(albums or []):
        if not isinstance(a, dict):
            continue
        name = (a.get("name") or "").strip()
        if not name:
            raise ValueError("子图集名称不能为空")
        note = nv(a.get("note"))
        if note and len(note) > 500:
            raise ValueError("图集备注最多可输入 500 字")
        aid = a.get("id")
        if aid in existing_albums:
            if existing_albums[aid]["character_id"] != cid:
                continue    # 非本角色图集 ID，忽略
            db.execute(
                "UPDATE character_albums SET name=?, note=?, sort_order=?, updated_at=? WHERE id=?",
                (name, note, ai, ts, aid))
            keep_al.add(aid)
        else:
            cur = db.execute(
                "INSERT INTO character_albums(character_id, state_id, name, note, sort_order, created_at, updated_at) "
                "VALUES(?,?,?,?,?,?,?)", (cid, state_id, name, note, ai, ts, ts))
            aid, keep_al = cur.lastrowid, keep_al | {cur.lastrowid}
        for ii, im in enumerate(a.get("images") or []):
            if not isinstance(im, dict):
                continue
            path = nv(im.get("path"))
            cap = nv(im.get("caption"))
            iid = im.get("id")
            if iid in existing_imgs:
                old = existing_imgs[iid]
                if old["character_id"] != cid:
                    continue
                if (old["path"] or None) != path:
                    # 换图：旧行软删 + 新行插入（新路径才允许插行）
                    if path and str(path).startswith("uploads/"):
                        if not old["deleted"]:
                            db.execute(
                                "UPDATE character_images SET deleted=1, deleted_at=? WHERE id=?",
                                (ts, iid))
                        # P0-B2 修复（2026-10-10）：原 INSERT 带不存在的 created_at 列
                        # （character_images 自 SCHEMA 起即无该列，生产库实测同样缺失），
                        # 换图分支一触发即抛 OperationalError → 编辑保存整体失败/回滚 500。
                        # 移除该列，与表结构及其余全部 INSERT 口径一致。
                        cur = db.execute(
                            "INSERT INTO character_images(character_id, state_id, album_id, path, caption, sort_order) "
                            "VALUES(?,?,?,?,?,?)", (cid, state_id, aid, path, cap, ii))
                        keep_im.add(cur.lastrowid)
                    else:
                        # 新路径非法：仅当图片原本就软删时保持软删
                        keep_im.add(iid)
                else:
                    db.execute(
                        "UPDATE character_images SET album_id=?, caption=?, sort_order=?, "
                        "deleted=0, deleted_at=NULL WHERE id=?",
                        (aid, cap, ii, iid))
                    keep_im.add(iid)
            elif path and str(path).startswith("uploads/"):
                cur = db.execute(
                    "INSERT INTO character_images(character_id, state_id, album_id, path, caption, sort_order) "
                    "VALUES(?,?,?,?,?,?)", (cid, state_id, aid, path, cap, ii))
                keep_im.add(cur.lastrowid)
    # 未出现在入参中的现存条目软删除（移入图集回收站，磁盘文件保留）
    for aid in existing_albums.keys() - keep_al:
        db.execute("UPDATE character_albums SET deleted=1, deleted_at=? WHERE id=? AND deleted=0",
                   (ts, aid))
        db.execute("UPDATE character_images SET deleted=1, deleted_at=? WHERE album_id=? AND deleted=0",
                   (ts, aid))
    for iid in existing_imgs.keys() - keep_im:
        db.execute("UPDATE character_images SET deleted=1, deleted_at=? WHERE id=? AND deleted=0",
                   (ts, iid))


def branch_rows(cid, state_id=None):
    """角色（指定状态）故事分支列表（按拖拽顺序）"""
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    rows = get_db().execute(
        "SELECT * FROM story_branches WHERE character_id=? AND state_id=? ORDER BY sort_order, id",
        (cid, state_id)).fetchall()
    return [dict(r) for r in rows]


def replace_branches(cid, branches, state_id=None):
    """
    整体替换角色（指定状态）的故事分支（None 表示不修改）。
    策略：已有分支按 id 更新（ID 稳定，保证分支独立版本快照的 target_id 有效）、
    新分支插入、未出现分支删除（连同其历史快照一并清理）；
    内容发生变化的分支生成一份独立版本快照（支持历史回滚）。
    """
    if branches is None:
        return []
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    db = get_db()
    existing = {r["id"]: r for r in db.execute(
        "SELECT * FROM story_branches WHERE character_id=? AND state_id=?",
        (cid, state_id)).fetchall()}
    keep = set()
    changed = []          # 内容有变化的分支 ID（调用方在事务外生成独立版本快照）
    ts = now_str()
    for i, a in enumerate(branches or []):
        if not isinstance(a, dict):
            continue
        title = (nv(a.get("title")) or "")[:MAX_BRANCH_TITLE_LEN]
        content = (nv(a.get("content")) or "")[:MAX_CONTENT_LEN]
        if not title.strip() and not content.strip():
            continue    # 完全空白的分支直接丢弃
        bid = a.get("id")
        if bid in existing:
            old = existing[bid]
            if (old["title"] or "") != title or (old["content"] or "") != content:
                db.execute(
                    "UPDATE story_branches SET title=?, content=?, sort_order=?, updated_at=? WHERE id=?",
                    (title, content, i, ts, bid))
                # 每次改动生成分支独立版本快照（历史可回滚）
                changed.append(bid)
            else:
                db.execute("UPDATE story_branches SET sort_order=? WHERE id=?", (i, bid))
            keep.add(bid)
        else:
            cur = db.execute(
                "INSERT INTO story_branches(character_id, state_id, title, content, sort_order, created_at, updated_at) "
                "VALUES(?,?,?,?,?,?,?)", (cid, state_id, title, content, i, ts, ts))
            keep.add(cur.lastrowid)
    for bid in existing.keys() - keep:
        db.execute("DELETE FROM story_branches WHERE id=?", (bid,))
        # 分支删除后其独立历史快照一并清理
        db.execute("DELETE FROM version_snapshots WHERE target_type='branch' AND target_id=?", (bid,))
    return changed


def replace_links(cid, tags, groups, attrs, state_id=None):
    """整体替换角色（指定状态）的标签/分组/属性关联（更新时使用，None 表示不修改）"""
    if state_id is None:
        state_id = _state_default_id(get_db(), cid)
    db = get_db()
    if tags is not None:
        db.execute("DELETE FROM character_tags WHERE character_id = ? AND state_id = ?", (cid, state_id))
        for i, t in enumerate(tags):
            # disp_order 记录该角色（状态）维度的勾选顺序：编辑弹窗内已选标签排序后按数组下标落库
            db.execute("INSERT OR IGNORE INTO character_tags(character_id, state_id, tag_id, disp_order) VALUES(?,?,?,?)",
                       (cid, state_id, int(t), i))
    if groups is not None:
        db.execute("DELETE FROM character_groups WHERE character_id = ? AND state_id = ?", (cid, state_id))
        for i, gr in enumerate(groups):
            # 新绑定角色放该分组末尾（组内独立排序取 MAX+1）；
            # disp_order 记录该角色拥有各分组的展示顺序（详情抽屉/编辑弹窗按此排序）
            db.execute(
                "INSERT OR IGNORE INTO character_groups(character_id, state_id, group_id, sort_order, disp_order) "
                "SELECT ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM character_groups WHERE group_id = ?), ?",
                (cid, state_id, int(gr), int(gr), i))
    if attrs is not None:
        db.execute("DELETE FROM character_attrs WHERE character_id = ? AND state_id = ?", (cid, state_id))
        for i, a in enumerate(attrs or []):
            if not isinstance(a, dict):
                continue    # 非字典元素安全跳过（与空白属性行丢弃语义一致）
            k, v = nv(a.get("key")), nv(a.get("value"))
            if k is None and v is None:
                continue    # 完全空白的属性行直接丢弃
            db.execute(
                "INSERT INTO character_attrs(character_id, state_id, attr_key, attr_value, sort_order) "
                "VALUES(?,?,?,?,?)", (cid, state_id, k, v, i))


# ---------------------------------------------------------------------------
# 页面路由
# ---------------------------------------------------------------------------
























# ---------------------------------------------------------------------------
# 合集章节导出：打印 / 长图页 + Word（DOCX）下载
# ---------------------------------------------------------------------------

def _xml_escape(s):
    return (s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
             .replace('"', "&quot;"))


def _docx_text_runs(runs, text, bold, italic, color, size):
    """把一段纯文本追加为 OOXML run(s)；\n → <w:br/>（与 renderRich 的 \n→<br> 语义一致）"""
    if text == "":
        return
    parts = text.split("\n")
    for i, part in enumerate(parts):
        if i > 0:
            runs.append("<w:r><w:br/></w:r>")
        if part:
            rpr = "<w:rPr>"
            if bold:
                rpr += "<w:b/>"
            if italic:
                rpr += "<w:i/>"
            if color:
                rpr += '<w:color w:val="%s"/>' % color
            if size:
                rpr += '<w:sz w:val="%d"/>' % size
            rpr += "</w:rPr>"
            runs.append('<w:r>%s<w:t xml:space="preserve">%s</w:t></w:r>'
                        % (rpr, _xml_escape(part)))


def _marker_to_docx_runs(text):
    """富文本标记 → OOXML run 序列（纯 stdlib，无 python-docx）
    状态机维护 加粗 / 斜体 / 颜色 / 字号；[spoiler] 按普通文本输出；
    [c=#RRGGBB]/[c=#RGB] → w:color（6 位大写），[s=N] → w:sz（半磅 = pt×2，px→pt 需 ×0.75）"""
    token_re = re.compile(
        r"(\[b\]|\[/b\]|\[i\]|\[/i\]|\[spoiler\]|\[/spoiler\]"
        r"|\[c=#[0-9a-fA-F]{3,8}\]|\[/c\]"
        r"|\[s=\d+(?:\.\d+)?\]|\[/s\])")
    runs = []
    bold = italic = False
    color = None
    size = None
    pos = 0
    for m in token_re.finditer(text):
        if m.start() > pos:
            _docx_text_runs(runs, text[pos:m.start()], bold, italic, color, size)
        tok = m.group(1)
        pos = m.end()
        if tok == "[b]":
            bold = True
        elif tok == "[/b]":
            bold = False
        elif tok == "[i]":
            italic = True
        elif tok == "[/i]":
            italic = False
        elif tok in ("[spoiler]", "[/spoiler]"):
            pass
        elif tok == "[/c]":
            color = None
        elif tok == "[/s]":
            size = None
        else:
            cm = re.match(r"^\[c=#([0-9a-fA-F]{3,8})\]$", tok)
            if cm:
                c = cm.group(1)
                if len(c) == 3:      # #RGB 简写扩展为 6 位
                    c = "".join(ch * 2 for ch in c)
                # OOXML ST_HexColorRGB 只允许 6 位：4/5/7/8 位降级无色（不截断、不猜测），
                # 否则 Word 会判定文件损坏
                color = c.upper() if len(c) == 6 else None
                continue
            sm = re.match(r"^\[s=(\d+(?:\.\d+)?)\]$", tok)
            if sm:
                size = int(round(float(sm.group(1)) * 0.75 * 2))   # px→pt×0.75，w:sz 单位半磅
                continue
    if pos < len(text):
        _docx_text_runs(runs, text[pos:], bold, italic, color, size)
    return runs


def _docx_image_measure(path):
    """读取章节插图并测量尺寸（px → EMU，正文可用宽约 450pt）。
    webp 在 DOCX 中兼容性差，导出时转码为 PNG。文件缺失/解析失败返回 None（降级为缺失文字）。"""
    full = os.path.join(BASE_DIR, "static", path.replace("/", os.sep))
    if not os.path.isfile(full):
        return None
    try:
        with open(full, "rb") as f:
            data = f.read()
        ext = path.rsplit(".", 1)[-1].lower()
        with Image.open(io.BytesIO(data)) as im:
            w, h = im.size
            if ext == "webp":
                buf = io.BytesIO()
                im.convert("RGBA").save(buf, "PNG")
                data, ext = buf.getvalue(), "png"
    except Exception:
        return None
    if not w or not h:
        return None
    px_pt = 72.0 / 96.0            # 96dpi 像素 → 磅
    scale = min(1.0, 450.0 / (w * px_pt))
    return ext, data, int(w * px_pt * scale * 12700), int(h * px_pt * scale * 12700)


def _build_docx(title, subtitle, chapters, cast=None):
    """生成最小 OOXML DOCX（纯 stdlib zipfile 打包）。
    chapters: [{"title", "content"}]；title=合集名，subtitle=单章导出的章节名（可选）；
    cast: 登场角色清单 [{name, role_tag}]（主角 / 配角 / 路过）。
    正文 [img] 标记 → 内嵌图片（media 部件 + document relationships）；
    文件缺失时降级为文字「（插图缺失：文件名）」，绝不让整次导出失败。"""
    media = []          # (zip 内路径, 字节)
    rel_items = []      # (rId, target)
    img_seq = [0]

    def _add_image(path):
        got = _docx_image_measure(path)
        if not got:
            return None
        ext, data, cx, cy = got
        img_seq[0] += 1
        rid = "rIdImg%d" % img_seq[0]
        media.append(("word/media/image%d.%s" % (img_seq[0], ext), data))
        rel_items.append((rid, "media/image%d.%s" % (img_seq[0], ext)))
        return rid, cx, cy, img_seq[0]

    lines = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
             '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
             'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
             "<w:body>"]
    lines.append('<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'
                 '<w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr>'
                 '<w:t xml:space="preserve">%s</w:t></w:r></w:p>' % _xml_escape(title))
    if subtitle:
        lines.append('<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'
                     '<w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr>'
                     '<w:t xml:space="preserve">%s</w:t></w:r></w:p>' % _xml_escape(subtitle))
    # 登场角色清单：标注角色状态与出场身份（主角 / 配角 / 路过）
    if cast:
        lines.append('<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'
                     '<w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr>'
                     '<w:t xml:space="preserve">登场角色清单</w:t></w:r></w:p>')
        lines.append('<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'
                     '<w:r><w:rPr><w:sz w:val="18"/></w:rPr>'
                     '<w:t xml:space="preserve">%s</w:t></w:r></w:p>'
                     % _xml_escape("出场身份图例：主角 / 配角 / 路过"))
        for c in cast:
            tag_name = ROLE_TAG_NAMES.get(c.get("role_tag") or "", "")
            line = c.get("name") or "未命名角色"
            if c.get("state_name"):
                line += "（%s）" % c["state_name"]
            if tag_name:
                line += "　〔%s〕" % tag_name
            lines.append('<w:p><w:r><w:t xml:space="preserve">%s</w:t></w:r></w:p>'
                         % _xml_escape(line))
    for ch in chapters:
        if ch.get("title"):
            lines.append('<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'
                         '<w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr>'
                         '<w:t xml:space="preserve">%s</w:t></w:r></w:p>'
                         % _xml_escape(ch["title"]))
        # 正文按 [img] 标记切分：文本段走 run 状态机，图片段内嵌（缺失降级文字）
        parts = re.split(r"(\[img\]uploads/chapters/[0-9a-f]{32}\.(?:jpg|jpeg|png|webp)\[/img\])",
                         ch.get("content") or "", flags=re.I)
        for part in parts:
            if not part:
                continue
            im = re.fullmatch(
                r"\[img\](uploads/chapters/[0-9a-f]{32}\.(?:jpg|jpeg|png|webp))\[/img\]",
                part, flags=re.I)
            if not im:
                lines.append("<w:p>" + "".join(_marker_to_docx_runs(part)) + "</w:p>")
                continue
            info = _add_image(im.group(1))
            if not info:
                missing = im.group(1).rsplit("/", 1)[-1]
                lines.append('<w:p><w:r><w:t xml:space="preserve">%s</w:t></w:r></w:p>'
                             % _xml_escape("（插图缺失：%s）" % missing))
                continue
            rid, cx, cy, idx = info
            lines.append(
                '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing>'
                '<wp:inline distT="0" distB="0" distL="0" distR="0" '
                'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
                '<wp:extent cx="%d" cy="%d"/>'
                '<wp:docPr id="%d" name="Picture %d"/>'
                '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
                '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
                '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
                '<pic:nvPicPr><pic:cNvPr id="%d" name="image%d"/>'
                '<pic:cNvPicPr/></pic:nvPicPr>'
                '<pic:blipFill><a:blip '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
                'r:embed="%s"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
                '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm>'
                '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'
                '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
                % (cx, cy, idx, idx, idx, idx, rid, cx, cy))
    lines.append('<w:p><w:r><w:t xml:space="preserve">%s</w:t></w:r></w:p>'
                 % _xml_escape("生成于 " + datetime.now().strftime("%Y-%m-%d %H:%M")))
    lines.append('<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter1"/>'
                 '<w:pgSz w:w="11906" w:h="16838"/>'
                 '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" '
                 'w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>')
    lines.append("</w:body></w:document>")
    document_xml = "".join(lines)
    ct_map = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp"}
    ct_img = "".join('<Default Extension="%s" ContentType="%s"/>' % (e, ct_map[e])
                     for e in sorted({fn.rsplit(".", 1)[-1] for fn, _ in media}))
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>' + ct_img +
        '<Override PartName="/word/document.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '<Override PartName="/word/styles.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        '<Override PartName="/word/footer1.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
        "</Types>")
    # 全局样式：声明东亚字体（宋体），否则中文在部分 Word 版本显示为宋体以外的回退字体
    styles_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:docDefaults><w:rPrDefault><w:rPr>'
        '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体"/>'
        '<w:sz w:val="21"/><w:szCs w:val="21"/>'
        '</w:rPr></w:rPrDefault></w:docDefaults></w:styles>')
    # 页脚页码：PAGE 字段（begin/instrText/separate/end 四段结构），居中显示
    footer_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
        '<w:r><w:t>1</w:t></w:r>'
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>')
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="word/document.xml"/>'
        "</Relationships>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("word/document.xml", document_xml)
        zf.writestr("word/styles.xml", styles_xml)
        zf.writestr("word/footer1.xml", footer_xml)
        # document.xml.rels 现在无条件写入：页脚与样式是固定部件，图片关系按需追加
        zf.writestr(
            "word/_rels/document.xml.rels",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rIdStyles" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" '
            'Target="styles.xml"/>'
            '<Relationship Id="rIdFooter1" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" '
            'Target="footer1.xml"/>'
            + "".join('<Relationship Id="%s" '
                      'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
                      'Target="%s"/>' % (rid, tgt) for rid, tgt in rel_items)
            + "</Relationships>")
        for fn, data in media:
            zf.writestr(fn, data)
    return buf.getvalue()






# 注入系统名称/副标题/初始编辑模式到所有模板（导航大标题、浏览器标签标题、PDF 标题均使用；
# edit_mode 随首帧 HTML 内联输出，消除前端等待 /api/settings 期间的模式状态闪烁）
@app.context_processor
def inject_system():
    return {
        "system_name": get_setting("system_name", "角色档案展柜系统") or "角色档案展柜系统",
        "system_subtitle": get_setting("system_subtitle", ""),
        "edit_mode": get_setting("edit_mode", "0"),
        "app_js": _home_js_path("app"),
        "edit_chunk_js": _home_js_path("app.edit"),
    }


def _home_js_path(name):
    """首页脚本 URL：存在发布期压缩产物（tools/minify.mjs 生成）则用 .min 版，
    否则回退源码版（删除 min 文件即回退，无需改模板）；v 取文件 mtime 自动破缓存。"""
    import os
    base = os.path.join(ASSET_DIR, "static", "js")
    for suffix in (".min.js", ".js"):
        p = os.path.join(base, name + suffix)
        if os.path.exists(p):
            try:
                v = int(os.path.getmtime(p))
            except OSError:
                v = 0
            return f"/static/js/{name}{suffix}?v={v}"
    return f"/static/js/{name}.js"


# 好感度 → 进度条宽度（%）：与前端 app.js 详情页公式完全同源（负值→2% 短条）。
# 导出件（print.html）与页面必须使用同一映射，避免「同一数据两端呈现相反」
@app.template_filter("aff_bar_w")
def _aff_bar_w(v):
    try:
        v = float(v or 0)
    except (TypeError, ValueError):
        v = 0
    return max(2, min(100, v))


# ---------------------------------------------------------------------------
# 系统设置 / 模式与解锁
# ---------------------------------------------------------------------------








# ---------------------------------------------------------------------------
# 角色档案 API
# ---------------------------------------------------------------------------






# ---------------------------------------------------------------------------
# 角色多状态分支管理 API
# 状态是角色档案内部的变体分支，不生成新角色主条目；删除单条状态不进入回收站
# ---------------------------------------------------------------------------






# ---------------------------------------------------------------------------
# 人际关系 API（单向好感度，独立于关系网络图，两套数据互不影响）
# ---------------------------------------------------------------------------


















# ---------------------------------------------------------------------------
# 图片上传：白名单 + 文件头校验 + 安全命名 + Pillow 压缩（仅存压缩版）
# ---------------------------------------------------------------------------
def _resize_keep_ratio(img, edge=MAX_EDGE):
    """等比缩放：长边限制为 edge，不改变原图比例"""
    w, h = img.size
    if w <= 0 or h <= 0:
        return img
    if max(w, h) <= edge:
        return img.copy()
    if w >= h:
        nw, nh = edge, max(1, round(h * edge / w))
    else:
        nh, nw = edge, max(1, round(w * edge / h))
    return img.resize((nw, nh), Image.LANCZOS)


def compress_image(src_path, dst_path, ext):
    """
    压缩图片并写入目标路径：
      · 文件头校验（能正常解析才算图片，拒绝伪装成图片的脚本/可执行文件）
      · 长边 > MAX_EDGE 时等比缩小；JPEG/WEBP 质量压缩、PNG optimize、GIF 逐帧处理
      · 磁盘只保存压缩后的版本
    返回 True 成功 / False 失败
    """
    try:
        probe = Image.open(src_path)
        try:
            probe.verify()          # 校验文件完整性（损坏/非图片文件在此抛异常）
        finally:
            probe.close()           # 关键：Windows 下必须关闭句柄，否则临时文件无法被删除
        img = Image.open(src_path)  # verify 后需重新打开
        fmt = (img.format or "").upper()
    except Exception:
        return False

    try:
        if fmt == "GIF" and getattr(img, "n_frames", 1) > 1:
            # 动图：逐帧等比缩放后重新保存
            frames = []
            for frame in ImageSequence.Iterator(img):
                rf = _resize_keep_ratio(frame.convert("RGBA"))
                frames.append(rf)
            frames[0].save(dst_path, save_all=True, append_images=frames[1:],
                           loop=0, optimize=True,
                           duration=img.info.get("duration", 100))
            return True
        img = ImageOps.exif_transpose(img)   # 修正手机拍摄方向
        img = _resize_keep_ratio(img)
        if ext in ("jpg", "jpeg"):
            img = img.convert("RGB")
            img.save(dst_path, "JPEG", quality=JPEG_QUALITY, optimize=True)
        elif ext == "png":
            img.save(dst_path, "PNG", optimize=True)
        elif fmt == "GIF" or ext == "gif":
            # 单帧 GIF 仍按 GIF 落盘（此前落入 else 分支按 WEBP 编码却保留 .gif 扩展名，
            # 字节与扩展名不一致）；调色板模式原样保存，RGBA 先转 RGB（GIF 不支持全通道透明）
            if img.mode == "RGBA":
                img = img.convert("RGB")
            img.save(dst_path, "GIF", optimize=True)
        else:   # webp
            img.save(dst_path, "WEBP", quality=JPEG_QUALITY, method=4)
        return True
    except Exception:
        return False
    finally:
        try:
            img.close()
        except Exception:
            pass






# ---------------------------------------------------------------------------
# 角色图集回收站 API：软删除的子图集与图片 列表 / 恢复 / 彻底删除
# ---------------------------------------------------------------------------






# ---------------------------------------------------------------------------
# 标签 / 分组 API
# ---------------------------------------------------------------------------
# 标签颜色池：与前端 common.js TAG_COLOR_POOL 保持一致（18 种色相均匀分布的
# 中饱和度颜色，展示层自动调亮底色/加深文字保证对比度）；
# 池耗尽时按黄金角 137.5° 沿 HSL 色环轮转生成池外新色，保证与现有颜色不重复
TAG_COLOR_POOL = [
    "#C0392B", "#D35400", "#B9770E", "#9A7D0A", "#63891D", "#2E8B57",
    "#16A085", "#0F8F84", "#1489A9", "#2471A3", "#3F5DBF", "#674EA7",
    "#7D3C98", "#A03D99", "#C2185B", "#8D6E63", "#5D6D7E", "#7F8C8D",
]


def norm_hex_color(v):
    """颜色规范化：#RGB/#RRGGBB → 大写 #RRGGBB；非法返回 None"""
    s = (v or "").strip()
    if re.fullmatch(r"#[0-9a-fA-F]{6}", s):
        return s.upper()
    if re.fullmatch(r"#[0-9a-fA-F]{3}", s):
        return "#" + "".join(x * 2 for x in s[1:]).upper()
    return None


def _hsl_to_hex(h, s, l):
    """HSL(h:0-360, s/l:0-100) → RGB Hex 大写"""
    s, l = s / 100.0, l / 100.0

    def f(n):
        k = (n + h / 30.0) % 12
        a = s * min(l, 1 - l)
        v = l - a * max(-1, min(k - 3, 9 - k, 1))
        return max(0, min(255, round(v * 255)))

    return "#%02X%02X%02X" % (f(0), f(8), f(4))


# 100 色用户可选预设池（与前端 TAG_COLOR_PALETTE100 同参生成）：
# 10 个色相族 × 每族 10 档明度/饱和度（柔和至浓郁渐次，兼顾审美与区分度）
def _build_tag_palette_100():
    hues = range(0, 360, 36)
    tones = [(45, 32), (45, 45), (45, 58), (45, 72), (45, 85),
             (65, 38), (65, 50), (65, 64), (80, 55), (30, 60)]
    return [_hsl_to_hex(h, s, l) for h in hues for (s, l) in tones]


TAG_PALETTE_100 = _build_tag_palette_100()
# 新色与现有颜色之间的最低 RGB 欧氏距离阈值（低于此值视为「相近色调」而拒绝）
TAG_COLOR_MIN_DIST = 96


def _color_min_dist(c, used_list):
    """颜色 c 与 used_list 中全部颜色的最小 RGB 欧氏距离（空列表视为无穷大）"""
    if not used_list:
        return float("inf")
    r, g, b = int(c[1:3], 16), int(c[3:5], 16), int(c[5:7], 16)
    return min(
        ((r - int(u[1:3], 16)) ** 2 + (g - int(u[3:5], 16)) ** 2 + (b - int(u[5:7], 16)) ** 2) ** 0.5
        for u in used_list)


def pick_tag_color_free(used):
    """全 RGB 色彩空间（0,0,0 ~ 255,255,255）随机生成与 used 区分度足够的新色：
    每个候选在完整立方体内均匀采样，与全部现有颜色的最小欧氏距离 ≥ TAG_COLOR_MIN_DIST
    才接受；64 次内无达标候选则返回区分度最高的次优候选；极端重复时回退黄金角色环。
    O(tries × n)，标签数量大时依然即时响应"""
    used_list = sorted(used)
    best, best_d = None, -1.0
    for _ in range(64):
        c = "#%02X%02X%02X" % (random.randrange(256), random.randrange(256), random.randrange(256))
        if c in used:
            continue
        d = _color_min_dist(c, used_list)
        if d >= TAG_COLOR_MIN_DIST:
            return c
        if d > best_d:
            best_d, best = d, c
    if best:
        return best
    base = random.uniform(0, 360)
    for i in range(1, 721):
        c = _hsl_to_hex((base + i * 137.5) % 360, 58, 42)
        if c not in used:
            return c
    return TAG_COLOR_POOL[0]


def pick_tag_color(db):
    """为新建标签挑选颜色：优先 18 色核心池随机取未占用色 → 100 色预设池未占用色 →
    全 RGB 空间高区分度随机生成（含黄金角唯一性兜底）。
    used 集合规范化后 O(n) 查询，标签数量大时依然即时响应"""
    used = set()
    for (c,) in db.execute("SELECT color FROM tags").fetchall():
        nc = norm_hex_color(c)
        if nc:
            used.add(nc)
    free = [c for c in TAG_COLOR_POOL if c not in used]
    if free:
        return random.choice(free)
    free100 = [c for c in TAG_PALETTE_100 if c not in used]
    if free100:
        return random.choice(free100)
    return pick_tag_color_free(used)




def _tag_color_groups():
    """读取颜色分组登记表（settings 表 JSON 数组；与 tags.color_group 实际值取并集展示）。
    登记表保证「空分组」（尚无标签归属）也持续可见"""
    try:
        data = json.loads(get_setting("tag_color_groups", "") or "")
    except (ValueError, TypeError):
        data = []
    if not isinstance(data, list):
        return []
    seen, out = set(), []
    for x in data:
        if isinstance(x, str) and x.strip() and x not in seen:
            seen.add(x)
            out.append(x[:30])
    return out


def _set_tag_color_groups(groups):
    set_setting("tag_color_groups", json.dumps(groups, ensure_ascii=False))






















# ---------------------------------------------------------------------------
# 人物关系 API
# ---------------------------------------------------------------------------
# 派生边分组映射色：rel_group 稳定哈希 → 12 色调色板（同分组全站同色，与前端无关）
_REL_GROUP_PALETTE = [FALLBACK_COLOR, "#b0623d", "#4c7a5c", "#3f6c92", "#7a5ba0", "#a04a6e",
                      "#93743f", "#4e8a86", "#6b6f99", "#8a5a44", "#5d7a3f", "#7c6a8f"]


def _rel_group_color(group):
    x = 0
    for ch in (group or ""):
        x = (x * 31 + ord(ch)) & 0xFFFFFFFF
    return _REL_GROUP_PALETTE[x % len(_REL_GROUP_PALETTE)]






# 说明：手工关系的创建/修改/删除端点（POST /api/relations、PUT/DELETE /api/relations/<id>）
# 与关系类型 CRUD（/api/relation_types 组）已随「关系维护」表单一并下线——
# 人物关系现以档案好感派生为主工作流。GET /api/relations/unified 保留手工 relations
# 的只读聚合分支，存量数据仍正常展示；relations 表及回收站/导入导出/打印等底层链路不动。
# relation_types 表与 relations.rel_type_id 引用经审计确认零使用，已移除（存量库孤儿列无副作用）。


# ---------------------------------------------------------------------------
def _set_world_chars(d, wid, char_ids):
    """整体替换世界观条目关联角色（事务内使用）。

    char_ids 为 None 时不动现有关联（兼容局部更新语义）；
    传列表时全量替换，自动过滤不存在/已软删除的角色。
    世界观是全局设定，关联不带状态维度（区别于合集绑定的角色×状态）。
    """
    if char_ids is None:
        return
    d.execute("DELETE FROM world_chars WHERE world_id=?", (wid,))
    for x in (char_ids or []):
        try:
            x = int(x)
        except (TypeError, ValueError):
            continue
        if d.execute("SELECT 1 FROM characters WHERE id=? AND deleted=0", (x,)).fetchone():
            d.execute("INSERT OR IGNORE INTO world_chars(world_id, character_id) VALUES(?,?)",
                      (wid, x))


def _set_world_cols(d, wid, col_ids):
    """世界观侧整体替换绑定的故事合集（事务内使用）：仅写入未删除的合集。

    col_ids 为 None 时不动现有绑定（兼容局部更新语义）；
    传列表时全量替换，解绑仅清除 collection_worlds 索引行，合集本体不受影响。
    """
    if col_ids is None:
        return
    d.execute("DELETE FROM collection_worlds WHERE world_id=?", (wid,))
    for x in (col_ids or []):
        try:
            x = int(x)
        except (TypeError, ValueError):
            continue
        if d.execute("SELECT 1 FROM collections WHERE id=? AND deleted=0", (x,)).fetchone():
            d.execute("INSERT OR IGNORE INTO collection_worlds(collection_id, world_id) VALUES(?,?)",
                      (x, wid))


def _set_char_worlds(d, cid, world_ids):
    """角色侧整体替换关联世界观（事务内使用）：仅写入未删除资料条目"""
    d.execute("DELETE FROM world_chars WHERE character_id=?", (cid,))
    for x in (world_ids or []):
        try:
            x = int(x)
        except (TypeError, ValueError):
            continue
        if d.execute("SELECT 1 FROM world_entries WHERE id=? AND deleted=0", (x,)).fetchone():
            d.execute("INSERT OR IGNORE INTO world_chars(world_id, character_id) VALUES(?,?)",
                      (x, cid))


def _set_char_collections(d, cid, sid, bindings):
    """角色侧整体替换「指定状态」的故事合集绑定（事务内使用）。
    bindings: [{collection_id, role_tag}] 或普通 id 列表；role_tag 仅允许 main/support/cameo/''"""
    d.execute("DELETE FROM collection_characters WHERE character_id=? AND state_id=?",
              (cid, sid))
    for b in (bindings or []):
        if isinstance(b, dict):
            x = b.get("collection_id")
            tag = nv(b.get("role_tag")) or ""
        else:
            x = b
            tag = ""
        try:
            x = int(x)
        except (TypeError, ValueError):
            continue
        if tag not in ("main", "support", "cameo", ""):
            tag = ""
        if d.execute("SELECT 1 FROM collections WHERE id=? AND deleted=0", (x,)).fetchone():
            # 角色侧重绑不破坏合集内已调好的登场顺序：追加到该合集队尾（MAX+1）
            d.execute(
                "INSERT OR IGNORE INTO collection_characters(collection_id, character_id, state_id, role_tag, sort_order) "
                "VALUES(?,?,?,?,(SELECT COALESCE(MAX(sort_order), -1) + 1 FROM collection_characters "
                "              WHERE collection_id=?))", (x, cid, sid, tag, x))


# 世界观资料库 API
# ---------------------------------------------------------------------------




# ---------------------------------------------------------------------------
# 世界观图集 / 图片 / 属性 / 排序 / 统计（多图集体系，逻辑镜像角色子图集）
# ---------------------------------------------------------------------------
WORLD_ALBUM_MAX = 20      # 单个条目图集数量上限
WORLD_CAPTION_MAX = 2000  # 单张图片标注字数上限（富文本标记计入长度）


def _world_albums_payload(db, wid):
    """条目图集完整结构（图片含标注；cover 未设置时回退图集首图）"""
    out = []
    for a in db.execute(
            "SELECT id, name, note, cover FROM world_albums"
            " WHERE world_id=? AND deleted=0 ORDER BY sort_order, id", (wid,)).fetchall():
        imgs = [dict(x) for x in db.execute(
            "SELECT id, path, caption FROM world_images"
            " WHERE album_id=? AND deleted=0 ORDER BY sort_order, id", (a["id"],)).fetchall()]
        out.append({
            "id": a["id"], "name": a["name"], "note": a["note"],
            "cover": a["cover"] or (imgs[0]["path"] if imgs else None),
            "images": imgs,
        })
    return out


def _assert_world(wid):
    if not get_db().execute(
            "SELECT 1 FROM world_entries WHERE id=? AND deleted=0", (wid,)).fetchone():
        return fail("资料条目不存在", 404)
    return None


















# ---------------------------------------------------------------------------
# 故事合集模块（合集-章节体系 + 合集-角色/世界观双向绑定）
# ---------------------------------------------------------------------------
MAX_COLLECTIONS = 50    # 合集总数量上限
MAX_CHAPTERS = 1000     # 单个合集内章节数量上限（千章扩容：TOC 分组/搜索/续读/导出分卷配套见 P0-A/P1-B）
DOCX_VOL_CHAPTERS = 300   # DOCX 全章合辑单卷章节数上限（超出强制分卷，文件名含卷号）
PDF_VOL_CHAPTERS = 500    # PDF 打印单卷章节数上限（超出强制分卷渲染）
IMG_SEG_CHAPTERS = 50     # PNG 长图单段章节数上限（超出自动分段输出多图）
MAX_COVER_UPLOAD = 5 * 1024 * 1024   # 合集封面单文件大小上限 5MB
MAX_STATES = 12         # 单个角色内状态数量上限（多状态分支功能）

# ---------------------------------------------------------------------------
# 关系探索（书房推荐 v3.3 定稿）：参数常量集中定义，数值不可调
# ---------------------------------------------------------------------------
W_AA, W_CNJAC, W_COAFF = 0.45, 0.35, 0.20      # S1 内部：数量/比例/好感
W_CS, W_GJAC, W_GRP, W_FRAME = 0.40, 0.25, 0.20, 0.15   # S2 内部：数量/整体重合/少方覆盖/同框
W_S1, W_S2 = 0.55, 0.45                        # 维度权重
W_TRI_ONE, W_TRI_BOTH = 0.15, 0.22             # 三元闭包：单向缺口/双向缺口
HOP_FACTOR, HOP_FLOOR, HOP_MAX_DEPTH = 0.85, 0.40, 5    # 距离纪律
ROLE_IMP = {"main": 1.0, "support": 0.7, "cameo": 0.4, "": 0.6}
FRAME_SAT = 10                                  # 同框饱和次数
_EXPLORE_TTL, _EXPLORE_TOP = 60, 12             # 缓存秒数 / 输出条数
_EXPLORE_POOL_CAP, _EXPLORE_MIN_EDGES = 2000, 10 # 候选池上限 / 冷启动阈值
_EXPLORE_CAND_GEN_CAP = _EXPLORE_POOL_CAP * 10   # 候选生成阶段硬上限（O6 防护栏，正常库远达不到）

# ---------------------------------------------------------------------------
# 内容长度上限（S3）：标题类与正文类统一口径，前端 maxlength 与服务端同值
# ---------------------------------------------------------------------------
MAX_TITLE_LEN = 80          # 世界观条目标题 / 章节标题（与前端 maxlength=80 对齐）
MAX_BRANCH_TITLE_LEN = 60   # 故事分支标题（与前端 branch-title-inp maxlength=60 对齐）
MAX_CONTENT_LEN = 300_000   # 长文正文字符上限（约 30 万字；与 renderRich 降级阈值 40 万留缓冲）
MAX_ALBUM_NOTE_LEN = 500    # 图集说明（与前端 maxlength=500 对齐）
MAX_ALBUM_IMGS = 100        # 单图集图片数上限（与 20 图集 / 50 合集 / 1000 章的口径风格一致）


def to_int(v, default=0):
    """类型安全整数转换（G2）：非数字 / 空值回退 default，杜绝脏数据触发 500"""
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def branches_len_error(branches):
    """S3：故事分支标题/正文长度预校验，超限返回 400 文案（API 层事务外调用）"""
    for a in branches or []:
        if isinstance(a, dict):
            if len(nv(a.get("title")) or "") > MAX_BRANCH_TITLE_LEN:
                return "分支标题最多 %d 个字" % MAX_BRANCH_TITLE_LEN
            if len(nv(a.get("content")) or "") > MAX_CONTENT_LEN:
                return "分支正文过长（最多 %d 字符）" % MAX_CONTENT_LEN
    return None

# 合集内角色出场身份标记（仅隶属于「合集 × 角色」绑定维度，不修改角色档案全局属性）
ROLE_TAGS = ("main", "support", "cameo")
ROLE_TAG_NAMES = {"main": "主角", "support": "配角", "cameo": "路过", "": "未设置"}


def _valid_role_tag(tag):
    """出场身份值规范化：非法值一律回落为未设置（空串）"""
    return tag if tag in ROLE_TAGS else ""


def _active_collection(cid):
    return get_db().execute(
        "SELECT * FROM collections WHERE id=? AND deleted=0", (cid,)).fetchone()


def collection_core(row):
    """合集摘要：补充章节数量、关联角色（角色×状态绑定，按用户绑定顺序）与关联世界观（仅统计未删除对象）"""
    d = dict(row)
    cid = d["id"]
    db = get_db()
    d["chapter_count"] = db.execute(
        "SELECT COUNT(*) c FROM chapters WHERE collection_id=? AND deleted=0", (cid,)).fetchone()["c"]
    d["read_count"] = db.execute(
        "SELECT COUNT(DISTINCT chapter_id) c FROM collection_read_logs WHERE collection_id=?",
        (cid,)).fetchone()["c"]
    # 绑定维度升级为「角色 + 角色状态」：每个 (角色, 状态) 是一条独立关联条目（保留用户绑定顺序）
    d["characters"] = [dict(r) for r in db.execute(
        "SELECT c.id, c.name, cc.state_id AS state_id, "
        "       CASE WHEN s.is_default=1 THEN NULL ELSE s.name END AS state_name, "
        "       s.cover AS cover, s.status AS status, cc.role_tag AS role_tag, "
        "       COALESCE(NULLIF(s.cover,''), NULLIF(c.cover,''), "
        "                (SELECT ci.path FROM character_images ci JOIN character_albums al ON al.id=ci.album_id "
        "                 WHERE ci.character_id=c.id AND ci.deleted=0 AND al.deleted=0 AND ci.path IS NOT NULL "
        "                 ORDER BY al.sort_order, al.id, ci.sort_order, ci.id LIMIT 1)) AS cover_eff "
        "FROM collection_characters cc "
        "JOIN characters c ON c.id = cc.character_id AND c.deleted=0 "
        "LEFT JOIN character_states s ON s.id = cc.state_id "
        "WHERE cc.collection_id=? ORDER BY cc.sort_order, cc.rowid", (cid,)).fetchall()]
    d["worlds"] = [dict(r) for r in db.execute(
        "SELECT w.id, w.title FROM world_entries w "
        "JOIN collection_worlds cw ON cw.world_id = w.id "
        "WHERE cw.collection_id=? AND w.deleted=0 ORDER BY w.title", (cid,)).fetchall()]
    return d


def _collection_cores_batch(rows):
    """合集摘要批量化（替代逐合集 3 子查询的 N+1）：3 个聚合查询 + dict 合并，
    响应结构与 collection_core 完全一致（另附 read_count 已读章节数）"""
    db = get_db()
    chap = {r["collection_id"]: r["c"] for r in db.execute(
        "SELECT collection_id, COUNT(*) c FROM chapters WHERE deleted=0 GROUP BY collection_id").fetchall()}
    read = {r["collection_id"]: r["c"] for r in db.execute(
        "SELECT collection_id, COUNT(DISTINCT chapter_id) c FROM collection_read_logs "
        "GROUP BY collection_id").fetchall()}
    chars = {}
    for r in db.execute(
            "SELECT cc.collection_id, c.id, c.name, cc.state_id AS state_id, "
            "       CASE WHEN s.is_default=1 THEN NULL ELSE s.name END AS state_name, "
            "       s.cover AS cover, s.status AS status, cc.role_tag AS role_tag, "
            "       COALESCE(NULLIF(s.cover,''), NULLIF(c.cover,''), "
            "                (SELECT ci.path FROM character_images ci JOIN character_albums al ON al.id=ci.album_id "
            "                 WHERE ci.character_id=c.id AND ci.deleted=0 AND al.deleted=0 AND ci.path IS NOT NULL "
            "                 ORDER BY al.sort_order, al.id, ci.sort_order, ci.id LIMIT 1)) AS cover_eff "
            "FROM collection_characters cc "
            "JOIN characters c ON c.id = cc.character_id AND c.deleted=0 "
            "LEFT JOIN character_states s ON s.id = cc.state_id "
            "ORDER BY cc.collection_id, cc.sort_order, cc.rowid").fetchall():
        chars.setdefault(r["collection_id"], []).append(
            {k: r[k] for k in ("id", "name", "state_id", "state_name", "cover", "status", "role_tag", "cover_eff")})
    worlds = {}
    for r in db.execute(
            "SELECT cw.collection_id, w.id, w.title FROM collection_worlds cw "
            "JOIN world_entries w ON w.id = cw.world_id AND w.deleted=0 "
            "ORDER BY cw.collection_id, w.title").fetchall():
        worlds.setdefault(r["collection_id"], []).append({"id": r["id"], "title": r["title"]})
    out = []
    for r in rows:
        d = dict(r)
        cid = d["id"]
        d["chapter_count"] = chap.get(cid, 0)
        d["read_count"] = read.get(cid, 0)
        d["characters"] = chars.get(cid, [])
        d["worlds"] = worlds.get(cid, [])
        out.append(d)
    return out


def _set_col_bindings(d, table, col_id, ids, col, src):
    """绑定整体替换（事务内使用）：自动过滤不存在/已删除的对象，仅写入有效绑定"""
    d.execute(f"DELETE FROM {table} WHERE collection_id=?", (col_id,))
    for x in (ids or []):
        try:
            x = int(x)
        except (TypeError, ValueError):
            continue
        if d.execute(f"SELECT 1 FROM {src} WHERE id=? AND deleted=0", (x,)).fetchone():
            d.execute(f"INSERT OR IGNORE INTO {table}(collection_id, {col}) VALUES(?,?)",
                      (col_id, x))


def _set_col_chars(d, cid, bindings=None, char_ids=None, role_tags=None):
    """整体替换合集绑定角色（事务内使用）。绑定维度升级为「角色 + 角色状态」。

    新格式 bindings: [{character_id, state_id, role_tag}] —— 同一角色不同状态可
    独立加入/退出合集、独立设置出场身份；state_id 缺省时按该角色默认状态。
    旧格式（char_ids + role_tags）兼容：state_id 按各角色默认状态。

    返回：发生绑定/身份变化的 (角色, 状态) 集合（供调用方按状态生成版本快照）。
    """
    # 先读取现有身份（必须在 DELETE 之前，否则旧格式保存时 role_tag 会被静默清空）
    cur_tags = {}
    for r in d.execute(
            "SELECT character_id, role_tag FROM collection_characters WHERE collection_id=?",
            (cid,)).fetchall():
        cur_tags.setdefault(r["character_id"], (r["role_tag"] or ""))
    d.execute("DELETE FROM collection_characters WHERE collection_id=?", (cid,))
    changed = set()
    if bindings is not None:
        # bindings 列表顺序即登场角色展示顺序：写入 sort_order（头像行拖拽排序的数据基础）
        for bi, b in enumerate(bindings or []):
            if not isinstance(b, dict):
                continue
            x = b.get("character_id")
            try:
                x = int(x)
            except (TypeError, ValueError):
                continue
            if not d.execute("SELECT 1 FROM characters WHERE id=? AND deleted=0", (x,)).fetchone():
                continue
            s = b.get("state_id")
            try:
                s = int(s) if s not in (None, "") else None
            except (TypeError, ValueError):
                s = None
            if s is None:
                s = _state_default_id(d, x)
            tag = _valid_role_tag(b.get("role_tag"))
            d.execute(
                "INSERT OR IGNORE INTO collection_characters(collection_id, character_id, state_id, role_tag, sort_order) "
                "VALUES(?,?,?,?,?)", (cid, x, s, tag, bi))
            changed.add((x, s))
        return changed
    # 旧格式兼容：char_ids + role_tags（cur_tags 已在 DELETE 前读取）
    rt = {}
    for k, v in (role_tags or {}).items():
        try:
            k = int(k)
        except (TypeError, ValueError):
            continue
        rt[k] = _valid_role_tag(v)
    for xi, x in enumerate(char_ids or []):   # 旧格式同样按列表顺序写入 sort_order
        try:
            x = int(x)
        except (TypeError, ValueError):
            continue
        if not d.execute("SELECT 1 FROM characters WHERE id=? AND deleted=0", (x,)).fetchone():
            continue
        s = _state_default_id(d, x)
        tag = rt.get(x, cur_tags.get(x, ""))
        d.execute(
            "INSERT OR IGNORE INTO collection_characters(collection_id, character_id, state_id, role_tag, sort_order) "
            "VALUES(?,?,?,?,?)", (cid, x, s, tag, xi))
        if tag != cur_tags.get(x, ""):
            changed.add((x, s))
    return changed


def _set_col_worlds(d, cid, ids):
    _set_col_bindings(d, "collection_worlds", cid, ids, "world_id", "world_entries")


def _valid_collection_cover(v):
    """合集封面路径校验：空串/None → NULL（无封面）；其余必须为 uploads/ 相对路径（返回 None 表示非法）"""
    if v is None:
        return None
    cv = nv(v) if isinstance(v, str) else ""
    if not cv:
        return ""
    if not cv.startswith("uploads/"):
        return None
    return cv


def _old_collection_cover(db, cid, new_cover):
    """取合集旧封面路径；仅当旧路径与新路径不同时返回（供替换后删除磁盘文件）"""
    row = db.execute("SELECT cover FROM collections WHERE id=?", (cid,)).fetchone()
    old = row["cover"] if row else None
    return old if old and old != new_cover else None












def _graph_edge_validate(cid, b):
    """校验自定义连线参数：两端均为绑定到本合集的角色；返回 (from_char, to_char, note, direction) 或 (None, 错误)。
    direction：both=双向（默认）/ ab=from_char(小id)→to_char(大id) 单向 / ba=大id→小id 单向；
    from/to 规范化为 (小id, 大id) 存储，方向语义在 direction 字段区分。"""
    db = get_db()
    fc, tc = b.get("from_char"), b.get("to_char")
    if not isinstance(fc, int) or not isinstance(tc, int) or fc == tc:
        return None, "参数无效（需两个不同角色）"
    ph = "(SELECT DISTINCT character_id FROM collection_characters WHERE collection_id=? AND character_id=?)"
    for x in (fc, tc):
        if not db.execute(
                "SELECT 1 FROM characters WHERE id=? AND deleted=0 AND EXISTS%s" % ph,
                (x, cid, x)).fetchone():
            return None, "角色未绑定到此合集"
    note = (nv(b.get("note")) or "")[:100]
    direction = b.get("direction") or "both"
    if direction not in ("both", "ab", "ba"):
        direction = "both"
    key = (min(fc, tc), max(fc, tc))
    return (key[0], key[1], note, direction), None
































# 章节插图：路径白名单正则（[img]uploads/chapters/<32hex>.<ext>[/img]，与 common.js renderRich 同口径）
CHAPTER_IMG_RE = re.compile(r"\[img\](uploads/chapters/[0-9a-f]{32}\.(?:jpg|jpeg|png|webp))\[/img\]", re.I)
# 宽松计数正则（配额校验专用）：统计全部 [img] 标记，防止非规范路径标记绕过每章插图配额
# （P2-BUG17：白名单正则仅用于磁盘回收等「本模块文件路径提取」场景，不做配额依据）
CHAPTER_IMG_ANY_RE = re.compile(r"\[img\](.*?)\[/img\]", re.I | re.S)
CHAPTER_IMG_EXT = {"jpg", "jpeg", "png", "webp"}   # 章节插图格式白名单（不含 gif）
MAX_CHAPTER_IMG = 5 * 1024 * 1024                  # 章节插图单文件上限 5MB
MAX_CHAPTER_IMGS = 50                              # 每活跃章节插图数量上限




# 富文本标记剥离正则（单点定义，字数统计等所有剥标记处统一引用；
# 必须覆盖全部开/闭标记，漏一项会导致每对标记多计字数）
_RICH_MARK_RE = re.compile(
    r"\[/?(?:b|i|spoiler)\]|\[c=[^\]]*\]|\[/c\]|\[s=[^\]]*\]|\[/s\]")


def _chapter_word_count(content):
    """章节字数：剥离全部 [img] 标记块（含非法格式，阅读时渲染为占位而非文本）、
    其余富文本标记与全部空白后的字符数"""
    t = re.sub(r"\[img\].*?\[/img\]", "", content or "", flags=re.S | re.I)
    t = _RICH_MARK_RE.sub("", t)
    return len(re.sub(r"\s", "", t))


ORPHAN_GRACE_DAYS = 7   # 孤儿插图保护期：近 7 天上传的文件不进入删除候选（防误删进行中的草稿插图）


def _chapter_img_orphans():
    """扫描 uploads/chapters/ 下未被任何引用的插图。
    返回 (candidates, protected)：candidates 含 {path, size, mtime}（已过保护期），
    protected 为保护期内未引用文件数量（不返回明细，避免误删）。"""
    db = get_db()
    refs = _all_referenced_paths(db)
    ref_names = {p.rsplit("/", 1)[-1] for p in refs if p.startswith("uploads/chapters/")}
    subdir = os.path.join(UPLOAD_DIR, "chapters")
    if not os.path.isdir(subdir):
        return [], 0
    grace = datetime.now().timestamp() - ORPHAN_GRACE_DAYS * 86400
    candidates, protected = [], 0
    for fn in os.listdir(subdir):
        if fn.startswith(".") or "." not in fn:
            continue
        if fn in ref_names:
            continue
        full = os.path.join(subdir, fn)
        if not os.path.isfile(full):
            continue
        st = os.stat(full)
        item = {"path": "uploads/chapters/" + fn, "size": st.st_size,
                "mtime": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M")}
        if st.st_mtime < grace:
            candidates.append(item)
        else:
            protected += 1
    candidates.sort(key=lambda x: x["path"])
    return candidates, protected














# ---------------------------------------------------------------------------
# 今日随机角色 / 最近浏览 / 编辑器草稿
# ---------------------------------------------------------------------------












# ---------------------------------------------------------------------------
# 批量操作 API（编辑模式）
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# 备份导出 / 导入恢复
# ---------------------------------------------------------------------------
# 备份覆盖全部用户数据（含系统设置 / 浏览记录 / 草稿 / 阅读日志 / 出场登记 / 自定义连线 /
# 世界观关联角色 / 关系类型；顺序即覆盖导入的插入顺序，被依赖表在前）
BACKUP_TABLES = ["settings", "tags", "story_groups", "characters", "character_states",
                 "story_branches", "character_images", "character_albums", "character_attrs",
                 "character_tags", "character_groups", "relations", "affections",
                 "world_entries", "world_albums", "world_images", "world_chars",
                 "collections", "chapters", "collection_characters", "collection_worlds",
                 "collection_read_logs", "collection_char_appearances", "collection_graph_edges",
                 "drafts", "visit_logs", "study_notes", "calendar_notes",
                 "version_snapshots", "op_logs"]

# 各表在导入时的列顺序（覆盖导入保留原 ID 时使用）
_OVERWRITE_COLS = {
    "tags": ["id", "name", "color", "created_at"],
    "story_groups": ["id", "name", "description", "custom_cover", "sort_order", "deleted", "deleted_at"],
    "characters": ["id", "name", "intro", "story", "cover", "status",
                   "pinned", "starred", "sort_order", "archive_no", "created_at", "updated_at",
                   "deleted", "deleted_at"],
    "character_states": ["id", "character_id", "name", "is_default", "intro", "story",
                         "cover", "status", "sort_order", "aff_group_order", "created_at", "updated_at"],
    "story_branches": ["id", "character_id", "state_id", "title", "content", "sort_order",
                       "created_at", "updated_at"],
    "character_images": ["id", "character_id", "state_id", "path", "caption", "sort_order",
                         "album_id", "deleted", "deleted_at"],
    "character_albums": ["id", "character_id", "state_id", "name", "note", "sort_order",
                         "created_at", "updated_at", "deleted", "deleted_at"],
    "character_attrs": ["id", "character_id", "state_id", "attr_key", "attr_value", "sort_order"],
    "character_tags": ["character_id", "state_id", "tag_id"],
    "character_groups": ["character_id", "state_id", "group_id", "sort_order"],
    "relations": ["id", "from_id", "to_id", "state_id", "to_state_id", "description", "bidirectional",
                  "color", "created_at", "deleted", "deleted_at"],
    "affections": ["id", "from_id", "to_id", "state_id", "to_state_id", "value", "note", "rel_group",
                   "sort_order", "created_at"],
    "world_entries": ["id", "title", "content", "images", "pinned", "sort_order",
                      "category", "created_at", "updated_at", "deleted", "deleted_at"],
    "world_albums": ["id", "world_id", "name", "note", "cover", "sort_order",
                     "created_at", "updated_at", "deleted", "deleted_at"],
    "world_images": ["id", "world_id", "album_id", "path", "caption", "sort_order",
                     "deleted", "deleted_at"],
    "collections": ["id", "name", "intro", "cover", "sort_order", "created_at", "updated_at",
                    "deleted", "deleted_at"],
    "chapters": ["id", "collection_id", "title", "content", "sort_order",
                 "created_at", "updated_at", "deleted", "deleted_at"],
    "collection_characters": ["collection_id", "character_id", "state_id", "role_tag"],
    "collection_worlds": ["collection_id", "world_id"],
    "version_snapshots": ["id", "target_type", "target_id", "state_id", "version_no", "data", "created_at"],
    "op_logs": ["id", "op_type", "target_type", "target_id", "summary", "created_at"],
    "settings": ["key", "value"],
    "world_chars": ["world_id", "character_id"],
    "collection_read_logs": ["id", "collection_id", "chapter_id", "read_at"],
    "collection_char_appearances": ["id", "collection_id", "chapter_id", "character_id",
                                    "state_id", "created_at"],
    "collection_graph_edges": ["id", "collection_id", "from_char", "to_char",
                               "direction", "note", "created_at"],
    "drafts": ["draft_key", "payload", "updated_at"],
    "visit_logs": ["id", "character_id", "visited_at"],
    "study_notes": ["id", "content", "color", "created_at", "updated_at"],
    "calendar_notes": ["note_date", "content", "updated_at"],
}




def _backfill_default_albums(db):
    """为未归属子图集的图片补建「默认图集」并归位（幂等；备份导入兼容）"""
    db.execute(
        "INSERT INTO character_albums(character_id, name, note, sort_order, created_at, updated_at) "
        "SELECT DISTINCT ci.character_id, '默认图集', NULL, 0, "
        "       datetime('now','localtime'), datetime('now','localtime') "
        "FROM character_images ci "
        "WHERE ci.album_id IS NULL AND ci.deleted=0 AND NOT EXISTS ("
        "  SELECT 1 FROM character_albums a"
        "  WHERE a.character_id = ci.character_id AND a.deleted = 0)")
    db.execute(
        "UPDATE character_images SET album_id = ("
        "  SELECT a.id FROM character_albums a"
        "  WHERE a.character_id = character_images.character_id AND a.deleted = 0"
        "  ORDER BY a.sort_order, a.id LIMIT 1)"
        " WHERE album_id IS NULL AND deleted = 0 AND EXISTS ("
        "  SELECT 1 FROM character_albums a"
        "  WHERE a.character_id = character_images.character_id AND a.deleted = 0)")


def _backfill_world_albums(db):
    """为世界观旧平铺配图（images JSON）补建「默认图集」并逐张迁入（幂等；备份导入兼容）"""
    db.execute(
        "INSERT INTO world_albums(world_id, name, note, sort_order, created_at, updated_at) "
        "SELECT DISTINCT w.id, '默认图集', NULL, 0, "
        "       datetime('now','localtime'), datetime('now','localtime') "
        "FROM world_entries w "
        "WHERE w.deleted=0 AND w.images IS NOT NULL AND w.images != '[]' AND NOT EXISTS ("
        "  SELECT 1 FROM world_albums a WHERE a.world_id = w.id AND a.deleted = 0)")
    rows = db.execute(
        "SELECT id, images FROM world_entries"
        " WHERE deleted=0 AND images IS NOT NULL AND images != '[]'").fetchall()
    for wid_, raw in rows:
        try:
            paths = json.loads(raw or "[]")
        except (ValueError, TypeError):
            continue
        if not isinstance(paths, list) or not paths:
            continue
        alb = db.execute(
            "SELECT id FROM world_albums WHERE world_id=? AND deleted=0"
            " ORDER BY sort_order, id LIMIT 1", (wid_,)).fetchone()
        if not alb:
            continue
        existing = {r[0] for r in db.execute(
            "SELECT path FROM world_images WHERE world_id=? AND deleted=0", (wid_,)).fetchall()}
        base = db.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM world_images WHERE world_id=?",
            (wid_,)).fetchone()[0]
        for i, p in enumerate(paths):
            if not p or p in existing:
                continue
            db.execute(
                "INSERT INTO world_images(world_id, album_id, path, caption, sort_order)"
                " VALUES(?,?,?,?,?)", (wid_, alb["id"], p, "", base + i))


def _backfill_missing_states(db):
    """为缺少角色状态的旧库/旧备份补建唯一默认状态，并把 state_id 为 NULL/0 的
    附属数据归位到该角色默认状态（幂等；备份导入兼容）"""
    rows = db.execute(
        "SELECT c.id, c.intro, c.story, c.cover, c.status FROM characters c "
        "WHERE NOT EXISTS (SELECT 1 FROM character_states s WHERE s.character_id=c.id)").fetchall()
    for r in rows:
        db.execute(
            "INSERT INTO character_states(character_id, name, is_default, intro, story, cover, status) "
            "VALUES(?,?,1,?,?,?,?)",
            (r["id"], "默认状态", r["intro"], r["story"], r["cover"],
             valid_status(r["status"], "unknown")))
    for t, col in (("story_branches", "character_id"), ("character_albums", "character_id"),
                   ("character_images", "character_id"), ("character_attrs", "character_id"),
                   ("character_tags", "character_id"), ("character_groups", "character_id"),
                   ("relations", "from_id"), ("affections", "from_id"),
                   ("collection_characters", "character_id")):
        try:
            db.execute(
                f"UPDATE {t} SET state_id = ("
                f"  SELECT s.id FROM character_states s WHERE s.character_id = {t}.{col} "
                f"  AND s.is_default=1 LIMIT 1) "
                f"WHERE (state_id IS NULL OR state_id=0) AND EXISTS ("
                f"  SELECT 1 FROM character_states s WHERE s.character_id = {t}.{col} "
                f"  AND s.is_default=1)")
        except sqlite3.Error:
            pass


def _import_data(db, tables, mode, mp):
    """把备份数据写入数据库。mode: overwrite 覆盖 / append 追加。mp: 路径映射函数。
    返回 (counts, warnings)：counts 为真实入库行数；warnings 汇总被跳过的数据明细（P2-B1）。"""
    counts = {}
    warn = {}   # P2-B1：跳行明细 {原因: 条数}，随导入响应下发，杜绝静默丢数据不可见

    def _skip(reason):
        warn[reason] = warn.get(reason, 0) + 1

    if mode == "overwrite":
        # 清空全部业务数据；系统设置仅在备份包包含 settings 数据时清空恢复（老版本备份不含则保留现状）
        for t in ["version_snapshots", "op_logs", "world_entries", "relations", "affections",
                  "world_albums", "world_images", "world_chars",
                  "character_tags", "character_groups", "character_attrs",
                  "character_images", "character_albums", "story_branches", "character_states",
                  "characters", "story_groups", "tags",
                  "collections", "chapters", "collection_characters", "collection_worlds",
                  "collection_read_logs", "collection_char_appearances", "collection_graph_edges",
                  "study_notes", "calendar_notes"]:
            db.execute(f"DELETE FROM {t}")
        db.execute("DELETE FROM visit_logs")
        db.execute("DELETE FROM drafts")
        if tables.get("settings"):
            db.execute("DELETE FROM settings")
        for t in BACKUP_TABLES:
            counts[t] = 0
            for row in tables.get(t) or []:
                r = dict(row)
                # 覆盖导入：显式保留原 ID，保证关系/关联引用有效
                if t == "settings":
                    cols = {"key": r.get("key"), "value": r.get("value")}
                elif t == "characters":
                    cols = r
                    cols["status"] = valid_status(cols.get("status"))
                    cols["name"] = cols.get("name") or "未命名角色"
                    # P0-B1：未删除角色重名时按追加导入同款规则改名（ID 保留、下游引用不受影响），
                    # 防止 uq_characters_name_live 使第二条同名 INSERT OR IGNORE 被静默吞行
                    if not cols.get("deleted"):
                        cols["name"] = _unique_char_name(db, cols["name"])
                    cols["cover"] = mp(cols.get("cover"))
                    # 老版本备份无软删除字段，按正常数据处理
                    cols.setdefault("deleted", 0)
                    cols.setdefault("deleted_at", None)
                elif t == "character_states":
                    cols = dict(r)
                    cols["cover"] = mp(cols.get("cover"))
                    cols.setdefault("is_default", 0)
                elif t == "character_images":
                    cols = {"character_id": r.get("character_id"), "path": mp(r.get("path")),
                            "caption": r.get("caption"), "sort_order": r.get("sort_order") or 0,
                            "album_id": r.get("album_id"),
                            "deleted": 1 if r.get("deleted") else 0,
                            "deleted_at": r.get("deleted_at"), "id": r.get("id"),
                            "state_id": r.get("state_id")}
                elif t == "world_entries":
                    cols = dict(r)
                    try:
                        cols["images"] = json.dumps([mp(p) for p in json.loads(r.get("images") or "[]")],
                                                    ensure_ascii=False)
                    except (ValueError, TypeError):
                        cols["images"] = "[]"
                    cols["title"] = cols.get("title") or "未命名资料"
                    cols.setdefault("deleted", 0)
                    cols.setdefault("deleted_at", None)
                elif t == "world_albums":
                    cols = dict(r)
                    cols["cover"] = mp(cols.get("cover"))
                    cols.setdefault("deleted", 0)
                    cols.setdefault("deleted_at", None)
                elif t == "world_images":
                    cols = dict(r)
                    cols["path"] = mp(cols.get("path"))
                    cols.setdefault("deleted", 0)
                    cols.setdefault("deleted_at", None)
                elif t in ("story_groups", "relations", "collections", "chapters"):
                    cols = dict(r)
                    if t == "collections":
                        cols["cover"] = mp(cols.get("cover"))
                    cols.setdefault("deleted", 0)
                    cols.setdefault("deleted_at", None)
                elif t == "affections":
                    cols = dict(r)
                    cols["value"] = parse_aff_value(r.get("value")) or 50
                    cols.setdefault("rel_group", "其他")
                elif t == "collection_characters":
                    cols = dict(r)
                    cols["role_tag"] = _valid_role_tag(r.get("role_tag"))
                else:
                    cols = r
                col_list = _OVERWRITE_COLS[t]
                sql = f"INSERT OR IGNORE INTO {t} ({','.join(col_list)}) VALUES ({','.join('?'*len(col_list))})"
                cur = db.execute(sql, [cols.get(c, None) for c in col_list])
                # P0-B1：rowcount 记录真实插入数（INSERT OR IGNORE 冲突行计 0），counts 不再虚报
                inserted = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
                counts[t] += inserted
                if not inserted:
                    _skip(f"{t}：约束冲突被跳过")
        # 老版本备份（无子图集表 / 无 album_id 列）导入后：为未归属图片补建「默认图集」
        _backfill_default_albums(db)
        # 老版本备份（无 world_albums 表）导入后：为世界观旧平铺配图补建「默认图集」（复用启动迁移逻辑）
        _backfill_world_albums(db)
        # 老版本备份（无 character_states 表）导入后：为角色补建默认状态并把未分配数据归位
        _backfill_missing_states(db)
        return counts, warn

    # ---- 追加导入：处理 ID 冲突与唯一名复用 ----
    tag_map, group_map, char_map = {}, {}, {}
    for r in tables.get("tags") or []:
        name = r.get("name") or "未命名标签"
        exist = db.execute("SELECT id FROM tags WHERE name=?", (name,)).fetchone()
        if exist:
            tag_map[r.get("id")] = exist["id"]
        else:
            cur = db.execute("INSERT INTO tags(name, color) VALUES(?,?)",
                             (name, r.get("color") or FALLBACK_COLOR))
            tag_map[r.get("id")] = cur.lastrowid
    for r in tables.get("story_groups") or []:
        name = r.get("name") or "未命名分组"
        deleted = 1 if r.get("deleted") else 0
        exist = db.execute("SELECT id FROM story_groups WHERE name=? AND deleted=0", (name,)).fetchone()
        if exist and not deleted:
            group_map[r.get("id")] = exist["id"]
        else:
            # P1-BUG14：story_groups.name 为表级唯一索引（覆盖回收站行，与 characters 的
            # 部分唯一索引不同）——本地存在同名软删分组、或导入包内多个同名分组时，
            # 直接 INSERT 会撞 UNIQUE 使整个导入事务回滚。处置：沿用角色导入的
            # 「（导入N）」改名惯例落库（软删标记/描述/删除时间原样保留，绑定引用经
            # group_map 重映射）；存活同名+导入存活行仍走上方复用分支。
            final = _unique_group_name(db, name)
            cur = db.execute(
                "INSERT INTO story_groups(name, description, deleted, deleted_at) VALUES(?,?,?,?)",
                (final, r.get("description"), deleted, r.get("deleted_at")))
            group_map[r.get("id")] = cur.lastrowid
    counts["characters"] = 0
    for r in tables.get("characters") or []:
        ts = r.get("created_at") or now_str()
        deleted = 1 if r.get("deleted") else 0
        # 角色名唯一性：追加导入的未删除角色若与现存档案重名，自动改名「XXX（导入N）」
        final_name = r.get("name") or "未命名角色"
        if not deleted:
            final_name = _unique_char_name(db, final_name)
        cur = db.execute(
            "INSERT INTO characters(name, intro, story, cover, status, pinned, sort_order, archive_no, "
            "created_at, updated_at, deleted, deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (final_name, r.get("intro"), r.get("story"), mp(r.get("cover")),
             valid_status(r.get("status"), "unknown"),
             1 if r.get("pinned") else 0, r.get("sort_order") or 0, parse_archive_no(r.get("archive_no")),
             ts, r.get("updated_at") or now_str(), deleted, r.get("deleted_at")))
        char_map[r.get("id")] = cur.lastrowid
        counts["characters"] += 1
    # ---- 角色状态（追加导入：重映射角色 ID；旧备份无 states 时自动补默认状态）----
    state_map = {}
    counts["character_states"] = 0
    for r in tables.get("character_states") or []:
        cid = char_map.get(r.get("character_id"))
        if not cid:
            _skip("角色状态：所属角色缺失")
            continue
        cur = db.execute(
            "INSERT INTO character_states(character_id, name, is_default, intro, story, cover, status, "
            "sort_order, aff_group_order, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (cid, r.get("name") or "默认状态", 1 if r.get("is_default") else 0,
             r.get("intro"), r.get("story"), mp(r.get("cover")),
             valid_status(r.get("status"), "unknown"),
             r.get("sort_order") or 0, r.get("aff_group_order"),
             r.get("created_at") or now_str(),
             r.get("updated_at") or now_str()))
        state_map[r.get("id")] = cur.lastrowid
        counts["character_states"] += 1

    def _sid_of(cid, old_sid):
        """把旧备份的 state_id 映射为新状态；旧备份（无 states）回退角色默认状态并兜底创建"""
        s = state_map.get(old_sid)
        if s:
            return s
        row = db.execute(
            "SELECT id FROM character_states WHERE character_id=? AND is_default=1",
            (cid,)).fetchone()
        if row:
            return row["id"]
        cur = db.execute(
            "INSERT INTO character_states(character_id, name, is_default) VALUES(?,?,1)",
            (cid, "默认状态"))
        counts["character_states"] = counts.get("character_states", 0) + 1
        return cur.lastrowid
    counts["story_branches"] = 0
    for r in tables.get("story_branches") or []:
        cid = char_map.get(r.get("character_id"))
        if not cid:
            _skip("故事分支：所属角色缺失")
            continue
        db.execute(
            "INSERT INTO story_branches(character_id, state_id, title, content, sort_order, "
            "created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
            (cid, _sid_of(cid, r.get("state_id")), r.get("title"), r.get("content"),
             r.get("sort_order") or 0, r.get("created_at") or now_str(),
             r.get("updated_at") or now_str()))
        counts["story_branches"] += 1
    # ---- 子图集（追加导入：重映射角色 ID，图片归属随后按旧 album_id 重挂）----
    album_map = {}
    counts["character_albums"] = 0
    for r in tables.get("character_albums") or []:
        cid = char_map.get(r.get("character_id"))
        if not cid:
            _skip("子图集：所属角色缺失")
            continue
        cur = db.execute(
            "INSERT INTO character_albums(character_id, state_id, name, note, sort_order, "
            "created_at, updated_at, deleted, deleted_at) VALUES(?,?,?,?,?,?,?,?,?)",
            (cid, _sid_of(cid, r.get("state_id")), r.get("name") or "默认图集", r.get("note"),
             r.get("sort_order") or 0, r.get("created_at") or now_str(),
             r.get("updated_at") or now_str(), 1 if r.get("deleted") else 0, r.get("deleted_at")))
        album_map[r.get("id")] = cur.lastrowid
        counts["character_albums"] += 1
    counts["character_images"] = 0
    for r in tables.get("character_images") or []:
        cid = char_map.get(r.get("character_id"))
        if not cid:
            _skip("图片：所属角色缺失")
            continue
        album_id = album_map.get(r.get("album_id")) if r.get("album_id") is not None else None
        db.execute(
            "INSERT INTO character_images(character_id, state_id, album_id, path, caption, sort_order, "
            "deleted, deleted_at) VALUES(?,?,?,?,?,?,?,?)",
            (cid, _sid_of(cid, r.get("state_id")), album_id, mp(r.get("path")), r.get("caption"),
             r.get("sort_order") or 0, 1 if r.get("deleted") else 0, r.get("deleted_at")))
        counts["character_images"] += 1
    counts["character_attrs"] = 0
    for r in tables.get("character_attrs") or []:
        cid = char_map.get(r.get("character_id"))
        if not cid:
            _skip("属性：所属角色缺失")
            continue
        db.execute(
            "INSERT INTO character_attrs(character_id, state_id, attr_key, attr_value, sort_order) "
            "VALUES(?,?,?,?,?)",
            (cid, _sid_of(cid, r.get("state_id")), r.get("attr_key"), r.get("attr_value"),
             r.get("sort_order") or 0))
        counts["character_attrs"] += 1
    for r in tables.get("character_tags") or []:
        cid, tid = char_map.get(r.get("character_id")), tag_map.get(r.get("tag_id"))
        if cid and tid:
            db.execute(
                "INSERT OR IGNORE INTO character_tags(character_id, state_id, tag_id) VALUES(?,?,?)",
                (cid, _sid_of(cid, r.get("state_id")), tid))
        else:
            _skip("标签关联：角色或标签缺失")   # P2-B1：孤儿引用不再静默
    for r in tables.get("character_groups") or []:
        cid, gid = char_map.get(r.get("character_id")), group_map.get(r.get("group_id"))
        if cid and gid:
            # 保留导入包中的组内排序；缺失则放该组末尾
            # P1-B1：sort_order=0 是合法值，不得 `or None` 吞成 NULL（否则落到 COALESCE 的 MAX+1 末尾）
            db.execute(
                "INSERT OR IGNORE INTO character_groups(character_id, state_id, group_id, sort_order) "
                "SELECT ?, ?, ?, COALESCE(?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM character_groups WHERE group_id = ?))",
                (cid, _sid_of(cid, r.get("state_id")), gid, r.get("sort_order"), gid))
        else:
            _skip("分组关联：角色或分组缺失")   # P2-B1：孤儿引用不再静默
    counts["relations"] = 0
    for r in tables.get("relations") or []:
        f, t = char_map.get(r.get("from_id")), char_map.get(r.get("to_id"))
        if not f or not t:
            _skip("关系：角色缺失")   # P2-B1
            continue
        db.execute(
            "INSERT INTO relations(from_id, to_id, state_id, to_state_id, description, bidirectional, color, deleted, deleted_at) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (f, t, _sid_of(f, r.get("state_id")), _sid_of(t, r.get("to_state_id")),
             r.get("description"), 1 if r.get("bidirectional") else 0,
             r.get("color") or FALLBACK_COLOR, 1 if r.get("deleted") else 0, r.get("deleted_at")))
        counts["relations"] += 1
    counts["affections"] = 0
    for r in tables.get("affections") or []:
        f, t = char_map.get(r.get("from_id")), char_map.get(r.get("to_id"))
        if not f or not t:
            _skip("好感：角色缺失")   # P2-B1
            continue
        if f == t:
            _skip("好感：指向自身")   # P2-B1：无效条目不导入，但明示
            continue
        db.execute(
            "INSERT OR IGNORE INTO affections(from_id, to_id, state_id, to_state_id, value, note, rel_group, sort_order) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (f, t, _sid_of(f, r.get("state_id")), _sid_of(t, r.get("to_state_id")),
             parse_aff_value(r.get("value")) or 50, r.get("note"),
             r.get("rel_group") or "其他", r.get("sort_order") or 0))
        counts["affections"] += 1
    counts["world_entries"] = 0
    world_map = {}
    for r in tables.get("world_entries") or []:
        try:
            imgs = json.dumps([mp(p) for p in json.loads(r.get("images") or "[]")], ensure_ascii=False)
        except (ValueError, TypeError):
            imgs = "[]"
        cur = db.execute(
            "INSERT INTO world_entries(title, content, images, pinned, sort_order, category, "
            "created_at, updated_at, deleted, deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (r.get("title") or "未命名资料", r.get("content"), imgs,
             1 if r.get("pinned") else 0, r.get("sort_order") or 0, r.get("category"),
             r.get("created_at") or now_str(), r.get("updated_at") or now_str(),
             1 if r.get("deleted") else 0, r.get("deleted_at")))
        world_map[r.get("id")] = cur.lastrowid
        counts["world_entries"] += 1
    # ---- 世界观图集 / 图片 / 属性（追加导入：重映射世界观 ID）----
    walb_map = {}
    counts["world_albums"] = 0
    for r in tables.get("world_albums") or []:
        wid = world_map.get(r.get("world_id"))
        if not wid:
            _skip("世界观图集：所属资料缺失")   # P2-B1
            continue
        cur = db.execute(
            "INSERT INTO world_albums(world_id, name, note, cover, sort_order, "
            "created_at, updated_at, deleted, deleted_at) VALUES(?,?,?,?,?,?,?,?,?)",
            (wid, r.get("name") or "未命名图集", r.get("note"), mp(r.get("cover")),
             r.get("sort_order") or 0,
             r.get("created_at") or now_str(), r.get("updated_at") or now_str(),
             1 if r.get("deleted") else 0, r.get("deleted_at")))
        walb_map[r.get("id")] = cur.lastrowid
        counts["world_albums"] += 1
    counts["world_images"] = 0
    for r in tables.get("world_images") or []:
        wid = world_map.get(r.get("world_id"))
        aid = walb_map.get(r.get("album_id")) if r.get("album_id") is not None else None
        if not wid:
            _skip("世界观图片：所属资料缺失")   # P2-B1
            continue
        db.execute(
            "INSERT INTO world_images(world_id, album_id, path, caption, sort_order, deleted, deleted_at) "
            "VALUES(?,?,?,?,?,?,?)",
            (wid, aid, mp(r.get("path")), r.get("caption"), r.get("sort_order") or 0,
             1 if r.get("deleted") else 0, r.get("deleted_at")))
        counts["world_images"] += 1
    # ---- 故事合集 / 章节 / 绑定（追加导入：重映射合集与角色/世界观 ID）----
    counts["collections"] = 0
    col_map = {}
    for r in tables.get("collections") or []:
        cur = db.execute(
            "INSERT INTO collections(name, intro, cover, sort_order, created_at, updated_at, "
            "deleted, deleted_at) VALUES(?,?,?,?,?,?,?,?)",
            (r.get("name") or "未命名合集", r.get("intro"), mp(r.get("cover")),
             r.get("sort_order") or 0,
             r.get("created_at") or now_str(), r.get("updated_at") or now_str(),
             1 if r.get("deleted") else 0, r.get("deleted_at")))
        col_map[r.get("id")] = cur.lastrowid
        counts["collections"] += 1
    counts["chapters"] = 0
    chapter_map = {}
    for r in tables.get("chapters") or []:
        col = col_map.get(r.get("collection_id"))
        if not col:
            _skip("章节：所属合集缺失")   # P2-B1
            continue
        cur = db.execute(
            "INSERT INTO chapters(collection_id, title, content, sort_order, "
            "created_at, updated_at, deleted, deleted_at) VALUES(?,?,?,?,?,?,?,?)",
            (col, r.get("title"), r.get("content"), r.get("sort_order") or 0,
             r.get("created_at") or now_str(), r.get("updated_at") or now_str(),
             1 if r.get("deleted") else 0, r.get("deleted_at")))
        chapter_map[r.get("id")] = cur.lastrowid
        counts["chapters"] += 1
    for r in tables.get("collection_characters") or []:
        col, ch = col_map.get(r.get("collection_id")), char_map.get(r.get("character_id"))
        if col and ch:
            db.execute(
                "INSERT OR IGNORE INTO collection_characters(collection_id, character_id, state_id, role_tag) "
                "VALUES(?,?,?,?)",
                (col, ch, _sid_of(ch, r.get("state_id")), _valid_role_tag(r.get("role_tag"))))
        else:
            _skip("合集出场身份：合集或角色缺失")   # P2-B1
    for r in tables.get("collection_worlds") or []:
        col, w = col_map.get(r.get("collection_id")), world_map.get(r.get("world_id"))
        if col and w:
            db.execute("INSERT OR IGNORE INTO collection_worlds(collection_id, world_id) VALUES(?,?)",
                       (col, w))
        else:
            _skip("合集世界观绑定：合集或资料缺失")   # P2-B1
    # ---- 全量数据补充（追加导入）：世界观关联角色 / 阅读日志 / 出场登记 / 自定义连线 / 浏览记录
    #      （drafts 草稿与 settings 系统设置不参与追加导入：草稿含未映射的编辑上下文，设置不属于创作数据）
    counts["world_chars"] = 0
    for r in tables.get("world_chars") or []:
        w, c = world_map.get(r.get("world_id")), char_map.get(r.get("character_id"))
        if w and c:
            db.execute("INSERT OR IGNORE INTO world_chars(world_id, character_id) VALUES(?,?)", (w, c))
            counts["world_chars"] += 1
        else:
            _skip("世界观关联角色：资料或角色缺失")   # P2-B1
    counts["collection_read_logs"] = 0
    for r in tables.get("collection_read_logs") or []:
        col, ch = col_map.get(r.get("collection_id")), chapter_map.get(r.get("chapter_id"))
        if col and ch:
            db.execute("INSERT INTO collection_read_logs(collection_id, chapter_id, read_at) VALUES(?,?,?)",
                       (col, ch, r.get("read_at") or now_str()))
            counts["collection_read_logs"] += 1
        else:
            _skip("阅读日志：合集或章节缺失")   # P2-B1
    counts["collection_char_appearances"] = 0
    for r in tables.get("collection_char_appearances") or []:
        col, ch = col_map.get(r.get("collection_id")), chapter_map.get(r.get("chapter_id"))
        cid = char_map.get(r.get("character_id"))
        if col and ch and cid:
            db.execute(
                "INSERT OR IGNORE INTO collection_char_appearances"
                "(collection_id, chapter_id, character_id, state_id, created_at) VALUES(?,?,?,?,?)",
                (col, ch, cid, state_map.get(r.get("state_id")) or 0, r.get("created_at") or now_str()))
            counts["collection_char_appearances"] += 1
        else:
            _skip("出场登记：合集/章节/角色缺失")   # P2-B1
    counts["collection_graph_edges"] = 0
    for r in tables.get("collection_graph_edges") or []:
        col = col_map.get(r.get("collection_id"))
        f, t2 = char_map.get(r.get("from_char")), char_map.get(r.get("to_char"))
        if col and f and t2:
            db.execute(
                "INSERT OR IGNORE INTO collection_graph_edges"
                "(collection_id, from_char, to_char, note, created_at) VALUES(?,?,?,?,?)",
                (col, f, t2, r.get("note") or "", r.get("created_at") or now_str()))
            counts["collection_graph_edges"] += 1
        else:
            _skip("自定义连线：合集或角色缺失")   # P2-B1
    counts["visit_logs"] = 0
    for r in tables.get("visit_logs") or []:
        cid = char_map.get(r.get("character_id"))
        if cid:
            db.execute("INSERT INTO visit_logs(character_id, visited_at) VALUES(?,?)",
                       (cid, r.get("visited_at") or now_str()))
            counts["visit_logs"] += 1
        else:
            _skip("浏览记录：角色缺失")   # P2-B1
    # 书房便签 / 日历备注：无跨表引用，直接原样追加
    for t, cols in (("study_notes", ["content", "color", "created_at", "updated_at"]),
                    ("calendar_notes", ["note_date", "content", "updated_at"])):
        counts[t] = 0
        for r in tables.get(t) or []:
            vals = [r.get(c) for c in cols]
            if not vals[0]:
                continue   # content 为空跳过
            db.execute(
                f"INSERT OR IGNORE INTO {t}({','.join(cols)}) "
                f"VALUES({','.join('?' * len(cols))})", vals)
            counts[t] += 1
    # 老版本备份（无子图集表 / 无 album_id 列）导入后：为未归属图片补建「默认图集」
    _backfill_default_albums(db)
    # 老版本备份（无 world_albums 表）导入后：为世界观旧平铺配图补建「默认图集」
    _backfill_world_albums(db)
    return counts, warn






# ---------------------------------------------------------------------------
# 清空数据重新开始：删除全部用户创作内容（保留系统设置）
# ---------------------------------------------------------------------------
# 全部业务数据表（settings 系统设置表保留）。与备份「覆盖导入」的清空清单一致，
# 并额外包含 visit_logs 浏览记录、drafts 草稿（覆盖导入也单独清空这两个表）。
# world_albums / world_images 为世界观图集体系表；world_chars / collection_read_logs /
# collection_char_appearances / collection_graph_edges 为关联与日志表，
# 清空后不得残留指向已删角色/合集/章节/条目的孤儿行。
_CLEAR_TABLES = [
    "version_snapshots", "op_logs", "world_entries", "relations", "affections",
    "world_albums", "world_images", "world_chars",
    "character_tags", "character_groups", "character_attrs",
    "character_images", "character_albums", "story_branches", "character_states",
    "characters", "story_groups", "tags",
    "collections", "chapters", "collection_characters", "collection_worlds",
    "collection_read_logs", "collection_char_appearances",
    "collection_graph_edges",
    "visit_logs", "drafts", "study_notes", "calendar_notes",
]


def _collect_all_image_paths(db):
    """删除前收集全部图片引用路径（角色封面 / 状态封面 / 图集图 / 世界观配图（含图集图片）/ 分组自定义封面 / 合集封面）"""
    paths = []
    for row in db.execute("SELECT cover FROM characters WHERE cover IS NOT NULL AND cover != ''"):
        paths.append(row["cover"])
    for row in db.execute("SELECT cover FROM character_states WHERE cover IS NOT NULL AND cover != ''"):
        paths.append(row["cover"])
    for row in db.execute("SELECT path FROM character_images WHERE path IS NOT NULL AND path != ''"):
        paths.append(row["path"])
    for row in db.execute("SELECT images FROM world_entries WHERE images IS NOT NULL AND images != ''"):
        try:
            paths.extend(json.loads(row["images"] or "[]"))
        except (ValueError, TypeError):
            pass
    # 世界观图集：图片文件与显式设置的图集封面（与 _purge_world 收集口径一致）
    for row in db.execute("SELECT path FROM world_images WHERE path IS NOT NULL AND path != ''"):
        paths.append(row["path"])
    for row in db.execute("SELECT cover FROM world_albums WHERE cover IS NOT NULL AND cover != ''"):
        paths.append(row["cover"])
    for row in db.execute(
            "SELECT custom_cover FROM story_groups WHERE custom_cover IS NOT NULL AND custom_cover != ''"):
        paths.append(row["custom_cover"])
    for row in db.execute("SELECT cover FROM collections WHERE cover IS NOT NULL AND cover != ''"):
        paths.append(row["cover"])
    return [p for p in paths if isinstance(p, str)]




# ---------------------------------------------------------------------------
# 回收站 API：列表 / 恢复 / 彻底删除 / 确认删除磁盘图片
# ---------------------------------------------------------------------------








# ---------------------------------------------------------------------------
# 版本历史快照 API
# ---------------------------------------------------------------------------








def _rollback_character(cid, snap, state_id=0):
    """用快照数据回滚角色指定状态的资料
    （intro/story/status/属性/标签/分组/故事分支/图集/合集出场身份；图集只增补不删除）。
    仅作用于该状态，不触碰其他状态；状态名称为状态管理字段，不回滚。"""
    d = snap   # snap 即 version_snapshots.data 解析出的角色完整负载
    db = get_db()
    if not state_id:
        state_id = _state_default_id(db, cid)

    def _do(xdb):
        # 角色主表：名称/置顶/档案编号为角色级字段（旧快照无 archive_no 时保持原值不覆盖）
        if "archive_no" in d:
            xdb.execute(
                "UPDATE characters SET name=?, pinned=?, archive_no=?, updated_at=? WHERE id=?",
                (d.get("name") or "未命名角色", 1 if d.get("pinned") else 0,
                 parse_archive_no(d.get("archive_no")), now_str(), cid))
        else:
            xdb.execute(
                "UPDATE characters SET name=?, pinned=?, updated_at=? WHERE id=?",
                (d.get("name") or "未命名角色", 1 if d.get("pinned") else 0, now_str(), cid))
        # 状态行：intro/story/status（状态名称不回滚）
        xdb.execute(
            "UPDATE character_states SET intro=?, story=?, status=?, updated_at=? "
            "WHERE id=? AND character_id=?",
            (nv(d.get("intro")), nv(d.get("story")),
             valid_status(d.get("status"), "unknown"),
             now_str(), state_id, cid))
        # 若回滚的是默认状态，同步 characters 遗留镜像列（旧代码读取兼容）
        dfl = xdb.execute(
            "SELECT is_default FROM character_states WHERE id=? AND character_id=?",
            (state_id, cid)).fetchone()
        if dfl and dfl["is_default"]:
            xdb.execute(
                "UPDATE characters SET intro=?, story=?, status=? WHERE id=?",
                (nv(d.get("intro")), nv(d.get("story")),
                 valid_status(d.get("status"), "unknown"), cid))
        # 快照属性以 attr_key/attr_value 存储，统一转为 replace_links 需要的 key/value
        attrs = [{"key": a.get("attr_key") if a.get("attr_key") is not None else a.get("key"),
                  "value": a.get("attr_value") if a.get("attr_value") is not None else a.get("value")}
                 for a in (d.get("attrs") or [])]
        replace_links(cid, [t.get("id") for t in d.get("tags") or []],
                      [g.get("id") for g in d.get("groups") or []], attrs, state_id)
        # 出场身份：仅更新快照中仍存在的绑定行的身份（不新增/删除绑定，避免破坏绑定关系）
        for cb in (d.get("collections") or []):
            tag = _valid_role_tag(cb.get("role_tag"))
            xdb.execute(
                "UPDATE collection_characters SET role_tag=? "
                "WHERE collection_id=? AND character_id=? AND state_id=?",
                (tag, cb.get("collection_id"), cid, state_id))
    run_tx(_do)
    # 故事分支：按快照整体恢复该状态的分支（快照无该字段时保持现有分支不动）
    if "story_branches" in d:
        for bid in replace_branches(cid, d.get("story_branches"), state_id):
            make_snapshot("branch", bid)
    # 封面：快照封面仍存在于磁盘则回滚，否则保持当前封面
    cover = d.get("cover")
    if cover and not _disk_missing(cover):
        db.execute("UPDATE character_states SET cover=? WHERE id=? AND character_id=?",
                   (cover, state_id, cid))
        db.commit()
    # 图集：新快照含 albums → 整体恢复该状态图集（未出现的条目软删入图集回收站，可恢复）；
    # 仅扁平 images 的旧快照 → 只增补，归入该状态「默认图集」（不删除现有图片）
    if isinstance(d.get("albums"), list):
        try:
            replace_albums(cid, d.get("albums"), state_id)
        except ValueError:
            pass    # 快照数据异常不阻断回滚（其余字段已恢复）
    else:
        # 旧扁平快照兼容：确保该状态存在默认图集后增补
        al = db.execute(
            "SELECT id FROM character_albums WHERE character_id=? AND state_id=? AND deleted=0 "
            "ORDER BY sort_order, id LIMIT 1", (cid, state_id)).fetchone()
        if not al:
            ts = now_str()
            cur = db.execute(
                "INSERT INTO character_albums(character_id, state_id, name, note, sort_order, created_at, updated_at) "
                "VALUES(?,?,?,NULL,0,?,?)", (cid, state_id, "默认图集", ts, ts))
            aid = cur.lastrowid
        else:
            aid = al["id"]
        existing = {r["path"] for r in db.execute(
            "SELECT path FROM character_images WHERE character_id=? AND state_id=?",
            (cid, state_id)).fetchall()}
        for i, im in enumerate(d.get("images") or []):
            p = im.get("path")
            if p and p not in existing and not _disk_missing(p):
                db.execute(
                    "INSERT INTO character_images(character_id, state_id, album_id, path, caption, sort_order) "
                    "VALUES(?,?,?,?,?,?)",
                    (cid, state_id, aid, p, nv(im.get("caption")),
                     im.get("sort_order") if im.get("sort_order") is not None else i))
    db.commit()


def _rollback_world(wid, snap):
    """用快照数据回滚资料条目（配图同样只增补不删除）"""
    d = snap   # snap 即 version_snapshots.data 解析出的资料完整负载
    db = get_db()
    imgs = [p for p in (d.get("images") or []) if not _disk_missing(p)]
    cur = db.execute("SELECT images FROM world_entries WHERE id=?", (wid,)).fetchone()
    try:
        cur_imgs = json.loads(cur["images"] or "[]") if cur else []
    except (ValueError, TypeError):
        cur_imgs = []
    merged = imgs + [p for p in cur_imgs if p not in imgs]
    db.execute(
        "UPDATE world_entries SET title=?, content=?, images=?, pinned=?, updated_at=? WHERE id=?",
        (d.get("title") or "未命名资料", nv(d.get("content")),
         json.dumps(merged, ensure_ascii=False), 1 if d.get("pinned") else 0, now_str(), wid))
    db.commit()








# ---------------------------------------------------------------------------
# 数据完整性校验 / 一键修复
# ---------------------------------------------------------------------------








# ---------------------------------------------------------------------------
# 系统操作日志 API
# ---------------------------------------------------------------------------




# ---------------------------------------------------------------------------
# 单角色数据包：导出 / 导入（OC 分享、跨实例迁移）
# ---------------------------------------------------------------------------


def _find_or_create_tag(db, name, color):
    row = db.execute("SELECT id FROM tags WHERE name=?", (name,)).fetchone()
    if row:
        return row["id"]
    cur = db.execute("INSERT INTO tags(name, color) VALUES(?,?)",
                     (name, color or FALLBACK_COLOR))
    return cur.lastrowid


def _find_or_create_group(db, name, desc):
    row = db.execute("SELECT id FROM story_groups WHERE name=? AND deleted=0", (name,)).fetchone()
    if row:
        return row["id"]
    cur = db.execute(
        "INSERT INTO story_groups(name, description, deleted) VALUES(?,?,0)", (name, desc))
    return cur.lastrowid


def _unique_char_name(db, name):
    """重命名冲突处理：追加（导入2）（导入3）…直到不重名（仅未删除角色参与判定）"""
    base, i, cand = name, 1, name
    while db.execute("SELECT 1 FROM characters WHERE name=? AND deleted=0", (cand,)).fetchone():
        i += 1
        cand = "%s（导入%d）" % (base, i)
    return cand


def _unique_group_name(db, name):
    """重命名冲突处理（追加导入）：同 _unique_char_name 惯例。
    story_groups.name 为表级唯一索引（覆盖回收站行，与 characters 的部分唯一索引不同），
    任意同名（含软删）都需改名后落库"""
    base, i, cand = name, 1, name
    while db.execute("SELECT 1 FROM story_groups WHERE name=?", (cand,)).fetchone():
        i += 1
        cand = "%s（导入%d）" % (base, i)
    return cand




# ---------------------------------------------------------------------------
# 错误处理（统一 JSON，避免前端白屏）
# ---------------------------------------------------------------------------
@app.errorhandler(413)
def err_too_large(e):
    return fail("上传内容过大（限制 512MB），请压缩后再试", 413)


@app.errorhandler(404)
def err_404(e):
    if request.path.startswith("/api/"):
        return fail("接口不存在", 404)
    return render_template("base.html", body="<div class='empty-tip'>页面不存在</div>"), 404


# ---------------------------------------------------------------------------
# 五模块体验升级 API · P0 地基（全局搜索 / 档案完成度）
# ---------------------------------------------------------------------------

# 档案完成度七维口径（全项目唯一标准：A-N2 前端雷达 / C-N2 仪表盘 / X-1 书房 复用）。
# 封面维度已移除：展示层封面存在兜底链（显式封面 → 首图集首图），与图集维度冗余
COMPLETENESS_DIMS = [
    ("intro", "简介"), ("story", "故事"), ("tags", "标签"),
    ("groups", "故事分组"), ("relations", "人际关系"), ("gallery", "图集"), ("attrs", "属性"),
]
COMPLETENESS_LABELS = dict(COMPLETENESS_DIMS)


def _profile_dims(intro_len, story_len, n_tags, n_groups, n_rel, n_imgs, n_attrs):
    """七维打分：每维 0 / 1（达标）。
    intro_len/story_len 为字符数；其余为计数。
    简介/故事：只要存在正文内容即计满分（不计长短）。"""
    return {
        "intro": 1 if intro_len > 0 else 0,
        "story": 1 if story_len > 0 else 0,
        "tags": 1 if n_tags >= 1 else 0,
        "groups": 1 if n_groups >= 1 else 0,
        "relations": 1 if n_rel >= 1 else 0,
        "gallery": 1 if n_imgs >= 1 else 0,
        "attrs": 1 if n_attrs >= 1 else 0,
    }


def _profile_score(dims):
    return round(100 * sum(dims.values()) / len(dims))


# ---------------------------------------------------------------------------
# 关系探索（书房推荐 v3.3 定稿）—— 算法核心 + 模块级 TTL 缓存
# ---------------------------------------------------------------------------

_EXPLORE_CACHE = {"ts": 0.0, "data": None}      # 模块级缓存（TTL 见 _EXPLORE_TTL）
# R6：TTL 缓存（_EXPLORE_CACHE / routes 侧 _DASH_CACHE）读改写共用锁——
# 多线程下无锁的「ts/data 双字段更新」存在交错的半更新窗口（读到新 ts 配旧 data），
# 且并发首算会重复计算。锁只包缓存判读与回写，不包计算体（允许并发重算，良性竞争）
_CACHE_LOCK = threading.Lock()


def relation_explore(db):
    """关系探索（v3.3 定稿，数值不可调）：基于关系图 / 好感图 / 故事分组 / 标签 /
    合集出场五路数据，挖掘「理论上应该有关系、但当前没有建立直接联系」的角色对。
    全程只读；7 条批量 SQL 一次取齐 + Python 内存计算（无 N+1）。

    正交性依据：d=2 ⟺ CN≥1，故 d=2 候选 HOP 恒为 1.00，不扰动 S1 排序；
    d≥3 时 CN=0，HOP 是唯一距离信号。"""
    # ---- 5.2 数据获取：7 条批量 SQL 一次取齐（全部只读 SELECT） ----
    edges = db.execute(
        "SELECT from_id f, to_id t FROM relations WHERE deleted=0 AND from_id != to_id").fetchall()
    affs = db.execute("SELECT from_id f, to_id t FROM affections").fetchall()
    tags = db.execute("SELECT DISTINCT character_id cid, tag_id g FROM character_tags").fetchall()
    grps = db.execute(
        "SELECT DISTINCT g.character_id cid, g.group_id gid FROM character_groups g "
        "JOIN story_groups s ON s.id=g.group_id AND s.deleted=0").fetchall()   # 过滤软删分组
    coapps = db.execute(
        "SELECT character_id cid, collection_id col, role_tag FROM collection_characters").fetchall()
    frames = db.execute(
        "SELECT character_id cid, chapter_id ch FROM collection_char_appearances").fetchall()
    briefs = db.execute(
        "SELECT c.id, c.name, COALESCE(NULLIF(c.cover,''),"
        " (SELECT s.cover FROM character_states s WHERE s.character_id=c.id"
        "  AND s.is_default=1 AND s.cover IS NOT NULL AND s.cover!='' LIMIT 1),"
        " (SELECT ci.path FROM character_images ci JOIN character_albums al ON al.id=ci.album_id"
        "  WHERE ci.character_id=c.id AND ci.deleted=0 AND al.deleted=0 AND ci.path IS NOT NULL"
        "  ORDER BY al.sort_order, al.id, ci.sort_order, ci.id LIMIT 1)) cover"
        " FROM characters c WHERE c.deleted=0").fetchall()

    alive = {r["id"] for r in briefs}               # 软删角色内存二次校验（双保险）
    name_of = {r["id"]: (r["name"] or "未命名角色") for r in briefs}
    cover_of = {r["id"]: (r["cover"] or "") for r in briefs}

    # ---- 内存结构（5.2）：adj 无向邻接（relations 与 affections 均视为边）/ 好感只存出边 ----
    adj, aff_out = defaultdict(set), defaultdict(set)
    deg = Counter()
    for r in edges:
        f, t = r["f"], r["t"]
        if f != t and f in alive and t in alive:    # 脏行（from==to）不计度（T6）
            adj[f].add(t); adj[t].add(f); deg[f] += 1; deg[t] += 1
    for r in affs:
        f, t = r["f"], r["t"]
        if f != t and f in alive and t in alive:
            aff_out[f].add(t)
            adj[f].add(t); adj[t].add(f); deg[f] += 1; deg[t] += 1

    # 冷启动（5.6-1）：按真正参与建图的无向边总量判定（关系+好感去重后），
    # 与 adj 口径一致——只用过好感、未建显式关系的库不再被误判
    if sum(len(s) for s in adj.values()) // 2 < _EXPLORE_MIN_EDGES:
        return {"pairs": [], "pool": 0, "cold_start": True}

    tags_of, grps_of = defaultdict(set), defaultdict(set)
    for r in tags:
        if r["cid"] in alive:
            tags_of[r["cid"]].add(r["g"])
    for r in grps:
        if r["cid"] in alive:
            grps_of[r["cid"]].add(r["gid"])
    cols_of = defaultdict(dict)                     # cid -> {collection_id: imp}
    for r in coapps:
        cid = r["cid"]
        if cid in alive:
            imp = ROLE_IMP.get(r["role_tag"] or "", ROLE_IMP[""])
            cols_of[cid][r["col"]] = max(cols_of[cid].get(r["col"], 0.0), imp)
    chap_of = defaultdict(set)                      # cid -> 章节集合（同章同框判定）
    for r in frames:
        if r["cid"] in alive:
            chap_of[r["cid"]].add(r["ch"])

    def _pk(a, b):
        return (a, b) if a < b else (b, a)

    direct = {_pk(r["f"], r["t"]) for r in edges}   # 已直连关系（任一方向，键升序）

    # ---- 5.6-2 四源候选（信号驱动，禁止全对枚举） ----
    cand = set()
    # a) 邻居的邻居（排除自身与已邻接）；生成阶段硬上限护栏（O6：仅未来超大规模库可能触发，
    #    现有路径行为不变；下游仍有 _EXPLORE_POOL_CAP 精确截断）
    for x in adj:
        for y in adj[x]:
            for z in adj[y]:
                if z != x and z not in adj[x]:
                    cand.add(_pk(x, z))
        if len(cand) >= _EXPLORE_CAND_GEN_CAP:
            break
    # b) 同故事分组对两两配对
    g_members = defaultdict(list)
    for cid, gs in grps_of.items():
        for g in gs:
            g_members[g].append(cid)
    for members in g_members.values():
        for i in range(len(members)):
            for j in range(i + 1, len(members)):
                cand.add(_pk(members[i], members[j]))
    # c) 同合集出场对
    c_members = defaultdict(list)
    for cid, cols in cols_of.items():
        for col in cols:
            c_members[col].append(cid)
    for members in c_members.values():
        for i in range(len(members)):
            for j in range(i + 1, len(members)):
                cand.add(_pk(members[i], members[j]))
    # d) 好感缺口对：aff_out(a) 中 x∉N(a) 与 a 配对
    for a, xs in aff_out.items():
        for x in xs:
            if x not in adj[a]:
                cand.add(_pk(a, x))

    # 过滤：双方 alive 兜底校验 + 无任一方向直连关系
    cand = {p for p in cand if p[0] in alive and p[1] in alive and p not in direct}

    # ---- 5.6-3 池控：超上限按 (CN desc, (a_id,b_id) asc) 确定性截断 ----
    if len(cand) > _EXPLORE_POOL_CAP:
        cn_of = {p: len(adj[p[0]] & adj[p[1]]) for p in cand}
        cand = set(sorted(cand, key=lambda p: (-cn_of[p], p[0], p[1]))[:_EXPLORE_POOL_CAP])
    pool_pairs = sorted(cand)

    # ---- 社交距离 d（5.3）：渐进加深 BFS——先深限 3 批量判定，未命中二轮深限 5，仍未命中按 6 ----
    partners = defaultdict(set)
    for (a, b) in pool_pairs:
        partners[a].add(b); partners[b].add(a)

    def _bfs(src, limit):
        dist = {src: 0}
        frontier = [src]
        for depth in range(1, limit + 1):
            nxt = []
            for u in frontier:
                for v in adj[u]:
                    if v not in dist:
                        dist[v] = depth
                        nxt.append(v)
            if not nxt:
                break
            frontier = nxt
        return dist

    pair_d = {}
    for u in list(partners):                        # 一轮：深限 3
        du = _bfs(u, 3)
        for v in partners[u]:
            if v in du:
                pair_d[_pk(u, v)] = du[v]
    seen5 = {}                                      # 二轮：仅未命中者，深限 5
    for (a, b) in pool_pairs:
        k = _pk(a, b)
        if k not in pair_d:
            if a not in seen5:
                seen5[a] = _bfs(a, 5)
            pair_d[k] = seen5[a].get(b, 6)          # 仍未命中按 d=6 处理

    # ---- 指标计算（5.3）：逐候选对内存打分 ----
    raw = []
    aa_max = cs_max = co_max = 0
    for (a, b) in pool_pairs:
        common = adj[a] & adj[b]
        cn = len(common)
        aa = sum(1.0 / math.log2(deg[z] + 2) for z in common)      # Adamic-Adar
        union_ab = adj[a] | adj[b]
        cnjac = (cn / len(union_ab)) if union_ab else 0.0
        coaff = len(aff_out[a] & aff_out[b])
        ga, gb = grps_of[a], grps_of[b]
        cs = len(ga & gb)
        gu = ga | gb
        gjac = (cs / len(gu)) if gu else 0.0
        gmin = min(len(ga), len(gb))
        grp = (cs / gmin) if gmin else 0.0
        ca, cb = cols_of[a], cols_of[b]
        coapp = sum(min(imp, cb[col]) for col, imp in ca.items() if col in cb)
        denom = max(1.0, min(sum(ca.values()), sum(cb.values())))
        coapp = coapp / denom
        fr = len(chap_of[a] & chap_of[b])
        nframe = 0.6 * coapp + 0.4 * min(1.0, fr / FRAME_SAT)
        gap_a = bool(aff_out[a] & adj[b])           # 缺口见证人允许不同
        gap_b = bool(aff_out[b] & adj[a])
        raw.append({"a": a, "b": b, "cn": cn, "aa": aa, "cnjac": cnjac, "coaff": coaff,
                    "cs": cs, "gjac": gjac, "grp": grp, "coapp": coapp, "fr": fr,
                    "nframe": nframe, "gap_a": gap_a, "gap_b": gap_b, "d": pair_d[_pk(a, b)]})
        aa_max = max(aa_max, aa); cs_max = max(cs_max, cs); co_max = max(co_max, coaff)

    # ---- 归一化（5.4）：池内 log1p 压缩，X_max=0 → 0 ----
    def _norm(x, mx):
        return (math.log1p(x) / math.log1p(mx)) if mx > 0 else 0.0

    # ---- 评分（5.5） ----
    out = []
    for r in raw:
        s1 = W_AA * _norm(r["aa"], aa_max) + W_CNJAC * r["cnjac"] + W_COAFF * _norm(r["coaff"], co_max)
        s2 = W_CS * _norm(r["cs"], cs_max) + W_GJAC * r["gjac"] + W_GRP * r["grp"] + W_FRAME * r["nframe"]
        base = W_S1 * s1 + W_S2 * s2
        both = r["gap_a"] and r["gap_b"]
        tri = W_TRI_BOTH if both else (W_TRI_ONE if (r["gap_a"] or r["gap_b"]) else 0.0)
        d = r["d"]
        # HOP(d) 定稿表：2→1.00 / 3→0.85 / 4→0.72 / 5→0.61 / ≥6→0.40（d=6 触底 HOP_FLOOR）
        hop = HOP_FLOOR if d >= 6 else HOP_FACTOR ** (d - 2)
        final = min(1.0, base + tri) * hop
        # ---- 理由 reasons（5.6-5）：每非零分量一条 ----
        reasons = []
        if r["cn"]:
            reasons.append("共同好友 %d 名（重合度 %d%%）" % (r["cn"], round(r["cnjac"] * 100)))
        if r["cs"]:
            reasons.append("同属 %d 个故事分组（%s重合）" % (r["cs"], "完全" if r["grp"] >= 1 else "部分"))
        if r["coapp"] > 0 or r["fr"]:
            reasons.append("同合集出场 · 同章同框 %d 次" % r["fr"])
        if tri:
            reasons.append("与 TA 互有好感的人也认识对方（%s）" % ("双向" if both else "单向"))
        if d >= 3:
            reasons.append("社交链路相隔 %d 层（已降权 %d%%）" % (d, round((1 - hop) * 100)))
        out.append({"a": r["a"], "b": r["b"], "score": final, "reasons": reasons})

    # ---- 5.6-4 排序（final desc, a_id asc, b_id asc）稳定排序 → Top 12 ----
    out.sort(key=lambda x: (-x["score"], x["a"], x["b"]))
    return {
        "pairs": [{"a": {"id": p["a"], "name": name_of[p["a"]], "cover": cover_of[p["a"]]},
                   "b": {"id": p["b"], "name": name_of[p["b"]], "cover": cover_of[p["b"]]},
                   "score": round(p["score"], 4), "reasons": p["reasons"]}
                  for p in out[:_EXPLORE_TOP]],
        "pool": len(pool_pairs),
        "cold_start": False,
    }




def _like_escape(q):
    return q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")




# ---------------------------------------------------------------------------
# 五模块体验升级 API · P1（好感分组聚合 / 单恋错付素材 / 共同出场频次）
# ---------------------------------------------------------------------------


def _pair_key(a, b):
    return (min(a, b), max(a, b))






# ---------------------------------------------------------------------------
# 五模块体验升级 API · P2 世界观（引用总览 / 一致性检查 / 合集术语表）
# ---------------------------------------------------------------------------

_AT_NAME_RE = re.compile(r"@([^\s@\[\]<>,，。；;！!？?、\n]+)")
_IMG_PATH_RE = re.compile(r"\[img\](uploads/[^\[\]\n]+?)\[\/img\]")


def _parse_entry_refs(content):
    """解析条目正文的 [[条目标题]] 与 @角色名（与编辑器同一套正则口径）"""
    titles = [t.strip() for t in re.findall(r"\[\[([^\[\]]+)\]\]", content or "") if t.strip()]
    ats = []
    for a in _AT_NAME_RE.findall(content or ""):
        a = a.strip()
        if a and a not in ats:
            ats.append(a)
    return titles, ats








# ---------------------------------------------------------------------------
# 五模块体验升级 API · P3 收束（登场章节 / 书房 Dashboard）
# ---------------------------------------------------------------------------






# ---------------------------------------------------------------------------
# 书房备忘便签 / 日历备注（浏览与编辑模式均可用，随备份持久化）
# ---------------------------------------------------------------------------
NOTE_MAX = 500

_STUDY_NOTE_COLORS = ("yellow", "pink", "blue", "green")


def _valid_note_date(s):
    """校验真实存在的 YYYY-MM-DD 日期串（含闰年与每月天数）；保留零填充严格格式，拒绝 2026-2-3"""
    s = str(s or "").strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        return None
    y, m, d = (int(x) for x in s.split("-"))
    if not (1 <= m <= 12 and 1 <= d <= 31):
        return None
    try:
        datetime.strptime(s, "%Y-%m-%d")
    except ValueError:
        return None
    return s










def names_of(db):
    return {r["id"]: r["name"] for r in db.execute("SELECT id, name FROM characters").fetchall()}




@app.errorhandler(500)
def err_500(e):
    if request.path.startswith("/api/"):
        # O6：把真实异常写入操作日志页（本地单机用户可自查），文案给出可操作指引
        try:
            add_log("error", "system", None,
                    "服务器内部错误 @ %s：%s" % (request.path, str(e)[:200]))
        except Exception:
            pass   # 日志写入失败不掩盖原响应
        return fail("操作失败，请重试；若反复出现，请到【帮助 → 常见问题】查看或反馈", 500)
    return "服务器内部错误", 500


# ---------------------------------------------------------------------------
# 启动入口：本地单机运行
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# 路由层注册：按功能域拆分的 Blueprint（见 routes/ 包）。
# 本模块只保留基础设施（常量 / 配置 / 鉴权装饰器）与业务服务层函数；
# 必须在全部设施定义完成后再加载路由包，routes 侧按原名引用本模块设施。
# ---------------------------------------------------------------------------
from routes import register_routes  # noqa: E402
register_routes(app)
