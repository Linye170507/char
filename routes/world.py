# -*- coding: utf-8 -*-
"""
routes/world.py —— 世界观资料库（条目 / 图集 / 双链 / 统计 / 一致性）路由层（Blueprint）。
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

bp = Blueprint("world", __name__)

# ---- G4 搜索精筛：剥离富文本标记，只对「渲染后可见文本」匹配 ----
_IMG_SPAN_RE = re.compile(r"\[img\][\s\S]*?\[/img\]")            # 整段移除（路径不可见）
_FMT_MARK_RE = re.compile(r"\[/?(?:b|i|spoiler)\]|\[c=[^\]]*\]|\[\/c\]|\[s=[^\]]*\]|\[\/s\]")


def _searchable_text(content):
    """搜索用可可见文本：[img]…[/img] 整段移除；b/i/spoiler/c/s 标记符号剥离但保留内文；
    [[互链]] 内文与 @提及 本就渲染为可见元素，保留不动"""
    return _FMT_MARK_RE.sub("", _IMG_SPAN_RE.sub("", content or ""))

@bp.route("/api/world", methods=["GET", "POST"])
@require_edit
def api_world():
    db = get_db()
    if request.method == "GET":
        sql, args = "SELECT * FROM world_entries WHERE deleted=0", []
        q = nv(request.args.get("search"))
        if q:
            # W4 修复（2026-10-10）：LIKE 关键词统一转义（防 %/_ 通配符语义泄漏），与全局搜索口径一致
            like = f"%{_like_escape(q)}%"
            sql += (" AND (title LIKE ? ESCAPE '\\' OR IFNULL(content,'') LIKE ? ESCAPE '\\' OR EXISTS ("
                    "  SELECT 1 FROM world_albums wa WHERE wa.world_id = world_entries.id AND wa.deleted=0"
                    "    AND wa.name LIKE ? ESCAPE '\\')"
                    " OR EXISTS (SELECT 1 FROM world_images wi WHERE wi.world_id = world_entries.id"
                    "    AND wi.deleted=0 AND IFNULL(wi.caption,'') LIKE ? ESCAPE '\\'))")
            args += [like, like, like, like]
        if nv(request.args.get("category")):
            sql += " AND IFNULL(category,'') = ?"
            args.append(request.args.get("category"))
        sql += " ORDER BY pinned DESC, sort_order, id"
        rows = db.execute(sql, args).fetchall()
        # ---- P2-1 N+1 治理：关联角色 / 图集 / 图集图片各改为整批 1 次查询，内存分组。
        #      输出结构与键名与旧逐条目实现逐字一致（id/name/cover 与
        #      id/name/note/cover/images，cover 兜底首图逻辑保持）。
        #      SQLite IN 参数上限按 500 一批切分，超大库同样安全。
        ids = [r["id"] for r in rows]

        def _chunks(seq, n=500):
            for i in range(0, len(seq), n):
                yield seq[i:i + n]

        chars_by_world = {}
        for chunk in _chunks(ids):
            for x in db.execute(
                    "SELECT wc.world_id, c.id, c.name, "
                    "       COALESCE(NULLIF((SELECT s.cover FROM character_states s WHERE s.character_id=c.id AND s.is_default=1 LIMIT 1), ''), "
                    "                (SELECT ci.path FROM character_images ci JOIN character_albums al ON al.id=ci.album_id "
                    "                 WHERE ci.character_id=c.id AND ci.deleted=0 AND al.deleted=0 AND ci.path IS NOT NULL "
                    "                 ORDER BY al.sort_order, al.id, ci.sort_order, ci.id LIMIT 1)) AS cover "
                    "FROM world_chars wc JOIN characters c ON c.id=wc.character_id AND c.deleted=0 "
                    "WHERE wc.world_id IN (%s) ORDER BY c.name" % ",".join("?" * len(chunk)),
                    chunk).fetchall():
                chars_by_world.setdefault(x["world_id"], []).append(dict(x))

        alb_by_world = {}
        alb_map = {}
        for chunk in _chunks(ids):
            for a in db.execute(
                    "SELECT id, world_id, name, note, cover FROM world_albums"
                    " WHERE deleted=0 AND world_id IN (%s) ORDER BY sort_order, id" % ",".join("?" * len(chunk)),
                    chunk).fetchall():
                alb_map[a["id"]] = {
                    "id": a["id"], "world_id": a["world_id"], "name": a["name"],
                    "note": a["note"], "cover": a["cover"], "images": [],
                }
        if alb_map:
            for chunk in _chunks(list(alb_map.keys())):
                for im in db.execute(
                        "SELECT id, album_id, path, caption FROM world_images"
                        " WHERE deleted=0 AND album_id IN (%s) ORDER BY sort_order, id" % ",".join("?" * len(chunk)),
                        chunk).fetchall():
                    alb_map[im["album_id"]]["images"].append(
                        {"id": im["id"], "path": im["path"], "caption": im["caption"]})
        for a in alb_map.values():
            a["cover"] = a["cover"] or (a["images"][0]["path"] if a["images"] else None)
            alb_by_world.setdefault(a["world_id"], []).append(
                {k: a[k] for k in ("id", "name", "note", "cover", "images")})

        out = []
        for r in rows:
            d = dict(r)
            try:
                d["images"] = json.loads(d.get("images") or "[]")
            except (ValueError, TypeError):
                d["images"] = []
            # 关联角色（软关联索引）：供卡片展示与编辑弹窗回显
            d["chars"] = chars_by_world.get(d["id"], [])
            # 图集汇总（列表缩略与卡片分组渲染用；含图集内图片路径与标注）
            d["albums"] = alb_by_world.get(d["id"], [])
            out.append(d)
        # ---- G4 搜索精筛：SQL LIKE 预筛匹配的是原始 content（含标记语法与 [img] 路径），
        #      此处按「渲染后可见文本」二次过滤，消除伪命中（如搜 uploads 命中插图路径）；
        #      图集名 / 图片标注 / [[互链]] 内文 / @提及 / 标题 均为可见文本，保持可命中
        if q:
            kw = q.lower()

            def _hit(d):
                if kw in (d.get("title") or "").lower():
                    return True
                if kw in _searchable_text(d.get("content")).lower():
                    return True
                for a in d.get("albums") or []:
                    if kw in (a.get("name") or "").lower():
                        return True
                    for im in a.get("images") or []:
                        if kw in (im.get("caption") or "").lower():
                            return True
                return False

            out = [d for d in out if _hit(d)]
        return ok(out)
    b = load_json()
    cat = nv(b.get("category"))
    cat = cat.strip() if isinstance(cat, str) else ""   # 缺键/null/非字符串均按未分类（与空串语义一致）
    if len(cat) > 30:
        return fail("分类最多 30 字")
    title = nv(b.get("title"))
    if title is not None and not isinstance(title, str):
        return fail("标题参数无效")
    title = title or "未命名资料"
    if len(title) > MAX_TITLE_LEN:
        return fail("标题最多 %d 个字" % MAX_TITLE_LEN)
    content = nv(b.get("content"))
    if content is not None and not isinstance(content, str):
        return fail("正文参数无效")
    if content and len(content) > MAX_CONTENT_LEN:
        return fail("正文过长（最多 %d 字符）" % MAX_CONTENT_LEN)
    created = {}

    def _do(d):
        cur = d.execute(
            "INSERT INTO world_entries(title, content, images, pinned, sort_order, category, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (title, content,
             json.dumps(b.get("images") or [], ensure_ascii=False),
             1 if b.get("pinned") else 0, to_int(b.get("sort_order")),
             cat, now_str(), now_str()))
        created["wid"] = cur.lastrowid
        _set_world_chars(d, created["wid"], b.get("char_ids"))
        _set_world_cols(d, created["wid"], b.get("collection_ids"))

    run_tx(_do)
    wid = created["wid"]
    make_snapshot("world", wid)
    add_log("create", "world", wid, "新建资料条目「%s」" % (b.get("title") or "未命名资料"))
    return ok({"id": wid}, msg="资料条目已创建")


@bp.route("/api/world/<int:wid>", methods=["PUT", "DELETE"])
@require_edit
def api_world_item(wid):
    db = get_db()
    row = db.execute("SELECT * FROM world_entries WHERE id = ? AND deleted=0", (wid,)).fetchone()
    if not row:
        return fail("资料条目不存在", 404)
    if request.method == "DELETE":
        # 软删除：配图引用与磁盘文件保留，回收站恢复后仍可查看；图集与图片随条目一并软删。
        # 角色/合集绑定（world_chars / collection_worlds）的索引行保留不删——
        # 所有消费查询均已按 w.deleted=0 / c.deleted=0 / col.deleted=0 过滤，
        # 展示不受影响，回收站恢复后双向跳转索引原样可用。
        # 三段软删（条目+图集+图片）内联进同一 run_tx 事务原子完成
        # （soft_delete_row 自带 commit 会拆分事务边界，此处按约束内联等价 UPDATE）
        ts = now_str()

        def _do(d):
            d.execute("UPDATE world_entries SET deleted=1, deleted_at=? WHERE id=? AND deleted=0", (ts, wid))
            d.execute(
                "UPDATE world_albums SET deleted=1, deleted_at=? WHERE world_id=? AND deleted=0", (ts, wid))
            d.execute(
                "UPDATE world_images SET deleted=1, deleted_at=? WHERE world_id=? AND deleted=0", (ts, wid))

        run_tx(_do)
        add_log("delete", "world", wid,
                "删除资料条目「%s」（已移入回收站）" % (row["title"] or "未命名资料"))
        return ok(msg="资料条目已移入回收站")
    b = load_json()
    title = nv(b.get("title", row["title"])) or "未命名资料"
    if len(title) > MAX_TITLE_LEN:
        return fail("标题最多 %d 个字" % MAX_TITLE_LEN)
    content = nv(b.get("content", row["content"]))
    if content and len(content) > MAX_CONTENT_LEN:
        return fail("正文过长（最多 %d 字符）" % MAX_CONTENT_LEN)
    if "category" in b and len((nv(b.get("category")) or "").strip()) > 30:
        return fail("分类最多 30 字")
    # images 键语义：键不存在=跳过（不覆盖，防止不传该键的保存方静默清空历史引用）；
    # 键存在=按传入值更新（显式 [] 或 null 即清空，供编辑器未来扩展图片管理）。
    # 旧平铺 images 列已由多图集表（world_albums/world_images）取代，仅在编辑器
    # 显式管理该键时才写入；回收站恢复与 make_snapshot 回滚链路不受影响。
    # pinned 键语义（G1）：键缺失=保持原值，与 category 同口径，杜绝部分更新静默取消置顶
    set_cols, set_args = ["title=?", "content=?", "pinned=?", "category=?", "updated_at=?"], [
        title,
        content,
        1 if b.get("pinned", row["pinned"]) else 0,
        nv(b.get("category", row["category"])) if "category" in b else row["category"],
        now_str(),
    ]
    if "images" in b:
        set_cols.insert(3, "images=?")
        set_args.insert(3, json.dumps(b.get("images") or [], ensure_ascii=False))
    set_args.append(wid)

    def _do(d):
        d.execute(
            "UPDATE world_entries SET " + ", ".join(set_cols) + " WHERE id=?", set_args)
        _set_world_chars(d, wid, b.get("char_ids"))
        _set_world_cols(d, wid, b.get("collection_ids"))

    run_tx(_do)
    make_snapshot("world", wid)
    add_log("update", "world", wid, "修改资料条目「%s」" % title)
    return ok(msg="资料条目已保存")


@bp.route("/api/world/batch", methods=["POST"])
@require_edit
def api_world_batch():
    """资料条目批量操作（编辑模式）：body = {ids: [wid...], action, category?}
    action：delete=三段软删入回收站（与单条 DELETE 同口径，条目+图集+图片，绑定索引行保留）
            pin / unpin=置顶 / 取消置顶；set_category=批量设置分类（空串=未分类）"""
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
        return fail("未选择资料条目")
    if action not in ("delete", "pin", "unpin", "set_category"):
        return fail("无效的批量操作")
    cat = ""
    if action == "set_category":
        cat = nv(b.get("category"))
        cat = cat.strip() if isinstance(cat, str) else ""   # 缺键/null/非字符串均按未分类（与空串语义一致）
        if len(cat) > 30:
            return fail("分类名过长（≤30 字）")
    marks = ",".join("?" * len(ids))
    rows = db.execute(
        "SELECT id, title FROM world_entries WHERE deleted=0 AND id IN (%s)" % marks, ids).fetchall()
    if not rows:
        return fail("所选条目不存在或已删除", 404)
    titles = "、".join((r["title"] or "未命名资料") for r in rows[:3]) + ("等" if len(rows) > 3 else "")
    n = len(rows)

    if action == "delete":
        ts = now_str()

        def _do(d):
            d.execute("UPDATE world_entries SET deleted=1, deleted_at=? WHERE deleted=0 AND id IN (%s)" % marks,
                      [ts] + ids)
            d.execute("UPDATE world_albums SET deleted=1, deleted_at=? WHERE deleted=0 AND world_id IN (%s)" % marks,
                      [ts] + ids)
            d.execute("UPDATE world_images SET deleted=1, deleted_at=? WHERE deleted=0 AND world_id IN (%s)" % marks,
                      [ts] + ids)

        run_tx(_do)
        add_log("delete", "world", None, "批量删除 %d 个资料条目「%s」（已移入回收站）" % (n, titles))
        return ok({"count": n}, msg="已将 %d 个资料条目移入回收站" % n)

    if action in ("pin", "unpin"):
        val = 1 if action == "pin" else 0
        run_tx(lambda d: d.execute(
            "UPDATE world_entries SET pinned=? WHERE deleted=0 AND id IN (%s)" % marks, [val] + ids))
        add_log("update", "world", None, "批量%s %d 个资料条目" % ("置顶" if val else "取消置顶", n))
        return ok({"count": n}, msg="已%s %d 个资料条目" % ("置顶" if val else "取消置顶", n))

    # set_category
    run_tx(lambda d: d.execute(
        "UPDATE world_entries SET category=?, updated_at=? WHERE deleted=0 AND id IN (%s)" % marks,
        [cat, now_str()] + ids))
    add_log("update", "world", None, "批量设置分类「%s」（%d 个条目）" % (cat or "未分类", n))
    return ok({"count": n}, msg="已将 %d 个条目设为「%s」" % (n, cat or "未分类"))


@bp.route("/api/world/<int:wid>/albums", methods=["GET", "POST"])
@require_edit
def api_world_albums(wid):
    db = get_db()
    err = _assert_world(wid)
    if err:
        return err
    if request.method == "GET":
        return ok(_world_albums_payload(db, wid))
    n = db.execute("SELECT COUNT(*) c FROM world_albums WHERE world_id=? AND deleted=0", (wid,)).fetchone()["c"]
    if n >= WORLD_ALBUM_MAX:
        return fail("单个条目最多创建 %d 个图集" % WORLD_ALBUM_MAX)
    b = load_json()
    raw = b.get("name")
    name = raw.strip() if isinstance(raw, str) else ""   # 非字符串按空名处理（与缺键同语义）
    if len(name) > 30:
        return fail("图集名称最多 30 字")
    name = name or "未命名图集"
    note = nv(b.get("note"))
    if note is not None and not isinstance(note, str):
        return fail("图集说明参数无效")
    if note and len(note) > MAX_ALBUM_NOTE_LEN:
        return fail("图集说明最多 %d 字" % MAX_ALBUM_NOTE_LEN)
    created = {}

    def _do(d):
        cur = d.execute(
            "INSERT INTO world_albums(world_id, name, note, sort_order, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?)",
            (wid, name, note,
             to_int(b.get("sort_order")) or n, now_str(), now_str()))
        created["id"] = cur.lastrowid

    run_tx(_do)
    make_snapshot("world", wid)
    add_log("create", "world", wid, "新建世界观图集「%s」" % name)
    return ok({"id": created["id"]}, msg="图集已创建")


@bp.route("/api/world/albums/<int:aid>", methods=["PUT", "DELETE"])
@require_edit
def api_world_album(aid):
    db = get_db()
    row = db.execute("SELECT * FROM world_albums WHERE id=? AND deleted=0", (aid,)).fetchone()
    if not row:
        return fail("图集不存在", 404)
    if request.method == "DELETE":
        # 软删：图内图片随之一并软删（回收站恢复时还原）；双软删同一事务原子完成
        ts = now_str()

        def _do(d):
            d.execute("UPDATE world_albums SET deleted=1, deleted_at=? WHERE id=?", (ts, aid))
            d.execute("UPDATE world_images SET deleted=1, deleted_at=? WHERE album_id=? AND deleted=0", (ts, aid))

        run_tx(_do)
        make_snapshot("world", row["world_id"])
        add_log("delete", "world", row["world_id"], "删除世界观图集「%s」（已移入回收站）" % row["name"])
        return ok(msg="图集已移入回收站，图内图片随之一并移入")
    b = load_json()
    raw_name = b.get("name", row["name"])
    name = raw_name.strip() if isinstance(raw_name, str) else ""   # 非字符串按空名处理（与缺键同语义）
    if len(name) > 30:
        return fail("图集名称最多 30 字")
    name = name or "未命名图集"
    note = b.get("note", row["note"])
    if note is not None and not isinstance(note, str):
        return fail("图集说明参数无效")
    if note is not None and len(note) > 500:
        return fail("图集说明最多 500 字")
    cover = nv(b.get("cover", row["cover"]))
    if cover is not None and not isinstance(cover, str):
        return fail("封面参数无效")

    def _do(d):
        d.execute(
            "UPDATE world_albums SET name=?, note=?, cover=?, updated_at=? WHERE id=?",
            (name, note, cover, now_str(), aid))

    run_tx(_do)
    make_snapshot("world", row["world_id"])
    return ok(msg="图集已更新")


@bp.route("/api/world/albums/reorder", methods=["PUT"])
@require_edit
def api_world_albums_reorder():
    """图集拖拽排序：按前端传入顺序批量更新（仅作用于同一世界的图集）"""
    b = load_json()
    ids = []
    for x in (b.get("ids") or []):
        try:
            ids.append(int(x))
        except (TypeError, ValueError):
            pass
    if not ids:
        return fail("排序参数为空")
    if len(ids) != len(set(ids)):
        return fail("排序参数含重复图集")
    db = get_db()
    # 一次查询同时完成存在性（含 deleted=0）与同父级校验，范式与 api_world_images_reorder 同构：
    # ① 数量不符 → 含不存在/软删图集；② world_id 不唯一 → 跨条目污染，直接拒绝
    rows = db.execute(
        "SELECT id, world_id FROM world_albums WHERE id IN (%s) AND deleted=0"
        % ",".join("?" * len(ids)), ids).fetchall()
    if len(rows) != len(ids):
        return fail("排序包含不存在或已删除的图集")
    if len({r["world_id"] for r in rows}) != 1:
        return fail("排序仅限同一资料条目下的图集")
    wid = rows[0]["world_id"]

    def _do(d):
        for i, aid in enumerate(ids):
            d.execute("UPDATE world_albums SET sort_order=?, updated_at=? WHERE id=?", (i, now_str(), aid))
    run_tx(_do)
    make_snapshot("world", wid)
    add_log("update", "world", wid, "调整世界观图集展示顺序")
    return ok(msg="图集排序已保存")


@bp.route("/api/world/images/reorder", methods=["PUT"])
@require_edit
def api_world_images_reorder():
    """图集内图片拖拽排序：ids 为该图集内图片 id 的目标顺序（仅限同一图集）"""
    b = load_json()
    ids = []
    for x in (b.get("ids") or []):
        try:
            ids.append(int(x))
        except (TypeError, ValueError):
            pass
    if not ids:
        return fail("排序参数为空")
    if len(ids) != len(set(ids)):
        return fail("排序参数含重复图片")
    db = get_db()
    rows = db.execute(
        "SELECT id, world_id, album_id FROM world_images WHERE id IN (%s) AND deleted=0"
        % ",".join("?" * len(ids)), ids).fetchall()
    if len(rows) != len(ids):
        return fail("排序包含不存在或已删除的图片")
    albums = {r["album_id"] for r in rows}
    if len(albums) != 1 or None in albums:
        return fail("排序仅限同一图集内的图片")
    wid = rows[0]["world_id"]

    def _do(d):
        for i, iid in enumerate(ids):
            d.execute("UPDATE world_images SET sort_order=? WHERE id=?", (i, iid))
    run_tx(_do)
    make_snapshot("world", wid)
    add_log("update", "world", wid, "调整图集内图片顺序")
    return ok(msg="图片排序已保存")


@bp.route("/api/world/albums/<int:aid>/images", methods=["POST"])
@require_edit
def api_world_album_images(aid):
    """批量挂载图片到图集（paths 已由 /api/upload 上传压缩；附加标注可同时提交）"""
    db = get_db()
    alb = db.execute("SELECT * FROM world_albums WHERE id=? AND deleted=0", (aid,)).fetchone()
    if not alb:
        return fail("图集不存在", 404)
    b = load_json()
    base = db.execute(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM world_images WHERE album_id=?", (aid,)).fetchone()[0]
    items = b.get("items") or []
    if not isinstance(items, list) or not items:
        return fail("缺少图片数据")
    # 两遍式（G2）：第一遍在事务外完成路径 / 标注校验，非法项收集拒绝明细（不再静默丢弃、
    # 不再循环内 return fail）；第二遍 run_tx 体内只含纯 INSERT（S2 并发保护）
    # G6：校验文件真实存在（防挂载悬空引用破图）；G7：扩展名对齐上传白名单；
    # 附加1：单图集图片数上限 MAX_ALBUM_IMGS
    legal, rejected = [], []
    cur_count = db.execute(
        "SELECT COUNT(*) c FROM world_images WHERE album_id=? AND deleted=0", (aid,)).fetchone()["c"]
    for it in items:
        path = nv(it.get("path") if isinstance(it, dict) else it)
        caption = it.get("caption") if isinstance(it, dict) else ""
        caption = "" if caption is None else str(caption)
        if not path or not re.match(r"^uploads/world/[A-Za-z0-9_\-]+\.[a-zA-Z]+$", path):
            rejected.append({"path": path, "reason": "路径不符合本模块上传目录约束"})
            continue    # 仅接受本模块上传目录内的合法路径，杜绝任意路径写入
        if path.rsplit(".", 1)[-1].lower() not in ALLOWED_EXT:
            rejected.append({"path": path, "reason": "仅支持 jpg / jpeg / png / webp 格式"})
            continue
        if not os.path.isfile(os.path.join(BASE_DIR, "static", path.replace("/", os.sep))):
            rejected.append({"path": path, "reason": "文件不存在（挂载悬空引用）"})
            continue
        if len(caption) > WORLD_CAPTION_MAX:
            rejected.append({"path": path, "reason": "标注超长（最多 %d 字）" % WORLD_CAPTION_MAX})
            continue
        if cur_count + len(legal) >= MAX_ALBUM_IMGS:
            rejected.append({"path": path, "reason": "该图集图片已达上限（%d 张）" % MAX_ALBUM_IMGS})
            continue
        legal.append((path, caption))
    if not legal and not rejected:
        return fail("没有有效的图片路径，未添加任何图片")
    added = len(legal)

    def _do(d):
        for i, (path, caption) in enumerate(legal):
            d.execute(
                "INSERT INTO world_images(world_id, album_id, path, caption, sort_order) VALUES(?,?,?,?,?)",
                (alb["world_id"], aid, path, caption, base + i))

    run_tx(_do)
    if added:
        make_snapshot("world", alb["world_id"])
    if rejected:
        return ok({"added": added, "rejected": rejected},
                  msg="已添加 %d 张图片，%d 张因无效被拒绝" % (added, len(rejected)))
    return ok({"added": added, "rejected": []}, msg="已添加 %d 张图片" % added)


@bp.route("/api/world/images/<int:iid>", methods=["PUT", "DELETE"])
@require_edit
def api_world_image(iid):
    db = get_db()
    row = db.execute("SELECT * FROM world_images WHERE id=? AND deleted=0", (iid,)).fetchone()
    if not row:
        return fail("图片不存在", 404)
    if request.method == "DELETE":
        # 软删纳入事务（内联等价 UPDATE，替代自带 commit 的 soft_delete_row）
        def _do(d):
            d.execute("UPDATE world_images SET deleted=1, deleted_at=? WHERE id=? AND deleted=0",
                      (now_str(), iid))
        run_tx(_do)
        make_snapshot("world", row["world_id"])
        return ok(msg="图片已移入回收站")
    b = load_json()
    caption = b.get("caption")
    if caption is None:
        return fail("缺少标注内容")
    caption = str(caption)
    if len(caption) > WORLD_CAPTION_MAX:
        return fail("图片标注最多 %d 字（当前 %d 字）" % (WORLD_CAPTION_MAX, len(caption)))

    def _do(d):
        d.execute("UPDATE world_images SET caption=? WHERE id=?", (caption, iid))

    run_tx(_do)
    make_snapshot("world", row["world_id"])
    return ok(msg="标注已保存")


@bp.route("/api/world/reorder", methods=["PUT"])
@require_edit
def api_world_reorder():
    """条目列表拖拽排序：按传入顺序批量更新 sort_order（置顶优先的逻辑在读取端不变）"""
    b = load_json()
    ids = []
    for x in (b.get("ids") or []):
        try:
            ids.append(int(x))
        except (TypeError, ValueError):
            pass
    if not ids or len(ids) != len(set(ids)):
        return fail("排序参数无效")
    db = get_db()

    def _do(d):
        for i, wid in enumerate(ids):
            d.execute("UPDATE world_entries SET sort_order=?, updated_at=? WHERE id=? AND deleted=0",
                      (i, now_str(), wid))
    run_tx(_do)
    add_log("update", "world", 0, "调整世界观条目展示顺序")
    return ok(msg="条目排序已保存")


@bp.route("/api/world/stats")
def api_world_stats():
    """世界观模块统计（页面顶部统计条）：条目数/总字数/图片数/关联角色数 + 最近编辑"""
    db = get_db()
    n_entries = db.execute("SELECT COUNT(*) c FROM world_entries WHERE deleted=0").fetchone()["c"]
    n_chars_txt = db.execute(
        "SELECT COALESCE(SUM(LENGTH(IFNULL(content,''))),0) c FROM world_entries WHERE deleted=0").fetchone()["c"]
    n_imgs = db.execute("SELECT COUNT(*) c FROM world_images WHERE deleted=0").fetchone()["c"]
    n_albums = db.execute("SELECT COUNT(*) c FROM world_albums WHERE deleted=0").fetchone()["c"]
    n_linked = db.execute(
        "SELECT COUNT(DISTINCT character_id) c FROM world_chars"
        " WHERE character_id IN (SELECT id FROM characters WHERE deleted=0)").fetchone()["c"]
    recent = [dict(r) for r in db.execute(
        "SELECT o.created_at, o.op_type, o.target_id, o.summary AS detail FROM op_logs o "
        "WHERE o.target_type='world' AND o.op_type IN ('create','update') "
        "ORDER BY o.id DESC LIMIT 5").fetchall()]
    return ok({
        "entries": n_entries, "chars_total": n_chars_txt,
        "images": n_imgs, "albums": n_albums, "linked_chars": n_linked,
        "recent": recent,
    })


@bp.route("/api/world/<int:wid>/collections")
def api_world_collections(wid):
    """世界观详情【关联的故事合集】：列出绑定了该条资料的全部合集（名称+章节数）"""
    db = get_db()
    if not db.execute(
            "SELECT 1 FROM world_entries WHERE id=? AND deleted=0", (wid,)).fetchone():
        return fail("资料条目不存在", 404)
    rows = db.execute(
        "SELECT col.id, col.name, col.intro, "
        "       (SELECT COUNT(*) FROM chapters ch WHERE ch.collection_id=col.id AND ch.deleted=0) AS chapter_count "
        "FROM collections col JOIN collection_worlds cw ON cw.collection_id = col.id "
        "WHERE cw.world_id=? AND col.deleted=0 ORDER BY col.sort_order, col.id", (wid,)).fetchall()
    return ok([dict(r) for r in rows])


@bp.route("/api/world/<int:wid>/collections", methods=["PUT"])
@require_edit
def api_world_collections_set(wid):
    """编辑资料条目弹窗【绑定合集故事】：世界观侧整体替换绑定的合集。

    collection_ids 缺省/None 时不动现有绑定；传列表时全量替换
    （自动过滤不存在/已删除的合集）。解绑仅清除索引行，合集本体不受影响。
    """
    db = get_db()
    if not db.execute(
            "SELECT 1 FROM world_entries WHERE id=? AND deleted=0", (wid,)).fetchone():
        return fail("资料条目不存在", 404)
    ids = (load_json() or {}).get("collection_ids")
    if ids is not None and not isinstance(ids, list):
        return fail("collection_ids 必须为合集 ID 数组")
    run_tx(lambda d: _set_world_cols(d, wid, ids))
    add_log("update", "world", wid, "更新资料条目绑定的合集故事")
    return ok(msg="合集绑定已更新")


@bp.route("/api/world/<int:wid>/versions")
def api_world_versions(wid):
    if not get_db().execute(
            "SELECT 1 FROM world_entries WHERE id=? AND deleted=0", (wid,)).fetchone():
        return fail("资料条目不存在", 404)
    return ok(list_snapshots("world", wid))


@bp.route("/api/world/refs-overview")
def api_world_refs_overview():
    """引用总览（W-O1）：一次扫描全部条目，返回每条目的
    · refs_entries：[[条目标题]] 引用清单（broken=断链：无同名条目）
    · mentions：@提及的有效角色
    · backrefs：被哪些条目引用
    取代客户端 O(n²) includes 扫描；浏览模式可用。"""
    db = get_db()
    entries = db.execute("SELECT id, title, content FROM world_entries WHERE deleted=0").fetchall()
    title_set = {(r["title"] or "").strip() for r in entries}
    char_ids = {r["name"]: r["id"] for r in db.execute(
        "SELECT id, name FROM characters WHERE deleted=0").fetchall()}
    parsed = []
    for r in entries:
        titles, ats = _parse_entry_refs(r["content"])
        parsed.append((r, titles, ats))
    overview = []
    for r, titles, ats in parsed:
        t = (r["title"] or "").strip()
        back = [{"id": pr["id"], "title": (pr["title"] or "未命名资料")}
                for pr, pt, _ in parsed
                if pr["id"] != r["id"] and t and t in pt]
        overview.append({
            "id": r["id"], "title": r["title"] or "未命名资料",
            "refs_entries": [{"title": tt, "broken": tt not in title_set}
                             for tt in dict.fromkeys(titles)],
            "mentions": [{"id": char_ids[a], "name": a} for a in ats if a in char_ids],
            "backrefs": back,
        })
    return ok({"overview": overview})


@bp.route("/api/world/consistency", methods=["POST"])
@require_edit
def api_world_consistency():
    """设定一致性检查（W-O2）：一键体检全部条目，按严重度返回 错误/警告 两组。
    ① [[断链]]（错误）② @提及不存在/已删除角色（错误）③ 重复条目标题（警告）
    ④ [img] 引用文件缺失（错误）⑤ 空正文条目（警告）"""
    db = get_db()
    entries = db.execute("SELECT id, title, content FROM world_entries WHERE deleted=0").fetchall()
    title_count = {}
    for r in entries:
        t = (r["title"] or "").strip()
        if t:
            title_count[t] = title_count.get(t, 0) + 1
    alive_names = {r["name"] for r in db.execute(
        "SELECT name FROM characters WHERE deleted=0").fetchall()}
    errors, warnings = [], []

    def add(bucket, etype, entry, detail):
        bucket.append({"type": etype, "entry_id": entry["id"] if entry else None,
                       "entry": (entry["title"] if entry else "") or "未命名资料",
                       "detail": detail})

    for r in entries:
        content = r["content"] or ""
        titles, ats = _parse_entry_refs(content)
        for t in dict.fromkeys(titles):
            if t not in title_count:
                add(errors, "断链", r, "[[%s]] 未匹配到任何条目（可能已被改名或删除）" % t)
        for a in ats:
            if a not in alive_names:
                add(errors, "提及失效", r, "@%s 不存在或已删除" % a)
        if not content.strip():
            add(warnings, "空正文", r, "条目暂无正文内容")
    for t, n in sorted(title_count.items()):
        if n > 1:
            add(warnings, "重复标题", None, "有 %d 个条目都叫「%s」；[[]] 引用将无法区分" % (n, t))
    for r in entries:
        for p in _IMG_PATH_RE.findall(r["content"] or ""):
            if not os.path.isfile(os.path.join(BASE_DIR, "static", p.replace("/", os.sep))):
                add(errors, "插图缺失", r, "[img]%s[/img] 的文件在 uploads 中不存在" % p)
    # ⑥ 图集图片文件缺失（G1）：复用「插图缺失」类型与前端渲染，detail 文案区分来源；
    #    一次取全部未删图集图片路径，按 world_id 关联归属条目
    entry_by_id = {r["id"]: r for r in entries}
    for r in db.execute("SELECT world_id, path FROM world_images WHERE deleted=0").fetchall():
        p = r["path"] or ""
        if p and not os.path.isfile(os.path.join(BASE_DIR, "static", p.replace("/", os.sep))):
            add(errors, "插图缺失", entry_by_id.get(r["world_id"]),
                "图集图片 %s 的文件在 uploads 中不存在" % p)
    return ok({"errors": errors, "warnings": warnings,
               "checked": len(entries),
               "labels": {"断链": "① [[断链]]", "提及失效": "② @提及失效", "重复标题": "③ 重复标题",
                          "插图缺失": "④ 插图文件缺失", "空正文": "⑤ 空正文条目"}})


