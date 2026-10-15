# -*- coding: utf-8 -*-
"""
routes/affections.py —— 单向好感度（列表 / 就地增删改 / 批量 / 分组聚合）路由层（Blueprint）。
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

bp = Blueprint("affections", __name__)

@bp.route("/api/affections", methods=["GET"])
def api_affections():
    """全部人际关系条目（含双端角色信息，供好感统计页：排行榜 + 热力矩阵）
    端侧封面/状态按各自默认状态展示"""
    db = get_db()
    rows = db.execute(
        "SELECT a.id, a.from_id, a.to_id, a.to_state_id, a.value, a.note, a.rel_group, a.sort_order, "
        "       a.created_at, f.name AS from_name, "
        "       COALESCE(NULLIF((SELECT s.cover FROM character_states s WHERE s.character_id=f.id AND s.is_default=1 LIMIT 1), ''), "
        "                (SELECT ci.path FROM character_images ci JOIN character_albums al ON al.id=ci.album_id "
        "                 WHERE ci.character_id=f.id AND ci.deleted=0 AND al.deleted=0 AND ci.path IS NOT NULL "
        "                 ORDER BY al.sort_order, al.id, ci.sort_order, ci.id LIMIT 1)) AS from_cover, "
        "       f.deleted AS from_deleted, "
        "       t.name AS to_name, "
        "       COALESCE(NULLIF((SELECT s.cover FROM character_states s WHERE s.character_id=t.id AND s.is_default=1 LIMIT 1), ''), "
        "                (SELECT ci.path FROM character_images ci JOIN character_albums al ON al.id=ci.album_id "
        "                 WHERE ci.character_id=t.id AND ci.deleted=0 AND al.deleted=0 AND ci.path IS NOT NULL "
        "                 ORDER BY al.sort_order, al.id, ci.sort_order, ci.id LIMIT 1)) AS to_cover, "
        "       t.deleted AS to_deleted, "
        "       (SELECT CASE WHEN s2.is_default=1 THEN NULL ELSE s2.name END "
        "        FROM character_states s2 WHERE s2.id=a.to_state_id) AS to_state_name, "
        "       (SELECT CASE WHEN s4.is_default=1 THEN NULL ELSE s4.name END "
        "        FROM character_states s4 WHERE s4.id=a.state_id) AS from_state_name "
        "FROM affections a "
        "LEFT JOIN characters f ON f.id = a.from_id "
        "LEFT JOIN characters t ON t.id = a.to_id "
        "ORDER BY a.from_id, a.sort_order, a.id").fetchall()
    return ok({"items": [dict(r) for r in rows],
               "bins": affect_bins(), "groups": affect_groups()})


@bp.route("/api/affections/<int:aid>", methods=["PUT", "DELETE"])
@require_edit
def api_affection(aid):
    """修改单条人际关系（好感度/备注/分组）或删除单条"""
    db = get_db()
    row = db.execute("SELECT * FROM affections WHERE id=?", (aid,)).fetchone()
    if not row:
        return fail("人际关系条目不存在", 404)
    if request.method == "DELETE":
        run_tx(lambda d: d.execute("DELETE FROM affections WHERE id=?", (aid,)))  # R4：写走 run_tx
        add_log("update", "character", row["from_id"],
                "删除人际关系：角色 #%d 对 #%d 的好感度记录" % (row["from_id"], row["to_id"]))
        return ok(msg="人际关系条目已删除")
    b = load_json()
    v = parse_aff_value(b.get("value", row["value"]))
    if v is None:
        return fail("好感度仅允许 -100 至 100 的整数（留空默认 50）")
    grp = (b.get("rel_group") if b.get("rel_group") is not None else row["rel_group"])
    if grp is not None and not isinstance(grp, str):
        return fail("分组名参数无效")
    # 目标状态可选更新（非法/不属于目标角色时回退对方默认状态）
    to_state = _resolve_state_id(row["to_id"], b.get("to_state_id", row["to_state_id"]))
    try:
        # R4：写走 run_tx（BEGIN IMMEDIATE + 锁等待重试，异常时内部已回滚）
        def _do(d):
            d.execute("UPDATE affections SET value=?, note=?, rel_group=?, to_state_id=? WHERE id=?",
                      (v, nv(b.get("note", row["note"])), (grp or "").strip() or "其他", to_state, aid))
        run_tx(_do)
    except sqlite3.IntegrityError:
        return fail("该目标角色的同一状态已存在好感记录")
    return ok(msg="人际关系条目已更新")


@bp.route("/api/affections", methods=["POST"])
@require_edit
def api_affection_create():
    """新增单条人际关系（好感记录）：供人物关系模块「添加好感记录」入口直接建档。
    与编辑抽屉保存共用同一张 affections 表（单源，互不覆盖）"""
    b = load_json()
    from_id, to_id = b.get("from_id"), b.get("to_id")
    if not (str(from_id or "").isdigit() and str(to_id or "").isdigit()):
        return fail("请选择起始与目标角色")
    from_id, to_id = int(from_id), int(to_id)
    if from_id == to_id:
        return fail("不能对自身建立好感记录")
    db = get_db()
    f = db.execute("SELECT id, name, deleted FROM characters WHERE id=?", (from_id,)).fetchone()
    t = db.execute("SELECT id, name, deleted FROM characters WHERE id=?", (to_id,)).fetchone()
    if not f or f["deleted"]:
        return fail("起始角色不存在或已移入回收站")
    if not t or t["deleted"]:
        return fail("该角色已移入回收站")
    v = parse_aff_value(b.get("value"))
    if v is None:
        return fail("好感度仅允许 -100 至 100 的整数（留空默认 50）")
    state_id = _resolve_state_id(from_id, b.get("state_id"))
    to_state_id = _resolve_state_id(to_id, b.get("to_state_id"))
    note = nv(b.get("note"))
    group = nv(b.get("rel_group"))
    if group is not None and not isinstance(group, str):
        return fail("分组名参数无效")
    group = (group or "其他")[:30]
    try:
        # R4：写走 run_tx（BEGIN IMMEDIATE + 锁等待重试，异常时内部已回滚）
        def _ins(d):
            return d.execute(
                "INSERT INTO affections(from_id, to_id, state_id, to_state_id, value, note, rel_group) "
                "VALUES(?,?,?,?,?,?,?)", (from_id, to_id, state_id, to_state_id, v, note, group))
        cur = run_tx(_ins)
    except sqlite3.IntegrityError:
        return fail("该角色在该状态下已存在对此人的好感记录")
    add_log("create", "character", from_id,
            "新增人际关系：%s 对 %s 的好感记录（%d 分）" % (f["name"], t["name"], v))
    return ok({"id": cur.lastrowid}, msg="好感记录已创建")


@bp.route("/api/affections/reorder", methods=["POST"])
@require_edit
def api_aff_reorder():
    """拖拽排序：按前端传入的条目顺序重写 sort_order（须属于同一角色）"""
    ids = []
    for x in (load_json().get("ids") or []):
        try:
            ids.append(int(x))
        except (TypeError, ValueError):
            pass
    if len(ids) < 2:
        return fail("排序参数为空")

    def _do(d):
        row = d.execute("SELECT id, from_id FROM affections WHERE id IN (%s)"
                        % ",".join("?" * len(ids)), ids).fetchall()
        if len(row) != len(set(ids)):
            raise ValueError("部分人际关系条目不存在")
        owners = {r["from_id"] for r in row}
        if len(owners) != 1:
            raise ValueError("排序条目必须属于同一角色")
        for i, aid in enumerate(ids):
            d.execute("UPDATE affections SET sort_order=? WHERE id=?", (i, aid))

    try:
        run_tx(_do)
    except ValueError as e:
        return fail(str(e))
    return ok(msg="排序已保存")


@bp.route("/api/affections/batch", methods=["POST"])
@require_edit
def api_aff_batch():
    """
    批量操作（多选条目）：
      · add_value：统一增减好感度（delta，结果钳位 -100~100）
      · set_group：批量移入指定人际关系分组（打关系标签）
      · delete：批量删除
    """
    b = load_json()
    ids = [int(x) for x in (b.get("ids") or []) if str(x).isdigit()]
    if not ids:
        return fail("未选择人际关系条目")
    action = b.get("action")

    if action == "add_value":
        try:
            delta = int(b.get("delta") or 0)
        except (TypeError, ValueError):
            return fail("无效的增减数值")

        def _do(d):
            n = 0
            for aid in ids:
                r = d.execute("SELECT value FROM affections WHERE id=?", (aid,)).fetchone()
                if not r:
                    continue
                d.execute("UPDATE affections SET value=? WHERE id=?",
                          (max(-100, min(100, int(r["value"] or 50) + delta)), aid))
                n += 1
            return n
        try:
            n = run_tx(_do)
        except (TypeError, ValueError):
            return fail("无效的增减数值")
        add_log("batch", "character", None,
                "批量调整好感度 %s%d（%d 条）" % ("+" if delta >= 0 else "", delta, n))
        return ok({"count": n}, msg="已调整 %d 条好感度" % n)

    if action == "set_group":
        grp = (b.get("rel_group") or "").strip() or "其他"

        def _do(d):
            n = 0
            for aid in ids:
                r = d.execute("SELECT 1 FROM affections WHERE id=?", (aid,)).fetchone()
                if not r:
                    continue
                d.execute("UPDATE affections SET rel_group=? WHERE id=?", (grp, aid))
                n += 1
            return n
        n = run_tx(_do)
        add_log("batch", "character", None, "批量移入人际关系分组「%s」（%d 条）" % (grp, n))
        return ok({"count": n}, msg="已将 %d 条移入「%s」" % (n, grp))

    if action == "delete":
        def _do(d):
            n = 0
            for aid in ids:
                r = d.execute("SELECT 1 FROM affections WHERE id=?", (aid,)).fetchone()
                if not r:
                    continue
                d.execute("DELETE FROM affections WHERE id=?", (aid,))
                n += 1
            return n
        n = run_tx(_do)
        add_log("batch", "character", None, "批量删除人际关系条目（%d 条）" % n)
        return ok({"count": n}, msg="已删除 %d 条人际关系" % n)
    return fail("未知批量操作")


@bp.route("/api/affections/cleanup", methods=["POST"])
@require_edit
def api_aff_cleanup():
    """一键清理无效关联：删除所有指向已彻底删除角色的条目（回收站中的条目保留待恢复）"""
    db = get_db()
    # R4：写走 run_tx（与全项目写事务规范一致）
    cur = run_tx(lambda d: d.execute(
        "DELETE FROM affections WHERE from_id NOT IN (SELECT id FROM characters) "
        "OR to_id NOT IN (SELECT id FROM characters)"))
    n = cur.rowcount
    add_log("repair", "system", None, "清理无效人际关系关联（%d 条）" % n)
    return ok({"count": n}, msg="已清理 %d 条无效关联" % n)


@bp.route("/api/affections/group-stats")
def api_affections_group_stats():
    """分组维度好感聚合（A-O1）：按故事分组回答「哪个组内氛围最好」。
    · 成员=角色以默认状态加入该分组（与首页画廊口径一致）
    · 好感记录按记录自身 from/to 归属；组内=双端都在组内；跨组=一端在组内另一端在别组
    · 孤独值=组内零好感记录（无任何 from/to 记录）成员数
    全部指标一次返回；分组名 Python 侧排序（不依赖 SQLite 码点序）。"""
    db = get_db()
    groups = [dict(r) for r in db.execute(
        "SELECT id, name FROM story_groups WHERE deleted=0").fetchall()]
    # 成员归并：一次取全部「默认状态入组」行（与首页画廊口径一致）
    member_rows = db.execute(
        "SELECT cg.group_id, cg.character_id, c.name FROM character_groups cg "
        "JOIN characters c ON c.id=cg.character_id AND c.deleted=0 "
        "JOIN character_states s ON s.id=cg.state_id AND s.is_default=1").fetchall()
    names = {r["id"]: r["name"] for r in db.execute("SELECT id, name FROM characters").fetchall()}
    by_group = {}
    for r in member_rows:
        by_group.setdefault(r["group_id"], []).append(r["character_id"])
    char_group = {}
    for gid, mem in by_group.items():
        for m in mem:
            char_group.setdefault(m, set()).add(gid)
    # 全部有效好感记录（双端未删除）
    recs = db.execute(
        "SELECT a.from_id, a.to_id, a.value, a.note, a.rel_group, "
        "       f.name AS from_name, t.name AS to_name "
        "FROM affections a "
        "JOIN characters f ON f.id=a.from_id AND f.deleted=0 "
        "JOIN characters t ON t.id=a.to_id AND t.deleted=0").fetchall()
    out = []
    for g in sorted(groups, key=lambda x: x["name"] or ""):
        mem = sorted(set(by_group.get(g["id"], [])))
        mem_set = set(mem)
        inner, cross = [], []
        involved = set()
        for r in recs:
            a, b = r["from_id"], r["to_id"]
            if a in mem_set and b in mem_set:
                inner.append(r)
                involved.add(a); involved.add(b)
            elif a in mem_set or b in mem_set:
                cross.append(r)
                involved.add(a if a in mem_set else b)
        pairs = {}
        for r in inner:
            k = _pair_key(r["from_id"], r["to_id"])
            p = pairs.setdefault(k, {"a": k[0], "b": k[1], "sum": 0, "n": 0})
            p["sum"] += r["value"]; p["n"] += 1
        pair_list = sorted(pairs.values(), key=lambda p: -(p["sum"] / p["n"]))
        # 互好对数：双向各至少一条记录
        dir_pairs = set()
        for r in inner:
            dir_pairs.add((r["from_id"], r["to_id"]))
        mutual = sum(1 for (x, y) in set((_pair_key(a, b) for a, b in dir_pairs))
                     if (x, y) in dir_pairs and (y, x) in dir_pairs)
        top = [{"a": names.get(p["a"], "?"), "b": names.get(p["b"], "?"),
                "avg": round(p["sum"] / p["n"]), "n": p["n"]} for p in pair_list[:5]]
        lonely = [names.get(m, "?") for m in mem if m not in involved]
        out.append({
            "id": g["id"], "name": g["name"] or "未命名分组",
            "member_count": len(mem),
            "avg_inner": round(sum(r["value"] for r in inner) / len(inner)) if inner else None,
            "record_count": len(inner),
            "cross_count": len(cross),
            "mutual_pairs": mutual,
            "lonely": lonely,
            "top_pairs": top,
        })
    return ok({"groups": out,
               "cross_note": "跨组连边已按记录双端各自计入所属分组"})


