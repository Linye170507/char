# -*- coding: utf-8 -*-
"""
routes/collections.py —— 故事合集与章节（CRUD / 章节 / 插图 / 提及索引 / 关系子图）路由层（Blueprint）。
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

bp = Blueprint("collections", __name__)

@bp.route("/api/collections/<int:cid>/export")
def api_collection_export(cid):
    """合集章节导出 Word（DOCX）：?ch=<chid> 单章 / all=1 全组合并（浏览模式也可导出）"""
    col = _active_collection(cid)
    if not col:
        return fail("合集不存在", 404)
    db = get_db()
    # 登场角色清单（含状态与出场身份；按用户调整后的展示顺序而非 Unicode 码点序）
    cast = [{"name": r["name"], "state_name": r["state_name"], "role_tag": r["role_tag"] or ""}
            for r in db.execute(
        "SELECT c.name, cc.role_tag, "
        "       CASE WHEN s.is_default=1 THEN NULL ELSE s.name END AS state_name "
        "FROM characters c "
        "JOIN collection_characters cc ON cc.character_id=c.id "
        "LEFT JOIN character_states s ON s.id = cc.state_id "
        "WHERE cc.collection_id=? AND c.deleted=0 ORDER BY cc.sort_order, cc.rowid", (cid,)).fetchall()]
    ch_id = request.args.get("ch")
    if ch_id:
        ch = db.execute(
            "SELECT title, content FROM chapters WHERE id=? AND collection_id=? AND deleted=0",
            (int(ch_id) if ch_id.isdigit() else -1, cid)).fetchone()
        if not ch:
            return fail("章节不存在", 404)
        data = _build_docx(col["name"], ch["title"] or "未命名章节",
                           [{"title": "", "content": ch["content"] or ""}], cast=cast)
        fname = safe_download_name(col["name"] + "-" + (ch["title"] or "未命名章节")) + ".docx"
    else:
        rows = db.execute(
            "SELECT title, content FROM chapters WHERE collection_id=? AND deleted=0 "
            "ORDER BY sort_order, id", (cid,)).fetchall()
        if not rows:
            return fail("该合集还没有章节")
        total_words = sum(_chapter_word_count(r["content"]) for r in rows)
        subtitle = "全书约 %d 字" % total_words
        total_vols = (len(rows) + DOCX_VOL_CHAPTERS - 1) // DOCX_VOL_CHAPTERS
        if total_vols > 1:
            # 千章分卷保护：全章合并强制按卷切分（300 章/卷），文件名含卷号
            try:
                v = int(request.args.get("vol") or 0)
            except (TypeError, ValueError):
                v = 0
            if not (1 <= v <= total_vols):
                return fail("全章共 %d 章，超过单卷 %d 章上限，请分卷导出（共 %d 卷，"
                            "传 vol=1~%d）" % (len(rows), DOCX_VOL_CHAPTERS, total_vols, total_vols))
            rows = rows[(v - 1) * DOCX_VOL_CHAPTERS: v * DOCX_VOL_CHAPTERS]
            subtitle += " · 第 %d 卷 / 共 %d 卷" % (v, total_vols)
            fname = safe_download_name(col["name"]) + "_全章合辑_第%d卷.docx" % v
        else:
            fname = safe_download_name(col["name"]) + "_全章合辑.docx"
        data = _build_docx(col["name"], subtitle,
                           [{"title": r["title"] or "未命名章节", "content": r["content"] or ""}
                            for r in rows], cast=cast)
    add_log("export", "collection", cid, "导出合集 Word：%s" % fname)
    return send_file(io.BytesIO(data), as_attachment=True, download_name=fname,
                     mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document")


@bp.route("/api/collections", methods=["GET", "POST"])
@require_edit
def api_collections():
    db = get_db()
    if request.method == "GET":
        rows = db.execute(
            "SELECT * FROM collections WHERE deleted=0 ORDER BY sort_order, id").fetchall()
        return ok(_collection_cores_batch(rows))   # 3 个 GROUP BY 聚合 + dict 合并（消除 N+1）
    # 新建合集（可达上限时拒绝）。名称统一走 norm_name（P2-BUG16：去首尾空白、纯空白视为空、
    # 非字符串拒绝——与角色/标签/分组等名称入口同口径）
    b = load_json()
    name = norm_name(b.get("name"))
    if not name:
        return fail("合集名称为必填项")
    n = db.execute("SELECT COUNT(*) c FROM collections WHERE deleted=0").fetchone()["c"]
    if n >= MAX_COLLECTIONS:
        return fail("已达最大合集数量（%d 个），无法继续新建" % MAX_COLLECTIONS)
    order = db.execute(
        "SELECT COALESCE(MAX(sort_order),-1)+1 AS o FROM collections WHERE deleted=0"
    ).fetchone()["o"]
    raw_cover = b.get("cover")
    cover = None
    if raw_cover is not None:
        cover = _valid_collection_cover(raw_cover)
        if cover is None:
            return fail("无效的封面图片路径")

    def _create(d):
        ts = now_str()
        cur = d.execute(
            "INSERT INTO collections(name, intro, cover, sort_order, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?)",
            (name, nv(b.get("intro")), cover or None, order, ts, ts))
        cid = cur.lastrowid
        _set_col_chars(d, cid, b.get("bindings"), b.get("char_ids"), b.get("role_tags"))
        _set_col_worlds(d, cid, b.get("world_ids"))
        return cid

    cid = run_tx(_create)
    add_log("create", "collection", cid, "新建故事合集「%s」" % name)
    return ok({"id": cid}, msg="故事合集已创建")


@bp.route("/api/collections/<int:cid>/clone", methods=["POST"])
@require_edit
def api_collection_clone(cid):
    """克隆合集：复制名称（+「副本」）/intro/封面（共享文件引用）/角色与世界观绑定/
    全部章节（含 content，[img] 插图共享文件引用、不复制图片文件）。
    版本快照不复制（克隆章节保存时重新起 v1）；沿用 MAX_COLLECTIONS 上限校验。"""
    col = _active_collection(cid)
    if not col:
        return fail("合集不存在", 404)
    db = get_db()
    n = db.execute("SELECT COUNT(*) c FROM collections WHERE deleted=0").fetchone()["c"]
    if n >= MAX_COLLECTIONS:
        return fail("已达最大合集数量（%d 个），无法克隆" % MAX_COLLECTIONS)

    def _do(d):
        ts = now_str()
        order = d.execute(
            "SELECT COALESCE(MAX(sort_order),-1)+1 AS o FROM collections WHERE deleted=0").fetchone()["o"]
        cur = d.execute(
            "INSERT INTO collections(name, intro, cover, sort_order, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?)",
            ((col["name"] or "未命名合集") + "（副本）", col["intro"], col["cover"], order, ts, ts))
        new_id = cur.lastrowid
        d.execute(
            "INSERT INTO collection_characters(collection_id, character_id, state_id, role_tag) "
            "SELECT ?, character_id, state_id, role_tag FROM collection_characters "
            "WHERE collection_id=? ORDER BY rowid", (new_id, cid))
        d.execute(
            "INSERT INTO collection_worlds(collection_id, world_id) "
            "SELECT ?, world_id FROM collection_worlds "
            "WHERE collection_id=? ORDER BY rowid", (new_id, cid))
        d.execute(
            "INSERT INTO chapters(collection_id, title, content, sort_order, created_at, updated_at) "
            "SELECT ?, title, content, sort_order, ?, ? FROM chapters "
            "WHERE collection_id=? AND deleted=0 ORDER BY id", (new_id, ts, ts, cid))
        return new_id

    new_id = run_tx(_do)
    cnt = db.execute("SELECT COUNT(*) c FROM chapters WHERE collection_id=?", (new_id,)).fetchone()["c"]
    add_log("create", "collection", new_id,
            "克隆合集「%s」→「%s（副本）」（%d 章，插图共享文件引用）" % (col["name"], col["name"], cnt))
    return ok({"id": new_id}, msg="合集已克隆（%d 章）" % cnt)


@bp.route("/api/collections/<int:cid>/read-log", methods=["POST"])
def api_collection_read_log(cid):
    """合集阅读进度日志（章节打开时由前端去抖上报；浏览模式也上报，仅展示用）"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    chid = (load_json() or {}).get("chapter_id")
    if not isinstance(chid, int):
        return fail("无效的章节参数")
    db = get_db()
    if not db.execute("SELECT 1 FROM chapters WHERE id=? AND collection_id=? AND deleted=0",
                      (chid, cid)).fetchone():
        return fail("章节不属于该合集", 404)
    db.execute("INSERT INTO collection_read_logs(collection_id, chapter_id) VALUES(?,?)", (cid, chid))
    db.commit()
    return ok()


@bp.route("/api/collections/<int:cid>/relations-graph")
def api_collection_relgraph(cid):
    """合集关系子图（只读）：节点=该合集绑定的 (角色,状态)。
    「人际关系（角色档案）」模式的边 = 绑定角色之间的
    ① 手工 relations（互向去重）＋ ② 档案好感派生（affections，与人物关系页统一边口径），
    两者并存时合并为一条边、描述拼接，修复此前仅读 relations 表导致的好感关系缺线。"""
    col = _active_collection(cid)
    if not col:
        return fail("合集不存在", 404)
    db = get_db()
    bound = [dict(r) for r in db.execute(
        "SELECT c.id AS character_id, c.name, cc.state_id AS state_id, "
        "       CASE WHEN s.is_default=1 THEN NULL ELSE s.name END AS state_name, "
        "       COALESCE(NULLIF(s.cover,''), NULLIF(c.cover,'')) AS cover "
        "FROM collection_characters cc "
        "JOIN characters c ON c.id = cc.character_id AND c.deleted=0 "
        "LEFT JOIN character_states s ON s.id = cc.state_id "
        "WHERE cc.collection_id=? ORDER BY cc.rowid", (cid,)).fetchall()]
    char_ids = sorted({b["character_id"] for b in bound})
    if not char_ids:
        return ok({"nodes": [], "edges": []})
    ph = ",".join("?" * len(char_ids))
    # 节点键：角色×状态；(角色,状态) 未精确绑定时回退连到该角色全部绑定节点
    key_of = {}
    for b in bound:
        key_of.setdefault((b["character_id"], b["state_id"]), "c%ds%d" % (b["character_id"], b["state_id"]))
    by_char = {}
    for b in bound:
        by_char.setdefault(b["character_id"], []).append(b["state_id"])

    def node_pairs(a, a_st, bq, b_st):
        """一条记录映射到的节点对列表（精确状态优先，缺省回退全部绑定状态）"""
        out = []
        for fs in ([a_st] if (a, a_st) in key_of else by_char.get(a, [])):
            for ts in ([b_st] if (bq, b_st) in key_of else by_char.get(bq, [])):
                ka, kb = key_of.get((a, fs)), key_of.get((bq, ts))
                if ka and kb and ka != kb:
                    out.append((min(ka, kb), max(ka, kb)))
        return out

    # 聚合容器：nodePair → {descs, bidirectional, color}
    merged = {}

    def add_edge(pairs, desc, bidi, color=None):
        for p in pairs:
            e = merged.setdefault(p, {"descs": [], "bidirectional": False, "color": ""})
            if desc and desc not in e["descs"]:
                e["descs"].append(desc)
            e["bidirectional"] = e["bidirectional"] or bidi
            if color and not e["color"]:
                e["color"] = color

    # ① 手工 relations（互向去重：同角色对的双向记录只贡献一次描述）
    rel_rows = db.execute(
        "SELECT from_id, to_id, state_id, to_state_id, description, bidirectional, color "
        "FROM relations WHERE deleted=0 AND from_id IN (%s) AND to_id IN (%s)" % (ph, ph),
        char_ids + char_ids).fetchall()
    rel_seen = set()
    for r in rel_rows:
        a, bq = r["from_id"], r["to_id"]
        pk = (min(a, bq), max(a, bq))
        if pk in rel_seen and r["bidirectional"]:
            continue
        rel_seen.add(pk)
        add_edge(node_pairs(a, r["state_id"], bq, r["to_state_id"]),
                 r["description"] or "", bool(r["bidirectional"]), r["color"] or "")

    # ② 档案好感派生（affections）：绑定角色对之间全部好感记录 → 一条边
    aff_rows = db.execute(
        "SELECT a.from_id, a.to_id, a.state_id, a.to_state_id, a.value, a.rel_group "
        "FROM affections a "
        "JOIN characters ca ON ca.id = a.from_id AND ca.deleted=0 "
        "JOIN characters cb ON cb.id = a.to_id AND cb.deleted=0 "
        "WHERE a.from_id IN (%s) AND a.to_id IN (%s)" % (ph, ph),
        char_ids + char_ids).fetchall()
    aff_agg = {}
    for r in aff_rows:
        a, bq = r["from_id"], r["to_id"]
        aff_agg.setdefault((min(a, bq), max(a, bq)), []).append(r)
    for pk, lst in aff_agg.items():
        n = len(lst)
        avg = round(sum(x["value"] for x in lst) / n)
        groups = sorted({x["rel_group"] for x in lst if x["rel_group"]})
        desc = "好感 %d 分 × %d 条%s" % (avg, n, ("（%s）" % "、".join(groups)) if groups else "")
        # 双向：互有记录（方向不同）或同角色对双向出现
        dirs = {(x["from_id"], x["to_id"]) for x in lst}
        bidi = len(dirs) > 1
        pairs = set()
        for x in lst:
            pairs.update(node_pairs(x["from_id"], x["state_id"], x["to_id"], x["to_state_id"]))
        add_edge(pairs, desc, bidi)

    edges = [{"source": p[0], "target": p[1],
              "description": "；".join(v["descs"]),
              "bidirectional": v["bidirectional"], "color": v["color"] or ""}
             for p, v in sorted(merged.items())]
    nodes = [{"id": "c%ds%d" % (b["character_id"], b["state_id"]), "character_id": b["character_id"],
              "name": b["name"] or "未命名角色", "state_name": b["state_name"], "cover": b["cover"]}
             for b in bound]
    return ok({"nodes": nodes, "edges": edges})


@bp.route("/api/collections/<int:cid>/graph-edges", methods=["GET"])
def api_collection_graph_edges(cid):
    """自定义连线列表（关系子图「自定义连线」模式；direction: both/ab/ba）"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    rows = get_db().execute(
        "SELECT id, from_char, to_char, direction, note FROM collection_graph_edges "
        "WHERE collection_id=? ORDER BY id", (cid,)).fetchall()
    return ok([dict(r) for r in rows])


_DIR_LABEL = {"both": "双向", "ab": "单向 A→B", "ba": "单向 B→A"}


@bp.route("/api/collections/<int:cid>/graph-edges", methods=["POST"])
@require_edit
def api_collection_graph_edge_save(cid):
    """新建/更新自定义连线（支持单向 / 双向，两种类型可并存、互不干扰）。

    方向语义（from_char 恒为较小 id）：
      · both：双向连线——落库一条 both 行，并清除该对的 ab/ba 单向行（双向覆盖两方向）；
      · ab / ba：单向连线——落库/更新该方向行；若该对存在 both 行则移除
        （用户把关系窄化为单向）；互逆单向（ab 与 ba）可并存。
    """
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    args, err = _graph_edge_validate(cid, load_json() or {})
    if err:
        return fail(err)
    fc, tc, note, direction = args
    db = get_db()
    if direction == "both":
        db.execute(
            "DELETE FROM collection_graph_edges "
            "WHERE collection_id=? AND from_char=? AND to_char=? AND direction IN ('ab','ba')",
            (cid, fc, tc))
    else:
        db.execute(
            "DELETE FROM collection_graph_edges "
            "WHERE collection_id=? AND from_char=? AND to_char=? AND direction='both'",
            (cid, fc, tc))
    db.execute(
        "INSERT INTO collection_graph_edges(collection_id, from_char, to_char, direction, note) "
        "VALUES(?,?,?,?,?) "
        "ON CONFLICT(collection_id, from_char, to_char, direction) DO UPDATE SET note=excluded.note",
        (cid, fc, tc, direction, note))
    db.commit()
    add_log("create", "collection", cid,
            "自定义连线 #%d—#%d（%s，%s）" % (fc, tc, _DIR_LABEL[direction], note or "无备注"))
    return ok(msg="连线已保存")


@bp.route("/api/collections/<int:cid>/graph-edges", methods=["DELETE"])
@require_edit
def api_collection_graph_edge_del(cid):
    """删除自定义连线（按连线 id 精确删除，互逆单向互不影响）"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    b = load_json() or {}
    eid = b.get("id")
    if not isinstance(eid, int):
        return fail("参数无效")
    db = get_db()
    row = db.execute(
        "SELECT from_char, to_char, direction FROM collection_graph_edges "
        "WHERE id=? AND collection_id=?", (eid, cid)).fetchone()
    if not row:
        return fail("连线不存在", 404)
    db.execute("DELETE FROM collection_graph_edges WHERE id=?", (eid,))
    db.commit()
    add_log("delete", "collection", cid,
            "删除自定义连线 #%d—#%d（%s）" % (row["from_char"], row["to_char"],
                                              _DIR_LABEL.get(row["direction"], row["direction"])))
    return ok(msg="连线已删除")


@bp.route("/api/collections/<int:cid>/mentions")
def api_collection_mentions(cid):
    """角色出场提及索引（角色级，多状态不重复计数）。
    · characters：绑定的角色（按角色去重，附全部绑定状态与别名）
    · auto：正文自动提及 {character_id: {chapter_id: 次数}}（口径：子串计数，
      含对话/闪回提及与同名碰撞，不承诺出场权威性）
    · manual：手动出场登记 {character_id: {chapter_id: [state_id, ...]}}
      （登记过的章节以手动为准；独立表存储，不影响章节正文）
    · chapters：全量章节 [{id, title}]"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    db = get_db()
    # 角色级去重：同一角色多个状态绑定只算一名（修复多状态重复计数）
    chars = [dict(r) for r in db.execute(
        "SELECT c.id AS character_id, c.name, NULLIF(c.cover,'') AS cover, "
        "       GROUP_CONCAT(DISTINCT cc.state_id) AS state_ids "
        "FROM collection_characters cc "
        "JOIN characters c ON c.id = cc.character_id AND c.deleted=0 "
        "WHERE cc.collection_id=? GROUP BY c.id ORDER BY MIN(cc.rowid)", (cid,)).fetchall()]
    if not chars:
        return ok({"characters": [], "chapters": [], "auto": {}, "manual": {}})
    state_names = {r["id"]: (None if r["is_default"] else r["name"]) for r in db.execute(
        "SELECT id, name, is_default FROM character_states WHERE character_id IN (%s)"
        % ",".join("?" * len(chars)), [x["character_id"] for x in chars]).fetchall()}
    ids = [x["character_id"] for x in chars]
    ph = ",".join("?" * len(ids))
    alias_map = {}
    for r in db.execute(
            "SELECT character_id, attr_value FROM character_attrs "
            "WHERE attr_key='别名' AND character_id IN (%s)" % ph, ids).fetchall():
        for piece in re.split(r"[、,，/;；]", r["attr_value"] or ""):
            piece = piece.strip()
            if piece:
                alias_map.setdefault(r["character_id"], set()).add(piece)
    for x in chars:
        sids = sorted({int(s) for s in (x.pop("state_ids") or "").split(",") if s.strip().isdigit()})
        x["states"] = [{"state_id": s, "state_name": state_names.get(s)} for s in sids]
        terms = {x["name"] or ""}
        terms.update(alias_map.get(x["character_id"], set()))
        x["aliases"] = sorted(t for t in terms if t and t != x["name"])
    # 正文自动提及（每角色一词表，长词优先，杜绝跨状态重复）
    term_owner = []
    for x in chars:
        for t in ([x["name"]] if x["name"] else []) + x["aliases"]:
            term_owner.append((t, x["character_id"]))
    term_owner.sort(key=lambda x: len(x[0]), reverse=True)
    rows = db.execute(
        "SELECT id, title, content FROM chapters WHERE collection_id=? AND deleted=0 "
        "ORDER BY sort_order, id", (cid,)).fetchall()
    auto = {}
    chapters = []
    for r in rows:
        chapters.append({"id": r["id"], "title": r["title"] or "未命名章节"})
        text = (r["content"] or "") + "\n" + (r["title"] or "")
        for t, owner in term_owner:
            if t and text.count(t):
                auto.setdefault(str(owner), {})[str(r["id"])] = \
                    auto.get(str(owner), {}).get(str(r["id"]), 0) + text.count(t)
    # 手动出场登记
    manual = {}
    for r in db.execute(
            "SELECT chapter_id, character_id, state_id FROM collection_char_appearances "
            "WHERE collection_id=? ORDER BY chapter_id", (cid,)).fetchall():
        manual.setdefault(str(r["character_id"]), {}).setdefault(str(r["chapter_id"]), []) \
            .append(r["state_id"])
    return ok({"characters": chars, "chapters": chapters, "auto": auto, "manual": manual})


@bp.route("/api/collections/<int:cid>/appearances", methods=["POST"])
@require_edit
def api_collection_appearance_add(cid):
    """手动登记角色在某章的出现（多状态多选；不影响章节正文）"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    b = load_json() or {}
    db = get_db()
    chid, cid_char = b.get("chapter_id"), b.get("character_id")
    states = b.get("state_ids")
    if not isinstance(chid, int) or not isinstance(cid_char, int):
        return fail("参数无效")
    if not db.execute("SELECT 1 FROM chapters WHERE id=? AND collection_id=? AND deleted=0",
                      (chid, cid)).fetchone():
        return fail("章节不属于该合集", 404)
    bound = db.execute(
        "SELECT state_id FROM collection_characters WHERE collection_id=? AND character_id=?",
        (cid, cid_char)).fetchall()
    if not bound:
        return fail("该角色未绑定到此合集")
    bound_ids = {r["state_id"] for r in bound}
    if states is None or states == []:
        states = sorted(bound_ids)[:1]           # 缺省取首个绑定状态
    if not isinstance(states, list) or any(not isinstance(x, int) for x in states):
        return fail("状态参数无效（需为状态 id 数组）")
    states = sorted({s for s in states if s in bound_ids})
    if not states:
        return fail("状态与绑定不符")
    for s in states:
        db.execute(
            "INSERT OR IGNORE INTO collection_char_appearances(collection_id, chapter_id, character_id, state_id) "
            "VALUES(?,?,?,?)", (cid, chid, cid_char, s))
    db.commit()
    add_log("create", "collection", cid,
            "登记角色 #%d 在章节 #%d 的出场（状态：%s）" % (cid_char, chid, states))
    return ok({"state_ids": states}, msg="出场登记已保存")


@bp.route("/api/collections/<int:cid>/appearances", methods=["DELETE"])
@require_edit
def api_collection_appearance_del(cid):
    """删除某角色在某章的出场登记（states 省略=整章删除）"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    b = load_json() or {}
    chid, cid_char = b.get("chapter_id"), b.get("character_id")
    if not isinstance(chid, int) or not isinstance(cid_char, int):
        return fail("参数无效")
    db = get_db()
    states = b.get("state_ids")
    if isinstance(states, list) and states:
        ph = ",".join("?" * len(states))
        db.execute("DELETE FROM collection_char_appearances WHERE collection_id=? AND chapter_id=? "
                   "AND character_id=? AND state_id IN (%s)" % ph, (cid, chid, cid_char, *states))
    else:
        db.execute("DELETE FROM collection_char_appearances WHERE collection_id=? AND chapter_id=? "
                   "AND character_id=?", (cid, chid, cid_char))
    db.commit()
    add_log("delete", "collection", cid,
            "移除角色 #%d 在章节 #%d 的出场登记" % (cid_char, chid))
    return ok(msg="出场登记已移除")


@bp.route("/api/collections/reorder", methods=["POST"])
@require_edit
def api_collections_reorder():
    """合集列表拖拽排序（按传入 ID 顺序整体重排）"""
    ids = [x for x in (load_json() or {}).get("ids") or [] if isinstance(x, int)]
    if not ids:
        return fail("未提供排序列表")
    db = get_db()

    def _do(d):
        for i, cid in enumerate(ids):
            d.execute("UPDATE collections SET sort_order=? WHERE id=? AND deleted=0", (i, cid))
    run_tx(_do)
    add_log("update", "collection", None, "调整合集展示排序（%d 项）" % len(ids))
    return ok(msg="排序已保存")


@bp.route("/api/collections/<int:cid>", methods=["GET", "PUT", "DELETE"])
@require_edit
def api_collection(cid):
    db = get_db()
    row = _active_collection(cid)
    if request.method == "GET":
        if not row:
            return fail("合集不存在", 404)
        d = collection_core(row)
        # 阅读页章节目录（不含正文；content 仅在服务端用于计算字数，绝不下发）
        rows = db.execute(
            "SELECT id, title, sort_order, updated_at, content FROM chapters "
            "WHERE collection_id=? AND deleted=0 ORDER BY sort_order, id", (cid,)).fetchall()
        total_words = 0
        chapters = []
        for r in rows:
            ch = {"id": r["id"], "title": r["title"], "sort_order": r["sort_order"],
                  "updated_at": r["updated_at"]}
            wc = _chapter_word_count(r["content"])
            ch["word_count"] = wc
            total_words += wc
            chapters.append(ch)
        d["chapters"] = chapters
        d["word_total"] = total_words
        d["word_avg"] = (total_words // len(chapters)) if chapters else 0
        return ok(d)
    if request.method == "PUT":
        if not row:
            return fail("合集不存在", 404)
        b = load_json()
        name = norm_name(b.get("name", row["name"]))   # P2-BUG16：与新建同口径（去空白/拒纯空白）
        if not name:
            return fail("合集名称为必填项")
        # 封面更新（可选字段）：空串=移除封面；替换后删除旧封面磁盘文件（uploads/ 前缀才允许删）
        old_cover = None
        new_cover = row["cover"]
        if "cover" in b:
            cv = _valid_collection_cover(b.get("cover"))
            if cv is None:
                return fail("无效的封面图片路径")
            new_cover = cv or None
            old_cover = _old_collection_cover(db, cid, new_cover)

        def _update(d):
            d.execute(
                "UPDATE collections SET name=?, intro=?, updated_at=? WHERE id=?",
                (name, nv(b.get("intro", row["intro"])), now_str(), cid))
            if "cover" in b:
                d.execute("UPDATE collections SET cover=? WHERE id=?", (new_cover, cid))
            changed = set()
            if b.get("bindings") is not None or b.get("char_ids") is not None:
                changed = _set_col_chars(d, cid, b.get("bindings"), b.get("char_ids"), b.get("role_tags"))
            if b.get("world_ids") is not None:
                _set_col_worlds(d, cid, b.get("world_ids"))
            return changed
        changed = run_tx(_update)
        if old_cover:
            delete_files([old_cover])
        if "cover" in b:
            add_log("update", "collection", cid,
                    "更新合集封面" if new_cover else "移除合集封面")
        # 出场身份变更计入角色版本快照：可在角色档案历史版本中查看 / 回滚
        for ccid, csid in changed:
            make_snapshot("character", ccid, state_id=csid)
        add_log("update", "collection", cid, "修改合集「%s」" % name)
        return ok({"id": cid}, msg="合集已保存")
    # 删除：软删除移入回收站（章节与绑定保留，可整体恢复）
    if not row:
        return fail("合集不存在", 404)
    soft_delete_row("collections", cid)
    add_log("delete", "collection", cid,
            "删除故事合集「%s」（已移入回收站）" % (row["name"] or "未命名合集"))
    return ok(msg="故事合集已移入回收站，可在回收站恢复")


@bp.route("/api/collections/batch", methods=["POST"])
@require_edit
def api_collection_batch():
    """合集批量操作（编辑模式）：body = {ids: [cid...], action}
    目前支持 delete：批量移入回收站（与单条 DELETE 同口径，仅软删合集行，
    章节与绑定保留，回收站恢复后原样可用）。"""
    db = get_db()
    b = load_json() or {}
    ids = []
    for x in (b.get("ids") or []):
        try:
            x = int(x)
        except (TypeError, ValueError):
            continue
        if x > 0:
            ids.append(x)
    ids = list(dict.fromkeys(ids))
    action = nv(b.get("action"))
    if not ids:
        return fail("未选择合集")
    if action != "delete":
        return fail("无效的批量操作")
    marks = ",".join("?" * len(ids))
    rows = db.execute(
        "SELECT id, name FROM collections WHERE deleted=0 AND id IN (%s)" % marks, ids).fetchall()
    if not rows:
        return fail("所选合集不存在或已删除", 404)
    names = "、".join((r["name"] or "未命名合集") for r in rows[:3]) + ("等" if len(rows) > 3 else "")
    n = len(rows)
    ts = now_str()
    run_tx(lambda d: [
        d.execute("UPDATE collections SET deleted=1, deleted_at=? WHERE id=? AND deleted=0", (ts, i))
        for i in ids])
    add_log("delete", "collection", None,
            "批量删除 %d 个故事合集「%s」（已移入回收站）" % (n, names))
    return ok({"count": n}, msg="已将 %d 个合集移入回收站" % n)


@bp.route("/api/collections/<int:cid>/characters", methods=["PUT"])
@require_edit
def api_collection_chars(cid):
    """合集绑定角色整体替换（用于设置面板复选保存）；role_tags 附带出场身份标记"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    b = load_json() or {}
    changed = run_tx(lambda d: _set_col_chars(d, cid, b.get("bindings"), b.get("char_ids"), b.get("role_tags")))
    for ccid, csid in changed:
        make_snapshot("character", ccid, state_id=csid)
    add_log("update", "collection", cid, "更新合集关联角色")
    return ok(msg="关联角色已更新")


@bp.route("/api/collections/<int:cid>/characters/reorder", methods=["POST"])
@require_edit
def api_collection_chars_reorder(cid):
    """登场角色（角色×状态绑定）展示顺序调整（编辑模式头像行拖拽排序）。
    body: {order: [[character_id, state_id], ...]} —— 全量有序列表，按下标写入 sort_order；
    未出现的绑定保留原 sort_order（前端始终提交全序，此处容错）。"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    b = load_json() or {}
    order = b.get("order")
    if not isinstance(order, list):
        return fail("参数错误")
    pairs = []
    for it in order:
        if not isinstance(it, (list, tuple)) or len(it) < 2:
            continue
        try:
            pairs.append((int(it[0]), int(it[1]) if it[1] not in (None, "") else 0))
        except (TypeError, ValueError):
            continue
    if not pairs:
        return fail("无效的顺序数据")

    total = {"n": 0}

    def _do(d):
        for i, (x, s) in enumerate(pairs):
            cur = d.execute(
                "UPDATE collection_characters SET sort_order=? "
                "WHERE collection_id=? AND character_id=? AND COALESCE(state_id, 0)=?",
                (i, cid, x, s))
            if cur.rowcount and cur.rowcount > 0:
                total["n"] += 1

    run_tx(_do)
    if not total["n"]:
        # R2：全部未命中（前端状态 id 与绑定行不一致 / 绑定已被并发修改）不得假装成功
        return fail("未匹配到任何登场角色绑定（绑定可能已变化），请刷新后重试")
    add_log("update", "collection", cid, "调整登场角色展示顺序（%d 项）" % total["n"])
    return ok(msg="登场角色顺序已保存")


@bp.route("/api/collections/<int:cid>/worlds", methods=["PUT"])
@require_edit
def api_collection_worlds(cid):
    """合集绑定世界观整体替换（解绑仅解除索引引用，不删除世界观本体）"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    run_tx(lambda d: _set_col_worlds(d, cid, (load_json() or {}).get("world_ids")))
    add_log("update", "collection", cid, "更新合集绑定世界观")
    return ok(msg="绑定世界观已更新")


@bp.route("/api/collections/<int:cid>/chapters", methods=["POST"])
@require_edit
def api_chapter_create(cid):
    """新建章节（单个合集最多 %d 章，达到上限拒绝）""" % MAX_CHAPTERS
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    db = get_db()
    n = db.execute(
        "SELECT COUNT(*) c FROM chapters WHERE collection_id=? AND deleted=0", (cid,)).fetchone()["c"]
    if n >= MAX_CHAPTERS:
        return fail("该合集章节数已达上限（%d 章），无法继续新建" % MAX_CHAPTERS)
    b = load_json()
    title = nv(b.get("title"))
    title = title if isinstance(title, str) else "未命名章节"   # 非字符串标题回落默认（与缺键同语义）
    content = nv(b.get("content"))
    if content is not None and not isinstance(content, str):
        return fail("正文参数无效")
    if len(title) > MAX_TITLE_LEN:
        return fail("标题最多 %d 个字" % MAX_TITLE_LEN)
    if content and len(content) > MAX_CONTENT_LEN:
        return fail("正文过长（最多 %d 字符）" % MAX_CONTENT_LEN)
    if len(set(m.lower() for m in CHAPTER_IMG_ANY_RE.findall(content or ""))) > MAX_CHAPTER_IMGS:
        return fail("该章节插图超过上限（%d 张），请删减后再保存" % MAX_CHAPTER_IMGS)
    order = db.execute(
        "SELECT COALESCE(MAX(sort_order),-1)+1 AS o FROM chapters WHERE collection_id=? AND deleted=0",
        (cid,)).fetchone()["o"]
    ts = now_str()
    cur = db.execute(
        "INSERT INTO chapters(collection_id, title, content, sort_order, created_at, updated_at) "
        "VALUES(?,?,?,?,?,?)",
        (cid, title, content, order, ts, ts))
    db.commit()
    chid = cur.lastrowid
    if (content or "").strip():   # content 已校验为 str/None（原快照判断直接读原始 b 值，非字符串会崩）
        make_snapshot("chapter", chid)   # 首次写入留 v1 快照
    add_log("create", "chapter", chid, "新建章节「%s」" % (b.get("title") or "未命名章节"))
    return ok({"id": chid}, msg="章节已创建")


@bp.route("/api/collections/<int:cid>/chapters/reorder", methods=["POST"])
@require_edit
def api_chapter_reorder(cid):
    """合集内章节拖拽排序"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    ids = [x for x in (load_json() or {}).get("ids") or [] if isinstance(x, int)]
    if not ids:
        return fail("未提供排序列表")

    def _do(d):
        for i, chid in enumerate(ids):
            d.execute(
                "UPDATE chapters SET sort_order=? WHERE id=? AND collection_id=? AND deleted=0",
                (i, chid, cid))
    run_tx(_do)
    return ok(msg="章节排序已自动保存")


@bp.route("/api/collections/<int:cid>/chapters/import", methods=["POST"])
@require_edit
def api_chapters_import(cid):
    """批量导入章节（编辑模式专属）：txt/md 多文件，单文件可按 `---` 分割多章。
    每段首个非空行（≤80 字）作为章节标题，余下为正文；无标题段用文件名兜底。
    严格校验 MAX_CHAPTERS（1000）；非空正文循环既有创建逻辑留存 v1 快照。"""
    col = _active_collection(cid)
    if not col:
        return fail("合集不存在", 404)
    files = [f for f in request.files.getlist("file") if f and f.filename]
    if not files:
        return fail("未选择文件")
    if len(files) > 50:
        return fail("一次最多导入 50 个文件")
    segments = []   # (title, content)
    for f in files:
        orig = f.filename.replace("\\", "/").rsplit("/", 1)[-1]
        raw = f.read()
        if len(raw) > 2 * 1024 * 1024:
            return fail("单个文件不能超过 2MB：%s" % orig)
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            try:
                text = raw.decode("gbk")
            except UnicodeDecodeError:
                return fail("无法解码文件（仅支持 UTF-8 / GBK）：%s" % orig)
        stem = orig.rsplit(".", 1)[0].strip() or "未命名章节"
        parts = re.split(r"(?m)^-{3,}\s*$", text)
        for idx, part in enumerate(parts):
            lines = part.lstrip("\ufeff").splitlines()
            while lines and not lines[0].strip():
                lines.pop(0)
            while lines and not lines[-1].strip():
                lines.pop()
            if not lines:
                continue
            first = lines[0].strip()
            if len(first) <= 80 and len(lines) > 1:
                title, body = first, "\n".join(lines[1:]).strip("\n")
            else:
                title = stem if len(parts) == 1 else "%s · 第%d段" % (stem, idx + 1)
                body = "\n".join(lines).strip("\n")
            segments.append((title[:80], body))
    if not segments:
        return fail("未从文件中解析出任何章节内容")
    db = get_db()
    existing = db.execute(
        "SELECT COUNT(*) c FROM chapters WHERE collection_id=? AND deleted=0", (cid,)).fetchone()["c"]
    if existing + len(segments) > MAX_CHAPTERS:
        return fail("导入后将超过章节数上限（现有 %d 章 + 导入 %d 章 > 上限 %d 章）"
                    % (existing, len(segments), MAX_CHAPTERS))
    order = db.execute(
        "SELECT COALESCE(MAX(sort_order),-1)+1 AS o FROM chapters WHERE collection_id=? AND deleted=0",
        (cid,)).fetchone()["o"]
    created = []
    for i, (title, content) in enumerate(segments):
        cur = db.execute(
            "INSERT INTO chapters(collection_id, title, content, sort_order, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?)", (cid, title, content, order + i, now_str(), now_str()))
        created.append({"id": cur.lastrowid, "title": title})
    db.commit()
    for x in created:
        row = db.execute("SELECT content FROM chapters WHERE id=?", (x["id"],)).fetchone()
        if (row["content"] or "").strip():
            make_snapshot("chapter", x["id"])   # 非空正文留存 v1 快照
    add_log("create", "chapter", None,
            "批量导入 %d 章到合集「%s」" % (len(created), col["name"] or "未命名合集"))
    return ok({"created": created}, msg="已导入 %d 章" % len(created))


@bp.route("/api/collections/<int:cid>/related-stories")
def api_collection_related(cid):
    """相关角色故事：绑定角色（含状态）各自的故事分支标题（阅读页侧栏，纯只读索引）"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    db = get_db()
    chars = [dict(r) for r in db.execute(
        "SELECT DISTINCT c.id AS character_id, c.name, cc.state_id AS state_id, "
        "       CASE WHEN s.is_default=1 THEN NULL ELSE s.name END AS state_name "
        "FROM collection_characters cc "
        "JOIN characters c ON c.id = cc.character_id AND c.deleted=0 "
        "LEFT JOIN character_states s ON s.id = cc.state_id "
        "WHERE cc.collection_id=? ORDER BY cc.sort_order, cc.rowid", (cid,)).fetchall()]
    for x in chars:
        x["branches"] = [dict(r) for r in db.execute(
            "SELECT id, title FROM story_branches WHERE character_id=? AND (state_id=? OR state_id=0) "
            "ORDER BY sort_order, id", (x["character_id"], x["state_id"])).fetchall()]
    return ok(chars)


@bp.route("/api/chapters/<int:chid>", methods=["GET", "PUT", "DELETE"])
@require_edit
def api_chapter(chid):
    """单章节：读取正文 / 保存（内容变更留版本快照）/ 软删除移入回收站"""
    db = get_db()
    row = db.execute(
        "SELECT * FROM chapters WHERE id=? AND deleted=0", (chid,)).fetchone()
    if row:
        col_ok = db.execute(
            "SELECT 1 FROM collections WHERE id=? AND deleted=0", (row["collection_id"],)).fetchone()
        if not col_ok:
            row = None
    if request.method == "GET":
        if not row:
            return fail("章节不存在", 404)
        d = dict(row)
        d["word_count"] = _chapter_word_count(d.get("content"))   # 剥离标记后字数（服务端计算）
        return ok(d)
    if request.method == "PUT":
        if not row:
            return fail("章节不存在", 404)
        b = load_json()
        title = nv(b.get("title", row["title"]))
        if title is not None and not isinstance(title, str):
            return fail("标题参数无效")
        # 附加2：content 键不存在=保持原值；键存在（显式 null/空串）=按值更新（清空），
        # 与 world.py images 的「键存在才更新」口径一致，杜绝 null 语义混淆
        content = nv(b["content"]) if "content" in b else row["content"]
        if content is not None and not isinstance(content, str):
            return fail("正文参数无效")
        if len(title or "") > MAX_TITLE_LEN:
            return fail("标题最多 %d 个字" % MAX_TITLE_LEN)
        if content and len(content) > MAX_CONTENT_LEN:
            return fail("正文过长（最多 %d 字符）" % MAX_CONTENT_LEN)
        if len(set(m.lower() for m in CHAPTER_IMG_ANY_RE.findall(content or ""))) > MAX_CHAPTER_IMGS:
            return fail("该章节插图超过上限（%d 张），请删减后再保存" % MAX_CHAPTER_IMGS)
        if (title or "") == (row["title"] or "") and (content or "") == (row["content"] or ""):
            return ok({"id": chid}, msg="内容无变化")
        db.execute("UPDATE chapters SET title=?, content=?, updated_at=? WHERE id=?",
                   (title, content, now_str(), chid))
        db.commit()
        make_snapshot("chapter", chid)   # 每次内容改动自动留存版本快照
        add_log("update", "chapter", chid, "修改章节「%s」" % (title or "未命名章节"))
        return ok({"id": chid}, msg="章节已保存")
    if not row:
        return fail("章节不存在", 404)
    db.execute("UPDATE chapters SET deleted=1, deleted_at=? WHERE id=?", (now_str(), chid))
    db.commit()
    add_log("delete", "chapter", chid,
            "删除章节「%s」（已移入回收站）" % (row["title"] or "未命名章节"))
    return ok(msg="章节已移入回收站，可在回收站恢复")


@bp.route("/api/chapters/<int:chid>/versions")
def api_chapter_versions(chid):
    """章节独立版本快照列表（与角色故事分支同款历史回滚）"""
    if not get_db().execute("SELECT id FROM chapters WHERE id=?", (chid,)).fetchone():
        return fail("章节不存在", 404)
    return ok(list_snapshots("chapter", chid))


@bp.route("/api/chapters/<int:chid>/images", methods=["POST"])
@require_edit
def api_chapter_image_upload(chid):
    """章节插图上传（编辑模式）：JPG/PNG/WebP，单文件 ≤5MB，
    每活跃章节上限 50 张（按正文 [img] 标记计数 + 本次上传数校验）。

    文件落 static/uploads/chapters/（32hex 随机名），返回 {path}（相对 static/）。
    上传即持久化落盘：用户未保存章节而弃用不自动删文件，孤儿由
    「清理未引用章节图片」管理入口兜底（删除前全局引用比对 + 7 天保护期）。"""
    db = get_db()
    row = db.execute(
        "SELECT ch.id, ch.content FROM chapters ch "
        "JOIN collections c ON c.id=ch.collection_id AND c.deleted=0 "
        "WHERE ch.id=? AND ch.deleted=0", (chid,)).fetchone()
    if not row:
        return fail("章节不存在", 404)
    f = request.files.get("file")
    if not f or not f.filename:
        return fail("未选择文件")
    orig = f.filename.replace("\\", "/").rsplit("/", 1)[-1]
    ext = orig.rsplit(".", 1)[-1].lower() if "." in orig else ""
    if ext not in CHAPTER_IMG_EXT:
        return fail("章节插图仅支持 jpg / jpeg / png / webp 格式")
    if (f.content_length or 0) > MAX_CHAPTER_IMG:
        return fail("插图不能超过 5MB，请压缩后重新上传", 413)
    used = len(set(m.lower() for m in CHAPTER_IMG_ANY_RE.findall(row["content"] or "")))
    if used >= MAX_CHAPTER_IMGS:
        return fail("该章节插图已达上限（%d 张），无法继续上传" % MAX_CHAPTER_IMGS)
    name = uuid.uuid4().hex + "." + ext
    subdir = os.path.join(UPLOAD_DIR, "chapters")
    os.makedirs(subdir, exist_ok=True)
    tmp = os.path.join(subdir, ".tmp_" + name)
    dst = os.path.join(subdir, name)
    try:
        f.save(tmp)
    except Exception:
        return fail("文件保存失败，可能超出大小限制", 413)
    if not compress_image(tmp, dst, ext):
        try:
            os.remove(tmp)
        except OSError:
            pass
        return fail("文件内容不是有效图片，已拒绝")
    try:
        os.remove(tmp)
    except OSError:
        pass
    # 5MB 上限兜底校验（content_length 缺失时以落盘文件实际大小为准）
    if os.path.getsize(dst) > MAX_CHAPTER_IMG:
        try:
            os.remove(dst)
        except OSError:
            pass
        return fail("插图不能超过 5MB，请压缩后重新上传", 413)
    add_log("create", "chapter", chid, "上传章节插图 %s" % name)
    return ok({"path": "uploads/chapters/" + name}, msg="插图已上传")


@bp.route("/api/collections/<int:cid>/search")
def api_collection_search(cid):
    """合集内全文搜索（章节标题 + 正文，LIKE 查询，转义 %/_；≤1000 行 LIKE 性能可接受）。
    返回 {chapter_id, title, snippet}，关键词以 \\u0001 包裹供前端高亮。"""
    col = _active_collection(cid)
    if not col:
        return fail("合集不存在", 404)
    q = nv(request.args.get("q"))
    if not q or len(q) > 100:
        return ok([])
    esc = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    rows = get_db().execute(
        "SELECT id, title, content FROM chapters "
        "WHERE collection_id=? AND deleted=0 "
        "AND (title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\') "
        "ORDER BY sort_order, id LIMIT 50",
        (cid, "%" + esc + "%", "%" + esc + "%")).fetchall()
    out = []
    for r in rows:
        text = r["content"] or ""
        low, ql = text.lower(), q.lower()
        pos = low.find(ql)
        if pos < 0:
            # 仅标题命中：用标题构建高亮片段（正文未含关键词）
            t = r["title"] or "未命名章节"
            s2 = t.lower().find(ql)
            snippet = "（标题命中）" + (
                t[:s2] + "\u0001" + t[s2:s2 + len(q)] + "\u0001" + t[s2 + len(q):]
                if s2 >= 0 else t)
        else:
            start = max(0, pos - 40)
            end = min(len(text), pos + len(q) + 40)
            snippet = ("…" if start > 0 else "") + \
                re.sub(r"\s", " ", text[start:end]) + ("…" if end < len(text) else "")
            # snippet 内的关键词包裹高亮占位（大小写不敏感的第一个命中）
            s2 = snippet.lower().find(ql)
            if s2 >= 0:
                snippet = snippet[:s2] + "\u0001" + snippet[s2:s2 + len(q)] + "\u0001" + snippet[s2 + len(q):]
        out.append({"chapter_id": r["id"], "title": r["title"] or "未命名章节", "snippet": snippet})
    return ok(out)


@bp.route("/api/collections/<int:cid>/world-glossary")
def api_collection_world_glossary(cid):
    """章节阅读设定词表（W-N3）：本合集绑定世界观的条目标题 + ≤100 字摘要"""
    if not _active_collection(cid):
        return fail("合集不存在", 404)
    db = get_db()
    rows = db.execute(
        "SELECT w.id, w.title, w.content FROM world_entries w "
        "JOIN collection_worlds cw ON cw.world_id = w.id "
        "WHERE cw.collection_id=? AND w.deleted=0 ORDER BY w.title", (cid,)).fetchall()
    out = []
    for r in rows:
        plain = re.sub(r"\[img\][\s\S]*?\[/img\]", "", r["content"] or "")
        plain = re.sub(r"\[/?(?:b|i|spoiler)\]|\[c=[^\]]*\]|\[s=[^\]]*\]", "", plain)
        plain = re.sub(r"\s+", " ", plain).strip()
        summary = plain[:100] + ("…" if len(plain) > 100 else "")
        out.append({"id": r["id"], "title": (r["title"] or "").strip(), "summary": summary})
    return ok({"terms": [x for x in out if x["title"]]})


