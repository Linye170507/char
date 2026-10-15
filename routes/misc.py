# -*- coding: utf-8 -*-
"""
routes/misc.py —— 通用能力（今日角色 / 编辑器草稿 / 版本快照详情）路由层（Blueprint）。
由重构脚本自 app.py 按域机械迁出：函数体与原实现完全一致，仅装饰器由
@app.route(...) 改为 @bp.route(...)。共享设施（get_db / _resolve_state_id /
char_full / replace_albums 等）经下方「命名空间引导」自 core 按原名引用。
"""
from flask import Blueprint, Response, abort, jsonify, make_response, \
    redirect, render_template, request, send_file, session, url_for

import core as _core

# —— 命名空间引导：把 core 的全部公共与私有设施注入本模块命名空间，
#    迁入的函数体无需任何改动即可按原名调用。core 在自身导入尾部才加载
#    本包，此处拿到的是已完成初始化的 core 模块（无循环导入问题）。
for _n in dir(_core):
    if not _n.startswith("__"):
        globals().setdefault(_n, getattr(_core, _n))

bp = Blueprint("misc", __name__)

@bp.route("/api/today")
def api_today():
    """【今日角色】随机抽取一名角色（回收站中的不参与）"""
    row = get_db().execute(
        "SELECT * FROM characters WHERE deleted=0 ORDER BY RANDOM() LIMIT 1").fetchone()
    return ok(char_full(row) if row else None)


@bp.route("/api/today/deck")
def api_today_deck():
    """【今日角色】抽取卡组：全部有效角色按随机顺序返回（回收站中的不参与）。

    前端据此生成等量「问号背面」卡片逐张翻开，抽取结果天然不重复；
    重新抽取 = 重新请求本接口获取新的随机序列。
    """
    rows = get_db().execute(
        "SELECT * FROM characters WHERE deleted=0 ORDER BY RANDOM()").fetchall()
    return ok([char_full(r) for r in rows])


@bp.route("/api/drafts/<key>", methods=["GET", "POST", "DELETE"])
@require_edit
def api_draft(key):
    """编辑器草稿（自动保存/恢复）：key 形如 char_<ID> 或 new
    （require_edit 仅拦截 POST/DELETE 写方法；GET 读取在浏览模式仍然开放）"""
    if not re.fullmatch(r"[A-Za-z0-9_\-]+", key):
        return fail("非法草稿键")
    db = get_db()
    if request.method == "GET":
        row = db.execute("SELECT payload FROM drafts WHERE draft_key = ?", (key,)).fetchone()
        try:
            return ok(json.loads(row["payload"]) if row and row["payload"] else None)
        except (ValueError, TypeError):
            return ok(None)
    if request.method == "DELETE":
        db.execute("DELETE FROM drafts WHERE draft_key = ?", (key,))
        db.commit()
        return ok(msg="草稿已清除")
    b = load_json()
    db.execute(
        "INSERT INTO drafts(draft_key, payload, updated_at) VALUES(?,?,?) "
        "ON CONFLICT(draft_key) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at",
        (key, json.dumps(b, ensure_ascii=False), now_str()))
    db.commit()
    return ok(msg="草稿已保存")


@bp.route("/api/versions/<int:vid>")
def api_version_detail(vid):
    row = get_snapshot(vid)
    if not row:
        return fail("快照不存在", 404)
    try:
        return ok({"id": row["id"], "target_type": row["target_type"],
                   "target_id": row["target_id"], "version_no": row["version_no"],
                   "created_at": row["created_at"], "data": json.loads(row["data"])})
    except (ValueError, TypeError):
        return fail("快照数据损坏")


@bp.route("/api/versions/<int:vid>/rollback", methods=["POST"])
@require_edit
def api_version_rollback(vid):
    """一键回滚到指定历史版本（回滚前自动再存一份当前状态快照，可反悔）"""
    row = get_snapshot(vid)
    if not row:
        return fail("快照不存在", 404)
    try:
        snap = json.loads(row["data"])
    except (ValueError, TypeError):
        return fail("快照数据损坏")
    tt, tid = row["target_type"], row["target_id"]
    if tt == "character":
        if not get_db().execute(
                "SELECT name FROM characters WHERE id=? AND deleted=0", (tid,)).fetchone():
            return fail("角色不存在", 404)
        # 快照已按「角色-状态」颗粒度存储：仅回滚该快照对应的状态
        sid = row["state_id"] if row["state_id"] else _state_default_id(get_db(), tid)
        make_snapshot("character", tid, state_id=sid)     # 回滚前留存当前状态
        _rollback_character(tid, snap, sid)
        nm = get_db().execute("SELECT name FROM characters WHERE id=?", (tid,)).fetchone()["name"]
        st = get_db().execute(
            "SELECT name FROM character_states WHERE id=?", (sid,)).fetchone()
        add_log("rollback", "character", tid,
                "角色「%s」状态「%s」回滚到 v%d" % (nm, st["name"] if st else "?", row["version_no"]))
        return ok({"id": tid, "state_id": sid},
                  msg="已回滚到 v%d（回滚前的状态已自动存为新版本）" % row["version_no"])
    if tt == "branch":
        brow = get_db().execute(
            "SELECT b.id, c.name AS cname FROM story_branches b "
            "LEFT JOIN characters c ON c.id=b.character_id WHERE b.id=?", (tid,)).fetchone()
        if not brow:
            return fail("故事分支不存在", 404)
        make_snapshot("branch", tid)        # 回滚前留存当前状态
        get_db().execute(
            "UPDATE story_branches SET title=?, content=?, updated_at=? WHERE id=?",
            (nv(snap.get("title")), nv(snap.get("content")), now_str(), tid))
        get_db().commit()
        add_log("rollback", "branch", tid, "角色「%s」故事分支回滚到 v%d" % (brow["cname"], row["version_no"]))
        return ok({"id": tid}, msg="已回滚到 v%d（回滚前的状态已自动存为新版本）" % row["version_no"])
    if tt == "chapter":
        crow = get_db().execute(
            "SELECT ch.id, col.name AS colname FROM chapters ch "
            "LEFT JOIN collections col ON col.id=ch.collection_id WHERE ch.id=?", (tid,)).fetchone()
        if not crow:
            return fail("章节不存在", 404)
        make_snapshot("chapter", tid)       # 回滚前留存当前状态
        get_db().execute(
            "UPDATE chapters SET title=?, content=?, updated_at=? WHERE id=?",
            (nv(snap.get("title")), nv(snap.get("content")), now_str(), tid))
        get_db().commit()
        add_log("rollback", "chapter", tid,
                "合集「%s」章节回滚到 v%d" % (crow["colname"] or "?", row["version_no"]))
        return ok({"id": tid}, msg="已回滚到 v%d（回滚前的状态已自动存为新版本）" % row["version_no"])
    if not get_db().execute(
            "SELECT 1 FROM world_entries WHERE id=? AND deleted=0", (tid,)).fetchone():
        return fail("资料条目不存在", 404)
    make_snapshot("world", tid)
    _rollback_world(tid, snap)
    add_log("rollback", "world", tid, "资料条目 #%s 回滚到 v%d" % (tid, row["version_no"]))
    return ok({"id": tid}, msg="已回滚到 v%d（回滚前的状态已自动存为新版本）" % row["version_no"])


@bp.route("/api/versions/<int:vid>", methods=["DELETE"])
@require_edit
def api_version_delete(vid):
    """手动删除单个旧快照"""
    row = get_snapshot(vid)
    if not row:
        return fail("快照不存在", 404)
    get_db().execute("DELETE FROM version_snapshots WHERE id=?", (vid,))
    get_db().commit()
    return ok(msg="快照 v%d 已删除" % row["version_no"])


