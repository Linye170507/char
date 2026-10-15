# -*- coding: utf-8 -*-
"""
routes/characters.py —— 角色档案（CRUD / 状态 / 图集 / 上传 / 标签 / 分组 / 角色包 / 完成度）路由层（Blueprint）。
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

bp = Blueprint("characters", __name__)

@bp.route("/api/characters", methods=["GET", "POST"])
@require_edit
def api_characters():
    db = get_db()
    if request.method == "GET":
        sql, args = "SELECT * FROM characters WHERE deleted=0", []
        # 搜索：关键词匹配 名称 / 默认状态简介 / 默认状态故事
        # W4 修复（2026-10-10）：LIKE 关键词统一转义（防 %/_ 通配符语义泄漏），与全局搜索口径一致
        q = nv(request.args.get("search"))
        if q:
            like = f"%{_like_escape(q)}%"
            sql += (" AND (name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM character_states st"
                    " WHERE st.character_id=characters.id AND st.is_default=1"
                    " AND (IFNULL(st.intro,'') LIKE ? ESCAPE '\\' OR IFNULL(st.story,'') LIKE ? ESCAPE '\\')))")
            args += [like, like, like]
        # 标签筛选（按默认状态数据；同类多个标签取并集，与其他条件叠加）
        tags = [x for x in (request.args.get("tags") or "").split(",") if x.strip().isdigit()]
        if tags:
            # 口径：任一状态命中即入池（与故事分组/合集的「任一状态」口径一致）
            sql += (" AND id IN (SELECT ct.character_id FROM character_tags ct"
                    " JOIN character_states st ON st.id=ct.state_id AND st.character_id=ct.character_id"
                    " WHERE ct.tag_id IN (%s))") % ",".join("?" * len(tags))
            args += [int(x) for x in tags]
        # 状态筛选（按默认状态的生存状态标记）
        status = request.args.get("status")
        if status and status in STATUS_LIST:
            sql += " AND id IN (SELECT character_id FROM character_states WHERE is_default=1 AND status=?)"
            args.append(status)
        # 世界观筛选（角色级绑定：角色可同时属于多个世界观）
        worlds = [x for x in (request.args.get("worlds") or "").split(",") if x.strip().isdigit()]
        if worlds:
            sql += (" AND id IN (SELECT wc.character_id FROM world_chars wc"
                    " WHERE wc.world_id IN (%s)"
                    "   AND wc.world_id IN (SELECT id FROM world_entries WHERE deleted=0))") \
                % ",".join("?" * len(worlds))
            args += [int(x) for x in worlds]
        # 故事合集筛选（状态级绑定：角色任一状态绑定该合集即命中）
        collections = [x for x in (request.args.get("collections") or "").split(",") if x.strip().isdigit()]
        if collections:
            sql += (" AND id IN (SELECT cc.character_id FROM collection_characters cc"
                    " WHERE cc.collection_id IN (%s))") % ",".join("?" * len(collections))
            args += [int(x) for x in collections]
        # 星标筛选（与其他条件叠加；须在 ORDER BY 拼接之前追加）
        if (request.args.get("starred") or "") in ("1", "true"):
            sql += " AND starred=1"
        # 分组筛选（口径：任一状态命中即入池，与标签口径一致）
        groups = [x for x in (request.args.get("groups") or "").split(",") if x.strip().isdigit()]
        if groups:
            sql += (" AND id IN (SELECT cg.character_id FROM character_groups cg"
                    " JOIN character_states st ON st.id=cg.state_id AND st.character_id=cg.character_id"
                    " WHERE cg.group_id IN (%s))") % ",".join("?" * len(groups))
            args += [int(x) for x in groups]
            # 分组内按组内独立排序优先（cg.sort_order，拖拽所得），无冲突时回退置顶/全局序
            sql += (" ORDER BY (SELECT MIN(cg.sort_order) FROM character_groups cg"
                    " JOIN character_states st ON st.id=cg.state_id AND st.character_id=characters.id AND st.is_default=1"
                    " WHERE cg.character_id = characters.id AND cg.group_id IN (%s)) ASC,"
                    " pinned DESC, COALESCE(sort_order,0) ASC, id ASC") % ",".join("?" * len(groups))
            args += [int(x) for x in groups]
        else:
            sql += " ORDER BY pinned DESC, COALESCE(sort_order,0) ASC, id ASC"
        rows = db.execute(sql, args).fetchall()
        return ok(char_summaries_batch(rows))   # 批量聚合（替代逐角色 ~7 查询的 N+1）

    # ---- 新建角色档案 ----
    b = load_json()
    raw_name = b.get("name")
    name = validate_char_name(raw_name)
    if not name:
        return fail("角色名称最多 %d 个字" % MAX_CHAR_NAME_LEN
                    if isinstance(raw_name, str) and len(raw_name.strip()) > MAX_CHAR_NAME_LEN
                    else "角色名称为必填项")
    # 角色名唯一性：与未删除的现有档案重名即拒绝（DB 层唯一索引为最终兜底）
    clash = db.execute(
        "SELECT id FROM characters WHERE name=? AND deleted=0", (name,)).fetchone()
    if clash:
        return fail("角色名称「%s」已被现有档案占用（#%s），请换一个名称，"
                    "例如加代号、编号或状态词来区分" % (name, clash["id"]))

    branch_changed = []

    # 多状态创建（可选）：states=[{name, is_default, intro, status, tags, groups, attrs,
    # story_branches, albums, affections, cover, images}, ...]，按传入顺序建状态；
    # 不传或为空时按单默认状态创建（旧行为不变）。默认状态可改名，is_default 落在第一个标记项。
    states_in = b.get("states")
    multi = isinstance(states_in, list) and any(isinstance(s, dict) for s in states_in)
    if multi:
        if len(states_in) > MAX_STATES:
            return fail("单个角色最多 %d 套状态" % MAX_STATES)
        # S3：各状态携带的故事分支标题/正文长度预校验（事务外 400）
        for s in states_in:
            if isinstance(s, dict):
                err = branches_len_error(s.get("story_branches"))
                if err:
                    return fail(err)
        seen_names = set()
        for s in states_in:
            if not isinstance(s, dict):
                continue
            raw_nm = (s.get("name") or "").strip()
            if raw_nm:
                nm = validate_state_name(raw_nm)
                if nm is None:
                    return fail("状态名称「%s」最多 %d 个字" % (raw_nm[:30], MAX_STATE_NAME_LEN))
            else:
                nm = "默认状态"
            if nm in seen_names:
                return fail("状态名称「%s」重复，请修改后重试" % nm)
            seen_names.add(nm)

    def _create(db):
        ts = now_str()
        cur = db.execute(
            "INSERT INTO characters(name, pinned, sort_order, archive_no, created_at, updated_at) VALUES(?,?,?,?,?,?)",
            (name, 1 if b.get("pinned") else 0, int(b.get("sort_order") or 0),
             parse_archive_no(b.get("archive_no")), ts, ts))
        cid = cur.lastrowid
        # 角色级世界观绑定（新建即写入；不依赖状态）
        _set_char_worlds(db, cid, b.get("world_ids"))
        sids = []

        def _mk_state(st_name, is_def, intro, story, cover, st_status, sort_i):
            cur2 = db.execute(
                "INSERT INTO character_states(character_id, name, is_default, intro, story, cover, status, "
                "sort_order, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (cid, st_name, is_def, intro, story, cover, st_status, sort_i, ts, ts))
            return cur2.lastrowid

        def _fill_state(sid_, s):
            replace_links(cid, s.get("tags"), s.get("groups"), s.get("attrs"), sid_)
            # 每状态可携带初始人际关系（单向好感度：目标角色、好感度 -100~100 等）
            replace_affections(cid, s.get("affections"), sid_)
            # 每状态可携带初始人际关系分组展示顺序（字符串数组；空/缺省=默认序）
            if isinstance(s.get("aff_group_order"), list):
                order = [str(x)[:60] for x in s["aff_group_order"] if isinstance(x, str) and x.strip()][:64]
                db.execute("UPDATE character_states SET aff_group_order=? WHERE id=?",
                           (json.dumps(order, ensure_ascii=False) if order else None, sid_))
            # 每状态可携带初始故事合集绑定（含出场身份 role_tag）
            if s.get("collections") is not None:
                _set_char_collections(db, cid, sid_, s.get("collections"))
            # 每状态可携带初始故事分支（多分支：标题 + 正文，可拖拽排序）
            branch_changed.extend(replace_branches(cid, s.get("story_branches"), sid_))
            # 每状态可携带子图集与图片（多子图集架构；旧扁平 images 自动归入「默认图集」）
            if isinstance(s.get("albums"), list) and s["albums"]:
                replace_albums(cid, s["albums"], sid_)
            elif s.get("images"):
                replace_albums(cid, [{"name": "默认图集", "images": s.get("images")}], sid_)

        if not multi:
            # 单默认状态（原始行为：intro/story/cover/status 归属于默认状态）
            sid = _mk_state("默认状态", 1, nv(b.get("intro")), nv(b.get("story")), nv(b.get("cover")),
                            valid_status(b.get("status"), "alive"), 0)
            sids.append(sid)
            _fill_state(sid, b)
            return cid, sid, sids

        # 多状态：is_default 落在第一个标记项（无标记则第一个状态为默认）
        norm = [s for s in states_in if isinstance(s, dict)]
        def_i = 0
        for i, s in enumerate(norm):
            if s.get("is_default"):
                def_i = i
                break
        for i, s in enumerate(norm):
            nm = nv(s.get("name")) or ("默认状态" if i == def_i else "状态%d" % (i + 1))
            sid = _mk_state(nm, 1 if i == def_i else 0, nv(s.get("intro")), nv(s.get("story")),
                            nv(s.get("cover")),
                            valid_status(s.get("status"), "alive"), i)
            sids.append(sid)
            _fill_state(sid, s)
            # 封面兜底：状态未指定封面时取该状态第一张图
            if not nv(s.get("cover")):
                row = db.execute(
                    "SELECT path FROM character_images WHERE character_id=? AND state_id=? "
                    "AND deleted=0 AND path IS NOT NULL ORDER BY id LIMIT 1", (cid, sid)).fetchone()
                if row and row["path"]:
                    db.execute("UPDATE character_states SET cover=? WHERE id=?", (row["path"], sid))
        return cid, sids[def_i], sids

    try:
        cid, sid, sids = run_tx(_create)
    except ValueError as e:
        return fail(str(e))
    except sqlite3.IntegrityError:
        return fail("保存失败：数据冲突，请重试")
    for s_id in sids:
        make_snapshot("character", cid, state_id=s_id)   # 新建即留存 v1 快照（每个状态）
    for bid in branch_changed:
        make_snapshot("branch", bid)  # 各分支独立版本快照
    add_log("create", "character", cid, "新建角色「%s」" % name)
    return ok({"id": cid}, msg="角色档案已创建")


@bp.route("/api/characters/count", methods=["GET"])
def api_characters_count():
    """系统内角色档案总量（不受前端筛选影响，供画廊提示条展示）"""
    n = get_db().execute("SELECT COUNT(*) AS n FROM characters WHERE deleted=0").fetchone()["n"]
    return ok({"total": n})


@bp.route("/api/characters/<int:cid>", methods=["GET", "PUT", "DELETE"])
@require_edit
def api_character(cid):
    db = get_db()
    # 正常档案接口只操作未删除记录（回收站中的档案须走 /api/recycle）
    row = db.execute("SELECT * FROM characters WHERE id = ? AND deleted=0", (cid,)).fetchone()

    if request.method == "GET":
        if not row:
            return fail("角色不存在", 404)
        sid = _resolve_state_id(cid, request.args.get("state"))
        # 打开详情即记录一次浏览（最近访问档案）
        db.execute("INSERT INTO visit_logs(character_id, visited_at) VALUES(?,?)", (cid, now_str()))
        db.commit()
        return ok(char_full(row, sid))

    if request.method == "PUT":
        if not row:
            return fail("角色不存在", 404)
        b = load_json()
        raw_name = b.get("name", row["name"])
        name = validate_char_name(raw_name)
        if not name:
            return fail("角色名称最多 %d 个字" % MAX_CHAR_NAME_LEN
                        if isinstance(raw_name, str) and len(raw_name.strip()) > MAX_CHAR_NAME_LEN
                        else "角色名称为必填项")
        # 角色名唯一性：改名与其他档案重名即拒绝（排除自身；名称未变时自然通过）
        clash = db.execute(
            "SELECT id FROM characters WHERE name=? AND deleted=0 AND id<>?",
            (name, cid)).fetchone()
        if clash:
            return fail("角色名称「%s」已被现有档案占用（#%s），请换一个名称后再保存"
                        % (name, clash["id"]))
        sid = _resolve_state_id(cid, b.get("state_id"))

        # S3：分支标题/正文长度预校验（事务外 400；事务内截断兜底见 replace_branches）
        err = branches_len_error(b.get("story_branches"))
        if err:
            return fail(err)

        branch_changed = []

        def _update(db):
            st = db.execute(
                "SELECT * FROM character_states WHERE id=?", (sid,)).fetchone()
            db.execute(
                "UPDATE characters SET name=?, pinned=?, archive_no=?, updated_at=? WHERE id=?",
                (name, 1 if b.get("pinned") else 0, parse_archive_no(b.get("archive_no")), now_str(), cid))
            new_intro = nv(b.get("intro", st["intro"])) if st else nv(b.get("intro"))
            new_story = nv(b.get("story", st["story"])) if st else nv(b.get("story"))
            new_cover = nv(b.get("cover", st["cover"])) if st else nv(b.get("cover"))
            new_status = valid_status(b.get("status"), ((st["status"] or "unknown") if st else "unknown"))
            db.execute(
                "UPDATE character_states SET intro=?, story=?, cover=?, status=?, updated_at=? WHERE id=?",
                (new_intro, new_story, new_cover, new_status, now_str(), sid))
            # 遗留镜像列同步：characters.intro/story/cover/status 仅镜像「默认状态」，
            # 供清空数据的图片收集与旧库回填使用（与「设为封面」接口的同步口径一致）
            if st is None or st["is_default"]:
                db.execute(
                    "UPDATE characters SET intro=?, story=?, cover=?, status=? WHERE id=?",
                    (new_intro, new_story, new_cover, new_status, cid))
            replace_links(cid, b.get("tags"), b.get("groups"), b.get("attrs"), sid)
            replace_affections(cid, b.get("affections"), sid)
            # 人际关系分组展示顺序（字符串数组全量替换；空数组=清除自定义序回退默认）
            if isinstance(b.get("aff_group_order"), list):
                order = [str(x)[:60] for x in b["aff_group_order"] if isinstance(x, str) and x.strip()][:64]
                db.execute("UPDATE character_states SET aff_group_order=? WHERE id=?",
                           (json.dumps(order, ensure_ascii=False) if order else None, sid))
            # 绑定索引：世界观为角色级；故事合集为状态级（含出场身份 role_tag）
            if b.get("world_ids") is not None:
                _set_char_worlds(db, cid, b.get("world_ids"))
            if b.get("collections") is not None:
                _set_char_collections(db, cid, sid, b.get("collections"))
            # 故事分支：整体替换（ID 稳定的增量更新，变化的分支生成独立版本快照）
            branch_changed.extend(replace_branches(cid, b.get("story_branches"), sid))
            # 子图集与图集图片：整体替换（多子图集；未出现的条目软删入图集回收站）
            if isinstance(b.get("albums"), list):
                replace_albums(cid, b.get("albums"), sid)
            elif b.get("images") is not None:
                replace_albums(cid, [{"name": "默认图集", "images": b.get("images")}], sid)

        try:
            run_tx(_update)
        except ValueError as e:
            return fail(str(e))
        except sqlite3.Error:
            return fail("保存失败：请稍后重试")
        make_snapshot("character", cid, state_id=sid)   # 每次保存自动留存版本快照（该状态）
        for bid in branch_changed:
            make_snapshot("branch", bid)  # 各分支独立版本快照
        add_log("update", "character", cid, "修改角色「%s」" % name)
        return ok({"id": cid}, msg="角色档案已保存")

    # ---- 删除：软删除移入回收站（数据保留，可在回收站恢复）----
    if not row:
        return fail("角色不存在", 404)
    soft_delete_character(cid)
    add_log("delete", "character", cid, "删除角色「%s」（已移入回收站）" % row["name"])
    return ok(msg="角色档案已移入回收站，可在回收站恢复")


@bp.route("/api/characters/<int:cid>/states", methods=["GET", "POST"])
@require_edit
def api_char_states(cid):
    """角色状态列表 / 新增状态（首个状态自动成为默认状态）"""
    db = get_db()
    row = db.execute("SELECT * FROM characters WHERE id=? AND deleted=0", (cid,)).fetchone()
    if not row:
        return fail("角色不存在", 404)
    if request.method == "GET":
        return ok(_state_list(cid))
    b = load_json()
    name = validate_state_name(b.get("name"))
    if not name:
        return fail("状态名称为必填项且最多 %d 个字" % MAX_STATE_NAME_LEN)
    if db.execute("SELECT 1 FROM character_states WHERE character_id=? AND name=?",
                  (cid, name)).fetchone():
        return fail("该角色已存在同名状态")
    cnt = db.execute(
        "SELECT COUNT(*) c FROM character_states WHERE character_id=?", (cid,)).fetchone()["c"]
    if cnt >= MAX_STATES:
        return fail("单个角色最多 %d 套状态" % MAX_STATES)
    ts = now_str()
    has_default = db.execute(
        "SELECT 1 FROM character_states WHERE character_id=? AND is_default=1",
        (cid,)).fetchone()
    cur = db.execute(
        "INSERT INTO character_states(character_id, name, is_default, intro, story, cover, status, "
        "sort_order, created_at, updated_at) VALUES(?,?,?,NULL,NULL,NULL,'alive',?,?,?)",
        (cid, name, 0 if has_default else 1, cnt, ts, ts))
    db.commit()
    sid = cur.lastrowid
    add_log("create", "character", cid, "角色「%s」新增状态「%s」" % (row["name"], name))
    return ok({"id": sid, "is_default": 0 if has_default else 1}, msg="状态已创建")


@bp.route("/api/characters/<int:cid>/states/<int:sid>/copy", methods=["POST"])
@require_edit
def api_char_state_copy(cid, sid):
    """复制状态：以现有状态为模板深拷贝全部附属数据（含标签/分组/属性/故事分支/图集/关系/好感/合集绑定）"""
    db = get_db()
    if not db.execute("SELECT 1 FROM characters WHERE id=? AND deleted=0", (cid,)).fetchone():
        return fail("角色不存在", 404)
    src = db.execute(
        "SELECT * FROM character_states WHERE id=? AND character_id=?", (sid, cid)).fetchone()
    if not src:
        return fail("状态不存在", 404)
    b = load_json() or {}
    name = norm_name(b.get("name")) or (src["name"] + "（副本）")
    if db.execute("SELECT 1 FROM character_states WHERE character_id=? AND name=?",
                  (cid, name)).fetchone():
        return fail("该角色已存在同名状态")
    cnt = db.execute(
        "SELECT COUNT(*) c FROM character_states WHERE character_id=?", (cid,)).fetchone()["c"]
    if cnt >= MAX_STATES:
        return fail("单个角色最多 %d 套状态" % MAX_STATES)
    ts = now_str()

    def _do(xdb):
        cur = xdb.execute(
            "INSERT INTO character_states(character_id, name, is_default, intro, story, cover, status, "
            "sort_order, created_at, updated_at, aff_group_order) VALUES(?,?,0,?,?,?,?,?,?,?,?)",
            (cid, name, src["intro"], src["story"], src["cover"], src["status"] or "alive",
             cnt, ts, ts, src["aff_group_order"]))
        nid = cur.lastrowid
        # 深拷贝全部附属行（图片只复制引用路径，不复制磁盘文件）
        xdb.execute(
            "INSERT INTO character_attrs(character_id, state_id, attr_key, attr_value, sort_order) "
            "SELECT character_id, ?, attr_key, attr_value, sort_order FROM character_attrs "
            "WHERE character_id=? AND state_id=?", (nid, cid, sid))
        xdb.execute(
            "INSERT INTO character_tags(character_id, state_id, tag_id, disp_order) "
            "SELECT character_id, ?, tag_id, disp_order FROM character_tags "
            "WHERE character_id=? AND state_id=?", (nid, cid, sid))
        xdb.execute(
            "INSERT INTO character_groups(character_id, state_id, group_id, sort_order, disp_order) "
            "SELECT character_id, ?, group_id, sort_order, disp_order FROM character_groups "
            "WHERE character_id=? AND state_id=?", (nid, cid, sid))
        xdb.execute(
            "INSERT INTO story_branches(character_id, state_id, title, content, sort_order, created_at, updated_at) "
            "SELECT character_id, ?, title, content, sort_order, created_at, updated_at "
            "FROM story_branches WHERE character_id=? AND state_id=?", (nid, cid, sid))
        # 子图集 + 图内图片（按图集归属重挂）
        al_map = {}
        for a in xdb.execute(
                "SELECT * FROM character_albums WHERE character_id=? AND state_id=? ORDER BY id",
                (cid, sid)).fetchall():
            cur2 = xdb.execute(
                "INSERT INTO character_albums(character_id, state_id, name, note, sort_order, "
                "created_at, updated_at, deleted, deleted_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (cid, nid, a["name"], a["note"], a["sort_order"], a["created_at"] or ts,
                 a["updated_at"] or ts, a["deleted"], a["deleted_at"]))
            al_map[a["id"]] = cur2.lastrowid
            xdb.execute(
                "INSERT INTO character_images(character_id, state_id, path, caption, sort_order, album_id, deleted, deleted_at) "
                "SELECT character_id, ?, path, caption, sort_order, ?, deleted, deleted_at "
                "FROM character_images WHERE album_id=?", (nid, al_map[a["id"]], a["id"]))
        # 未归属子图集的图片（album_id IS NULL）
        xdb.execute(
            "INSERT INTO character_images(character_id, state_id, path, caption, sort_order, album_id, deleted, deleted_at) "
            "SELECT character_id, ?, path, caption, sort_order, NULL, deleted, deleted_at "
            "FROM character_images WHERE character_id=? AND state_id=? AND album_id IS NULL",
            (nid, cid, sid))
        # 关系 / 好感度（from 端所属状态；to_state_id 指向目标角色状态，与状态无关可原样保留）
        xdb.execute(
            "INSERT INTO relations(from_id, to_id, state_id, to_state_id, description, bidirectional, color, created_at, deleted, deleted_at) "
            "SELECT from_id, to_id, ?, to_state_id, description, bidirectional, color, created_at, deleted, deleted_at "
            "FROM relations WHERE from_id=? AND state_id=?", (nid, cid, sid))
        xdb.execute(
            "INSERT INTO affections(from_id, to_id, state_id, to_state_id, value, note, rel_group, sort_order, created_at) "
            "SELECT from_id, to_id, ?, to_state_id, value, note, rel_group, sort_order, created_at "
            "FROM affections WHERE from_id=? AND state_id=?", (nid, cid, sid))
        # 合集绑定（角色×状态维度）
        xdb.execute(
            "INSERT INTO collection_characters(collection_id, character_id, state_id, role_tag) "
            "SELECT collection_id, character_id, ?, role_tag "
            "FROM collection_characters WHERE character_id=? AND state_id=?",
            (nid, cid, sid))
        return nid

    nid = run_tx(_do)
    add_log("create", "character", cid,
            "角色「%s」复制状态「%s」→「%s」" % (src["name"], src["name"], name))
    return ok({"id": nid}, msg="状态已复制（副本内容独立，可单独修改）")


@bp.route("/api/characters/<int:cid>/states/<int:sid>", methods=["PUT", "DELETE"])
@require_edit
def api_char_state(cid, sid):
    """修改状态（改名 / 设默认） / 删除状态（默认状态禁止直接删除）"""
    db = get_db()
    row = db.execute("SELECT * FROM characters WHERE id=? AND deleted=0", (cid,)).fetchone()
    if not row:
        return fail("角色不存在", 404)
    st = db.execute(
        "SELECT * FROM character_states WHERE id=? AND character_id=?", (sid, cid)).fetchone()
    if not st:
        return fail("状态不存在", 404)
    if request.method == "DELETE":
        if st["is_default"]:
            return fail("默认状态不可直接删除，请先将其他状态设为默认", 400)
        def _do(xdb):
            # 该状态全部附属行清理（图片磁盘文件保留：其他状态/图集可能引用同一文件）
            xdb.execute("DELETE FROM character_attrs WHERE character_id=? AND state_id=?", (cid, sid))
            xdb.execute("DELETE FROM character_tags WHERE character_id=? AND state_id=?", (cid, sid))
            xdb.execute("DELETE FROM character_groups WHERE character_id=? AND state_id=?", (cid, sid))
            # 分支快照随分支行清理（P2-BUG12：子查询须在分支行删除前执行，口径同 _purge_character）
            xdb.execute(
                "DELETE FROM version_snapshots WHERE target_type='branch' AND target_id IN "
                "(SELECT id FROM story_branches WHERE character_id=? AND state_id=?)", (cid, sid))
            xdb.execute("DELETE FROM story_branches WHERE character_id=? AND state_id=?", (cid, sid))
            xdb.execute("DELETE FROM character_images WHERE album_id IN ("
                        "SELECT id FROM character_albums WHERE character_id=? AND state_id=?)", (cid, sid))
            xdb.execute("DELETE FROM character_images WHERE character_id=? AND state_id=? AND album_id IS NULL",
                        (cid, sid))
            xdb.execute("DELETE FROM character_albums WHERE character_id=? AND state_id=?", (cid, sid))
            xdb.execute("DELETE FROM relations WHERE from_id=? AND state_id=?", (cid, sid))
            xdb.execute("DELETE FROM affections WHERE from_id=? AND state_id=?", (cid, sid))
            # 对端引用清理：他人指向本状态的关系/好感改为「未指定」（0=读取端回退对方默认态），
            # 避免悬空 to_state_id 静默展示错误的目标态
            xdb.execute("UPDATE relations SET to_state_id=0 WHERE to_state_id=?", (sid,))
            xdb.execute("UPDATE affections SET to_state_id=0 WHERE to_state_id=?", (sid,))
            xdb.execute("DELETE FROM collection_characters WHERE character_id=? AND state_id=?", (cid, sid))
            xdb.execute("DELETE FROM version_snapshots WHERE target_type='character' AND target_id=? AND state_id=?",
                        (cid, sid))
            xdb.execute("DELETE FROM character_states WHERE id=?", (sid,))
        run_tx(_do)
        add_log("delete", "character", cid, "角色「%s」删除状态「%s」" % (row["name"], st["name"]))
        return ok(msg="状态已删除（不影响其他状态数据）")
    b = load_json()
    name = validate_state_name(b.get("name", st["name"]))
    if not name:
        return fail("状态名称为必填项且最多 %d 个字" % MAX_STATE_NAME_LEN)
    if db.execute("SELECT 1 FROM character_states WHERE character_id=? AND name=? AND id<>?",
                  (cid, name, sid)).fetchone():
        return fail("该角色已存在同名状态")
    want_default = 1 if b.get("is_default") else 0
    ts = now_str()

    def _do(xdb):
        xdb.execute("UPDATE character_states SET name=?, updated_at=? WHERE id=?", (name, ts, sid))
        if want_default and not st["is_default"]:
            # 设默认：先取消其他状态默认标记，再设置本状态；并同步 characters 遗留列
            xdb.execute("UPDATE character_states SET is_default=0 WHERE character_id=?", (cid,))
            xdb.execute("UPDATE character_states SET is_default=1 WHERE id=?", (sid,))
            cs = xdb.execute(
                "SELECT intro, story, cover, status FROM character_states WHERE id=?", (sid,)).fetchone()
            xdb.execute(
                "UPDATE characters SET intro=?, story=?, cover=?, status=?, updated_at=? WHERE id=?",
                (cs["intro"], cs["story"], cs["cover"], cs["status"] or "unknown", ts, cid))
    run_tx(_do)
    add_log("update", "character", cid, "角色「%s」更新状态「%s」" % (row["name"], name))
    return ok({"id": sid, "is_default": 1 if want_default or st["is_default"] else 0},
              msg="状态已更新")


@bp.route("/api/characters/<int:cid>/affections", methods=["GET"])
def api_character_affections(cid):
    """单角色人际关系：TA 对别人的好感 + 别人对 TA 的好感（反向视图）。
    ?state=<sid> 可选：按指定状态取数（R-O2 状态演变对比用）；缺省=默认状态（原行为不变）。"""
    db = get_db()
    row = db.execute("SELECT id FROM characters WHERE id=?", (cid,)).fetchone()
    if not row:
        return fail("角色不存在", 404)
    sid = _resolve_state_id(cid, request.args.get("state"))
    out_rows, in_rows = affection_rows(cid, sid)
    return ok({"affections": out_rows, "aff_in": in_rows,
               "state_id": sid,
               "bins": affect_bins(), "groups": affect_groups()})


@bp.route("/api/characters/reorder", methods=["POST"])
@require_edit
def api_reorder():
    """首页拖拽排序：按前端传入的完整角色顺序批量更新 sort_order。

    校验口径与 /api/tags/reorder 对齐（S1/S2/M2 修复）：
    · ids 必须是当前全部有效角色（deleted=0）的完整排列 —— 筛选子集一律 409 拒绝，
      杜绝「可见几张就重排几张」静默打乱全局顺序；
    · 重复 / 非法 / 不存在或已删除的 id 一律 400 报错，不再静默丢弃；
    · UPDATE 附加 deleted=0 并做行数校验，防止并发删除造成半写；
    · reset=true 恢复默认顺序（全部归 0，按创建 id 序展示）。
    成功返回 {"order": [...]}（后端权威顺序），前端据此重绘，保证所见即所存。
    """
    b = load_json()
    db = get_db()

    if b.get("reset"):
        run_tx(lambda conn: conn.execute(
            "UPDATE characters SET sort_order=0 WHERE deleted=0"))
        add_log("update", "character", 0, "恢复首页默认排序")
        rows = db.execute(
            "SELECT id FROM characters WHERE deleted=0 ORDER BY id").fetchall()
        return ok({"order": [r["id"] for r in rows]}, msg="已恢复首页默认排序")

    raw = b.get("ids")
    if not isinstance(raw, list) or not raw:
        return fail("排序参数为空")
    if len(raw) != len({str(x) for x in raw}):
        return fail("排序参数含重复角色")

    ids, illegal = [], []
    for x in raw:
        try:
            ids.append(int(str(x).strip()))
        except (TypeError, ValueError):
            illegal.append(x)
    if illegal:
        return fail("排序参数含非法 id（%s）" % ",".join(map(str, illegal[:5])))
    if len(ids) != len(set(ids)):
        return fail("排序参数含重复角色")

    known = {r["id"] for r in db.execute(
        "SELECT id FROM characters WHERE deleted=0").fetchall()}
    unknown = [i for i in ids if i not in known]
    if unknown:
        return fail("排序包含不存在或已删除的角色（id=%s），请刷新页面后重试"
                    % ",".join(map(str, unknown[:5])))
    if len(ids) != len(known):
        return fail("排序需包含全部角色（缺 %d 个）；筛选视图下不支持全局排序"
                    % (len(known) - len(ids)), 409)

    def _do(conn):
        hit = 0
        for i, cid in enumerate(ids):
            hit += conn.execute(
                "UPDATE characters SET sort_order=? WHERE id=? AND deleted=0",
                (i, cid)).rowcount
        return hit

    if run_tx(_do) != len(ids):
        return fail("部分角色在保存前发生变化，请刷新后重试", 409)
    add_log("update", "character", 0, "首页批量排序（共 %d 个角色）" % len(ids))
    return ok({"order": ids}, msg="排序已保存")


@bp.route("/api/characters/<int:cid>/star", methods=["POST"])
@require_edit
def api_char_star(cid):
    """设置 / 取消星标角色（角色级标记；前端筛选面板可只看星标，卡片金框视觉区分）"""
    b = load_json() or {}
    val = 1 if b.get("starred") else 0
    db = get_db()
    cur = db.execute(
        "UPDATE characters SET starred=?, updated_at=? WHERE id=? AND deleted=0",
        (val, now_str(), cid))
    db.commit()
    if not cur.rowcount:
        return fail("角色不存在", 404)
    add_log("update", "character", cid, "设为星标角色" if val else "取消星标角色")
    return ok({"id": cid, "starred": val}, msg="已设为星标角色" if val else "已取消星标")


@bp.route("/api/characters/<int:cid>/cover", methods=["POST"])
@require_edit
def api_set_cover(cid):
    """指定任意一张图集图片作为档案封面立绘（写入指定角色状态，缺省为默认状态）"""
    b = load_json()
    path = nv(b.get("path"))
    if path and not str(path).startswith("uploads/"):
        return fail("无效的图片路径")
    db = get_db()
    row = db.execute(
        "SELECT id FROM characters WHERE id = ? AND deleted=0", (cid,)).fetchone()
    if not row:
        return fail("角色不存在", 404)
    sid = _resolve_state_id(cid, b.get("state_id"))
    db.execute(
        "UPDATE character_states SET cover=?, updated_at=? WHERE id=? AND character_id=?",
        (path, now_str(), sid, cid))
    # 默认状态封面同步 characters 遗留镜像列（旧代码读取兼容）
    dfl = db.execute(
        "SELECT is_default FROM character_states WHERE id=? AND character_id=?",
        (sid, cid)).fetchone()
    if dfl and dfl["is_default"]:
        db.execute("UPDATE characters SET cover=?, updated_at=? WHERE id=?",
                   (path, now_str(), cid))
    else:
        db.execute("UPDATE characters SET updated_at=? WHERE id=?", (now_str(), cid))
    db.commit()
    return ok(msg="封面已更新")


@bp.route("/api/upload", methods=["POST"])
@require_edit
def api_upload():
    """
    图片上传接口（编辑模式）：
      · 后缀白名单校验（拒绝脚本、可执行文件）
      · 文件名安全处理（剔除路径部分、过滤特殊字符，磁盘上统一使用随机名，杜绝路径穿越）
      · Pillow 压缩后仅存压缩版，数据库只保存相对路径
    """
    f = request.files.get("file")
    if not f or not f.filename:
        return fail("未选择文件")
    # ---- 文件名安全处理：仅取纯文件名，拒绝路径穿越特征 ----
    orig = f.filename.replace("\\", "/").rsplit("/", 1)[-1]
    orig = re.sub(r"[\x00-\x1f\x7f]", "", orig).strip()
    if not orig or ".." in orig or orig in (".", "/"):
        return fail("非法文件名")
    if "." not in orig:
        return fail("文件缺少后缀")
    ext = orig.rsplit(".", 1)[-1].lower()
    if ext not in ALLOWED_EXT:
        return fail(f"仅支持图片格式：jpg / jpeg / png / gif / webp（已拒绝：.{ext or '未知'}）")
    sub = request.form.get("sub") or "characters"
    if sub not in ("characters", "world", "groups", "collections"):
        return fail("无效的存储分类")
    # 合集封面专用限制：仅 JPG/PNG/WebP 且单文件不超过 5MB
    if sub == "collections":
        if ext not in {"jpg", "jpeg", "png", "webp"}:
            return fail("合集封面仅支持 jpg / jpeg / png / webp 格式")
        if (f.content_length or 0) > MAX_COVER_UPLOAD:
            return fail("封面图片不能超过 5MB，请压缩后重新上传", 413)

    name = f"{uuid.uuid4().hex}.{ext}"          # 磁盘统一随机命名
    subdir = os.path.join(UPLOAD_DIR, sub)
    os.makedirs(subdir, exist_ok=True)
    tmp = os.path.join(subdir, f".tmp_{name}")
    dst = os.path.join(subdir, name)
    try:
        f.save(tmp)
    except Exception:
        return fail("文件保存失败，可能超出大小限制", 413)
    # 删除压缩用的绝对路径临时文件（delete_files 只接受 uploads/ 相对路径，故此处直接删除）
    def _rm_tmp(path):
        try:
            if os.path.isfile(path):
                os.remove(path)
        except OSError:
            pass

    if not compress_image(tmp, dst, ext):
        _rm_tmp(tmp)
        return fail("文件内容不是有效图片，已拒绝")
    # 合集封面 5MB 上限兜底校验（content_length 缺失时以落盘文件实际大小为准）
    if sub == "collections" and os.path.getsize(dst) > MAX_COVER_UPLOAD:
        _rm_tmp(tmp)
        if os.path.isfile(dst):
            os.remove(dst)
        return fail("封面图片不能超过 5MB，请压缩后重新上传", 413)
    _rm_tmp(tmp)
    rel = f"uploads/{sub}/{name}"

    # 若上传时指定了角色（编辑已有档案），直接挂入图集（可指定子图集 album_id 与状态 state_id）
    img_id = None
    cid = request.form.get("character_id")
    if cid and cid.isdigit():
        cid_i = int(cid)
        row = get_db().execute(
            "SELECT id FROM characters WHERE id = ? AND deleted=0", (cid_i,)).fetchone()
        if row:
            db = get_db()
            # 状态归属：编辑非默认状态时前端必须传 state_id；缺省/非法回退该角色默认状态
            # （此前缺失该字段，多状态编辑时上传的图片落为 state_id=0 孤儿行，保存后产生重复行）
            state_i = _resolve_state_id(cid_i, request.form.get("state_id"))
            album_id = request.form.get("album_id")
            if album_id and album_id.isdigit():
                al = db.execute(
                    "SELECT id FROM character_albums WHERE id=? AND character_id=? AND deleted=0",
                    (int(album_id), cid_i)).fetchone()
                if not al:
                    return fail("指定的子图集不存在")
                album_id = int(album_id)
            else:
                album_id = None

            def _attach(xdb):
                cur = xdb.execute(
                    "INSERT INTO character_images(character_id, state_id, album_id, path, caption, sort_order) "
                    "SELECT ?, ?, ?, ?, ?, COALESCE(MAX(sort_order),-1)+1 FROM character_images "
                    "WHERE character_id=? AND state_id=? AND album_id IS ?",
                    (cid_i, state_i, album_id, rel, nv(request.form.get("caption")),
                     cid_i, state_i, album_id))
                return cur.lastrowid

            # 写入统一走 run_tx（BEGIN IMMEDIATE + 锁冲突自动重试），与其他写路径策略一致
            img_id = run_tx(_attach)
    return ok({"path": rel, "image_id": img_id}, msg="图片已上传并压缩")


@bp.route("/api/images/<int:iid>", methods=["PUT", "DELETE"])
@require_edit
def api_image(iid):
    """图集图片操作：PUT 更新图注文字 / DELETE 删除图片（封面自动回退）"""
    db = get_db()
    row = db.execute("SELECT * FROM character_images WHERE id = ?", (iid,)).fetchone()
    if not row:
        return fail("图片不存在", 404)
    if request.method == "PUT":
        # 图注编辑（允许置空）
        db.execute("UPDATE character_images SET caption=? WHERE id=?",
                   (nv(load_json().get("caption")), iid))
        db.commit()
        return ok(msg="图注已更新")
    cid, path = row["character_id"], row["path"]
    ts = now_str()
    # 删除改为软删除：移入角色图集回收站（磁盘文件保留，可恢复 / 彻底删除）
    db.execute("UPDATE character_images SET deleted=1, deleted_at=? WHERE id=? AND deleted=0", (ts, iid))
    cover = db.execute("SELECT cover FROM characters WHERE id = ?", (cid,)).fetchone()
    if cover and cover["cover"] == path:
        db.execute("UPDATE characters SET cover=? WHERE id=?",
                   (first_album_image(cid), cid))
    # 状态封面回退：被删图片若是角色某套状态的封面，该状态封面回退为其图集首图
    # （此前仅回退角色级遗留 cover 列，多状态下被删图仍残留在 states.cover 上）
    for st in db.execute(
            "SELECT id FROM character_states WHERE character_id=? AND cover=?",
            (cid, path)).fetchall():
        db.execute("UPDATE character_states SET cover=? WHERE id=?",
                   (first_album_image(cid, st["id"]), st["id"]))
    db.commit()
    return ok(msg="图片已移入图集回收站，可在编辑页图集回收站恢复")


@bp.route("/api/characters/<int:cid>/recycle-gallery")
def api_recycle_gallery(cid):
    """角色图集回收站列表（浏览模式可查看，编辑模式可操作）"""
    db = get_db()
    albums = [dict(r) for r in db.execute(
        "SELECT a.id, a.name, a.note, a.deleted_at, "
        "       (SELECT COUNT(*) FROM character_images ci WHERE ci.album_id=a.id AND ci.deleted=1) AS img_count "
        "FROM character_albums a WHERE a.character_id=? AND a.deleted=1 "
        "ORDER BY a.deleted_at DESC, a.id DESC", (cid,)).fetchall()]
    images = [dict(r) for r in db.execute(
        "SELECT id, path, caption, album_id, deleted_at FROM character_images "
        "WHERE character_id=? AND deleted=1 ORDER BY deleted_at DESC, id DESC", (cid,)).fetchall()]
    return ok({"albums": albums, "images": images})


@bp.route("/api/characters/<int:cid>/recycle-gallery/restore", methods=["POST"])
@require_edit
def api_recycle_gallery_restore(cid):
    """恢复图集回收站中的子图集 / 图片（恢复子图集时其名下软删图片一并恢复）"""
    b = load_json()
    album_ids = [int(x) for x in (b.get("album_ids") or []) if str(x).isdigit()]
    image_ids = [int(x) for x in (b.get("image_ids") or []) if str(x).isdigit()]
    db = get_db()
    for aid in album_ids:
        db.execute(
            "UPDATE character_albums SET deleted=0, deleted_at=NULL "
            "WHERE id=? AND character_id=? AND deleted=1", (aid, cid))
        db.execute("UPDATE character_images SET deleted=0, deleted_at=NULL WHERE album_id=? AND deleted=1",
                   (aid,))
    for iid in image_ids:
        db.execute(
            "UPDATE character_images SET deleted=0, deleted_at=NULL "
            "WHERE id=? AND character_id=? AND deleted=1", (iid, cid))
    db.commit()
    return ok(msg="已恢复图集回收站内容")


@bp.route("/api/characters/<int:cid>/recycle-gallery/purge", methods=["POST"])
@require_edit
def api_recycle_gallery_purge(cid):
    """彻底删除图集回收站中的子图集 / 图片（连带清理磁盘文件；若清掉封面则回退首图集首图）"""
    b = load_json()
    album_ids = [int(x) for x in (b.get("album_ids") or []) if str(x).isdigit()]
    image_ids = [int(x) for x in (b.get("image_ids") or []) if str(x).isdigit()]
    db = get_db()
    paths = []
    old_cover = db.execute("SELECT cover FROM characters WHERE id=?", (cid,)).fetchone()
    old_cover = old_cover["cover"] if old_cover else None
    for aid in album_ids:
        rows = db.execute(
            "SELECT path FROM character_images WHERE album_id=? AND character_id=?",
            (aid, cid)).fetchall()
        paths.extend(r["path"] for r in rows if r["path"])
        db.execute("DELETE FROM character_images WHERE album_id=? AND character_id=?", (aid, cid))
        db.execute("DELETE FROM character_albums WHERE id=? AND character_id=? AND deleted=1",
                   (aid, cid))
    for iid in image_ids:
        r = db.execute("SELECT path FROM character_images WHERE id=? AND character_id=?",
                       (iid, cid)).fetchone()
        if r and r["path"]:
            paths.append(r["path"])
        db.execute("DELETE FROM character_images WHERE id=? AND character_id=?", (iid, cid))
    db.commit()
    if old_cover and old_cover in paths:
        db.execute("UPDATE characters SET cover=? WHERE id=?", (first_album_image(cid), cid))
        db.commit()
    delete_files([p for p in dict.fromkeys(paths) if p])
    return ok(msg="已彻底删除图集回收站内容")


@bp.route("/api/tags", methods=["GET", "POST"])
@require_edit
def api_tags():
    db = get_db()
    if request.method == "GET":
        rows = db.execute(
            "SELECT t.*, (SELECT COUNT(*) FROM character_tags ct "
            " JOIN characters c ON c.id=ct.character_id "
            " WHERE ct.tag_id=t.id AND c.deleted=0) AS cnt "
            "FROM tags t ORDER BY t.sort_order, t.name").fetchall()
        return ok([dict(r) for r in rows])
    b = load_json()
    name = norm_name(b.get("name"))
    if not name:
        return fail("标签名不能为空")
    # 颜色：未传或非法时自动从颜色池分配（避开现有标签颜色，冲突检测后随机选取）
    color = norm_hex_color(b.get("color")) or pick_tag_color(db)
    color_group = (nv(b.get("color_group")) or "").strip()[:30] or None
    try:
        cur = db.execute("INSERT INTO tags(name, color, color_group) VALUES(?,?,?)",
                         (name, color, color_group))
        db.commit()
    except sqlite3.IntegrityError:
        return fail("标签名已存在")
    add_log("create", "tag", cur.lastrowid, "新建标签「%s」" % name)
    return ok({"id": cur.lastrowid, "color": color}, msg="标签已创建")


@bp.route("/api/tags/color-group", methods=["GET", "POST"])
@require_edit
def api_tags_color_group():
    """标签颜色分组管理：
    GET  → {groups:[登记表分组名]}
    POST · {action:"create", name}        ：新建空分组（登记入册）
    · {action:"rename", from, to}          ：重命名分组（登记表与组内标签同步更新）
    · {action:"dissolve", from}            ：解散分组（注销登记，组内标签恢复未分组，颜色保持不变）
    · {action:"apply", from, colors:{id:hex}}：批量写入组内标签颜色（应用相近色方案）"""
    db = get_db()
    if request.method == "GET":
        return ok({"groups": _tag_color_groups()})
    b = load_json()
    action = b.get("action")
    if action == "create":
        name = (nv(b.get("name")) or "").strip()[:30]
        if not name:
            return fail("分组名称不能为空")
        groups = _tag_color_groups()
        if name in groups or db.execute("SELECT 1 FROM tags WHERE color_group=?", (name,)).fetchone():
            return fail("分组「%s」已存在" % name)
        groups.append(name)
        _set_tag_color_groups(groups)
        add_log("create", "tag", 0, "新建标签颜色分组「%s」" % name)
        return ok(msg="分组已创建")
    frm = (nv(b.get("from")) or "").strip()[:30]
    if not frm:
        return fail("分组名称不能为空")
    if action == "rename":
        to = (nv(b.get("to")) or "").strip()[:30]
        if not to:
            return fail("新分组名称不能为空")
        if to == frm:
            return ok()
        if to in _tag_color_groups() or db.execute("SELECT 1 FROM tags WHERE color_group=?", (to,)).fetchone():
            return fail("分组「%s」已存在" % to)
        groups = _tag_color_groups()
        groups = [to if g == frm else g for g in groups]
        _set_tag_color_groups(groups)
        db.execute("UPDATE tags SET color_group=? WHERE color_group=?", (to, frm))
        db.commit()
        add_log("update", "tag", 0, "标签颜色分组「%s」重命名为「%s」" % (frm, to))
        return ok(msg="分组已重命名")
    if action == "dissolve":
        groups = [g for g in _tag_color_groups() if g != frm]
        _set_tag_color_groups(groups)
        db.execute("UPDATE tags SET color_group=NULL WHERE color_group=?", (frm,))
        db.commit()
        add_log("update", "tag", 0, "解散标签颜色分组「%s」" % frm)
        return ok(msg="分组已解散（标签颜色保持不变）")
    if action == "apply":
        colors = b.get("colors")
        if not isinstance(colors, dict) or not colors:
            return fail("颜色方案不能为空")
        ids = [tid for tid in colors.keys() if str(tid).isdigit()]
        rows = db.execute(
            "SELECT id FROM tags WHERE id IN (%s) AND color_group=?" % ",".join("?" * len(ids)),
            (*ids, frm)).fetchall()
        valid = {str(r["id"]) for r in rows}
        for tid, c in colors.items():
            if str(tid) not in valid:
                continue
            nc = norm_hex_color(c)
            if nc:
                db.execute("UPDATE tags SET color=? WHERE id=?", (nc, int(tid)))
        db.commit()
        add_log("update", "tag", 0, "为分组「%s」应用相近配色（%d 个标签）" % (frm, len(valid)))
        return ok(msg="已应用相近配色")
    return fail("未知操作")


@bp.route("/api/tags/reorder", methods=["POST"])
@require_edit
def api_tags_reorder():
    """标签自定义排序：按前端传入顺序批量更新 sort_order；reset=true 恢复默认（全部归 0，按名称排序）"""
    b = load_json()
    db = get_db()
    if b.get("reset"):
        db.execute("UPDATE tags SET sort_order=0")
        db.commit()
        add_log("update", "tag", 0, "恢复标签默认排序")
        return ok(msg="已恢复标签默认排序")

    ids = []
    for x in (b.get("ids") or []):
        try:
            ids.append(int(x))
        except (TypeError, ValueError):
            pass
    if not ids:
        return fail("排序参数为空")
    if len(ids) != len(set(ids)):
        return fail("排序参数含重复标签")
    known = {r["id"] for r in db.execute("SELECT id FROM tags").fetchall()}
    unknown = [i for i in ids if i not in known]
    if unknown:
        return fail("排序包含不存在的标签（id=%s）" % ",".join(map(str, unknown[:5])))
    if len(ids) < len(known):
        return fail("排序需包含全部标签（缺 %d 个）" % (len(known) - len(ids)))

    def _do(conn):
        for i, tid_ in enumerate(ids):
            conn.execute("UPDATE tags SET sort_order=? WHERE id=?", (i, tid_))
    run_tx(_do)
    add_log("update", "tag", 0, "调整标签展示顺序")
    return ok(msg="标签排序已保存")


@bp.route("/api/tags/<int:tid>/characters")
@require_edit
def api_tag_characters(tid):
    """标签下的全部角色（跨状态去重；供标签管理「展开角色列表」使用）"""
    db = get_db()
    if not db.execute("SELECT 1 FROM tags WHERE id=?", (tid,)).fetchone():
        return fail("标签不存在", 404)
    rows = db.execute(
        "SELECT c.id, c.name FROM characters c "
        "JOIN character_tags ct ON ct.character_id = c.id AND ct.tag_id = ? "
        "WHERE c.deleted = 0 "
        "GROUP BY c.id ORDER BY c.name", (tid,)).fetchall()
    return ok([dict(r) for r in rows])


@bp.route("/api/tags/<int:tid>", methods=["PUT", "DELETE"])
@require_edit
def api_tag(tid):
    db = get_db()
    if request.method == "DELETE":
        row = db.execute("SELECT name FROM tags WHERE id=?", (tid,)).fetchone()
        if not row:
            # R3：不存在/已删除的标签返回 404，不掩盖调用方错误（幂等重试由调用方保证）
            return fail("标签不存在", 404)
        db.execute("DELETE FROM character_tags WHERE tag_id = ?", (tid,))
        db.execute("DELETE FROM tags WHERE id = ?", (tid,))
        db.commit()
        # 标签按设计不进入回收站，直接物理删除
        add_log("purge", "tag", tid, "彻底删除标签「%s」（标签不进回收站）" % row["name"])
        return ok(msg="标签已删除")
    b = load_json()
    name = norm_name(b.get("name"))
    if not name:
        return fail("标签名不能为空")
    # 颜色：非法输入时保留原色不变（其余属性不因换色操作受影响）
    # 分组：未传时保留原分组；传空字符串 = 移出分组（设为未分组）
    row = db.execute("SELECT color, color_group FROM tags WHERE id=?", (tid,)).fetchone()
    color = norm_hex_color(b.get("color")) or ((row["color"] if row else None) or FALLBACK_COLOR)
    if "color_group" in b:
        color_group = (nv(b.get("color_group")) or "").strip()[:30] or None
    else:
        color_group = row["color_group"] if row else None
    try:
        db.execute("UPDATE tags SET name=?, color=?, color_group=? WHERE id=?",
                   (name, color, color_group, tid))
        db.commit()
    except sqlite3.IntegrityError:
        return fail("标签名已存在")
    add_log("update", "tag", tid, "修改标签「%s」" % name)
    return ok(msg="标签已更新")


@bp.route("/api/groups", methods=["GET", "POST"])
@require_edit
def api_groups():
    db = get_db()
    if request.method == "GET":
        rows = db.execute(
            "SELECT g.*, (SELECT COUNT(*) FROM character_groups cg "
            " JOIN characters c ON c.id=cg.character_id "
            " WHERE cg.group_id=g.id AND c.deleted=0) AS cnt, "
            "(SELECT cg2.character_id FROM character_groups cg2 "
            " JOIN characters c2 ON c2.id=cg2.character_id "
            " WHERE cg2.group_id=g.id AND c2.deleted=0 "
            " ORDER BY cg2.rowid DESC LIMIT 1) AS latest_char_id "
            "FROM story_groups g WHERE g.deleted=0 ORDER BY g.sort_order, g.name").fetchall()
        out = []
        for r in rows:
            d = dict(r)
            # 分组封面底图：最新加入该分组的角色立绘（cover 优先，否则第一个子图集首图）
            lcid = d.get("latest_char_id")
            d["latest_cover"] = None
            if lcid:
                c = db.execute(
                    "SELECT cover FROM characters WHERE id=? AND deleted=0", (lcid,)).fetchone()
                if c:
                    d["latest_cover"] = c["cover"] or first_album_image(lcid)
            out.append(d)
        return ok(out)
    b = load_json()
    name = norm_name(b.get("name"))
    if not name:
        return fail("分组名不能为空")
    # 同名分组在回收站中时阻止新建（避免唯一约束冲突，引导用户先恢复/彻底删除）
    buried = db.execute(
        "SELECT id FROM story_groups WHERE name=? AND deleted=1", (name,)).fetchone()
    if buried:
        return fail("同名分组「%s」正在回收站中，请先恢复或彻底删除后再新建" % name)
    try:
        cur = db.execute("INSERT INTO story_groups(name, description) VALUES(?,?)",
                         (name, nv(b.get("description"))))
        db.commit()
    except sqlite3.IntegrityError:
        return fail("分组名已存在")
    add_log("create", "group", cur.lastrowid, "新建分组「%s」" % name)
    return ok({"id": cur.lastrowid}, msg="分组已创建")


@bp.route("/api/groups/reorder", methods=["POST"])
@require_edit
def api_groups_reorder():
    """分组间拖拽排序：按前端传入顺序批量更新 sort_order；reset=true 恢复默认。

    校验（与分组总览页渲染口径一致，N2 修复）：
    · 必须提交「当前含有效成员的全部分组」全集 —— 总览页只渲染有成员的分组，
      空分组不渲染也不可拖，因此空分组混入或缺失均视为脏提交；
    · 去重 / 非法 id / 未知 id 一律报错；
    · UPDATE 附加 deleted=0 并做行数校验。
    """
    b = load_json()
    db = get_db()

    if b.get("reset"):
        db.execute("UPDATE story_groups SET sort_order=0 WHERE deleted=0")
        db.commit()
        add_log("update", "group", 0, "恢复分组默认排序")
        rows = db.execute(
            "SELECT id FROM story_groups WHERE deleted=0 ORDER BY id").fetchall()
        return ok({"order": [r["id"] for r in rows]}, msg="已恢复分组默认排序")

    raw = b.get("ids")
    if not isinstance(raw, list) or not raw:
        return fail("排序参数为空")
    if len(raw) != len({str(x) for x in raw}):
        return fail("排序参数含重复分组")

    ids, illegal = [], []
    for x in raw:
        try:
            ids.append(int(str(x).strip()))
        except (TypeError, ValueError):
            illegal.append(x)
    if illegal:
        return fail("排序参数含非法 id（%s）" % ",".join(map(str, illegal[:5])))
    if len(ids) != len(set(ids)):
        return fail("排序参数含重复分组")

    known = {r["id"] for r in db.execute(
        "SELECT id FROM story_groups WHERE deleted=0").fetchall()}
    unknown = [i for i in ids if i not in known]
    if unknown:
        return fail("排序包含不存在或已删除的分组（id=%s）"
                    % ",".join(map(str, unknown[:5])))
    # 与总览页渲染口径一致：角色归属按「默认状态」计（前端组管理同口径）
    member_gids = {r["gid"] for r in db.execute(
        "SELECT DISTINCT cg.group_id AS gid FROM character_groups cg "
        "JOIN character_states s ON s.id=cg.state_id AND s.character_id=cg.character_id "
        " AND s.is_default=1 "
        "JOIN characters c ON c.id=cg.character_id AND c.deleted=0").fetchall()}
    missing = member_gids - set(ids)
    if missing:
        return fail("排序需包含全部分组（缺 %d 个）；筛选视图下不支持分组排序"
                    % len(missing), 409)
    extra = set(ids) - member_gids
    if extra:
        return fail("排序包含无成员的分组（id=%s），请刷新后重试"
                    % ",".join(map(str, sorted(extra)[:5])))

    def _do(conn):
        hit = 0
        for i, gid in enumerate(ids):
            hit += conn.execute(
                "UPDATE story_groups SET sort_order=? WHERE id=? AND deleted=0",
                (i, gid)).rowcount
        return hit

    if run_tx(_do) != len(ids):
        return fail("部分分组在保存前发生变化，请刷新后重试", 409)
    add_log("update", "group", 0, "调整分组展示顺序（共 %d 个分组）" % len(ids))
    return ok({"order": ids}, msg="分组排序已保存")


@bp.route("/api/groups/<int:gid>/images")
def api_group_images(gid):
    """分组封面候选池：组内全部角色 × 全部状态 ×（状态封面 + 图集图片），按 path 去重"""
    db = get_db()
    if not db.execute("SELECT 1 FROM story_groups WHERE id=?", (gid,)).fetchone():
        return fail("分组不存在", 404)
    chars = db.execute(
        "SELECT DISTINCT c.id, c.name FROM character_groups cg "
        "JOIN characters c ON c.id = cg.character_id AND c.deleted = 0 "
        "WHERE cg.group_id = ? ORDER BY c.name", (gid,)).fetchall()
    seen, out = set(), []
    for c in chars:
        cid = c["id"]
        # 各状态封面
        for st in db.execute(
                "SELECT name, cover FROM character_states "
                "WHERE character_id = ? AND cover IS NOT NULL AND cover != '' "
                "ORDER BY sort_order, id", (cid,)).fetchall():
            if st["cover"] in seen:
                continue
            seen.add(st["cover"])
            out.append({"path": st["cover"], "cid": cid, "name": c["name"],
                        "state": st["name"], "cap": "状态封面"})
        # 图集图片（跨全部状态）
        for im in db.execute(
                "SELECT ci.path, cs.name AS state_name FROM character_images ci "
                "JOIN character_states cs ON cs.id = ci.state_id "
                "WHERE ci.character_id = ? AND ci.deleted = 0 AND ci.path IS NOT NULL "
                "ORDER BY cs.sort_order, cs.id, ci.sort_order, ci.id", (cid,)).fetchall():
            if im["path"] in seen:
                continue
            seen.add(im["path"])
            out.append({"path": im["path"], "cid": cid, "name": c["name"],
                        "state": im["state_name"], "cap": im["path"].rsplit("/", 1)[-1]})
    return ok(out)


@bp.route("/api/groups/<int:gid>", methods=["PUT", "DELETE"])
@require_edit
def api_group(gid):
    db = get_db()
    if request.method == "DELETE":
        # 软删除：分组移入回收站，角色-分组关联保留，恢复分组时归属一并回来
        row = db.execute("SELECT name FROM story_groups WHERE id=? AND deleted=0", (gid,)).fetchone()
        if not row:
            return fail("分组不存在", 404)
        soft_delete_row("story_groups", gid)
        add_log("delete", "group", gid, "删除分组「%s」（已移入回收站）" % row["name"])
        return ok(msg="分组已移入回收站（角色档案未受影响）")
    b = load_json()
    name = norm_name(b.get("name")) if "name" in b else None
    has_cover = "custom_cover" in b
    if name is None and not has_cover:
        return fail("没有可更新的内容")
    if name is not None:
        try:
            db.execute("UPDATE story_groups SET name=?, description=? WHERE id=? AND deleted=0",
                       (name, nv(b.get("description")), gid))
        except sqlite3.IntegrityError:
            return fail("分组名已存在")
        add_log("update", "group", gid, "修改分组「%s」" % name)
    if has_cover:
        # 分组自定义封面：空串/None 恢复自动（NULL）；否则必须为 uploads/ 相对路径
        cv = b.get("custom_cover")
        cv = nv(cv) if isinstance(cv, str) else None
        if cv and not cv.startswith("uploads/"):
            return fail("无效的图片路径")
        db.execute("UPDATE story_groups SET custom_cover=? WHERE id=? AND deleted=0", (cv, gid))
        add_log("update", "group", gid, "设置分组封面%s" % ("" if cv else "（恢复自动）"))
    db.commit()
    return ok(msg="分组已更新")


@bp.route("/api/groups/<int:gid>/members")
def api_group_members(gid):
    """分组成员姓名：供首页卡片分组封条点击展开（返回同分组有效角色的轻量信息，
    仅 id/name，不含大字段；回收站角色与已回收分组均不参与，与分组列表口径一致）。"""
    rows = get_db().execute(
        "SELECT c.id, c.name FROM characters c "
        "JOIN character_groups cg ON cg.character_id = c.id "
        "JOIN story_groups g ON g.id = cg.group_id AND g.deleted = 0 "
        "WHERE cg.group_id = ? AND c.deleted = 0 "
        "ORDER BY cg.sort_order, c.sort_order, c.id", (gid,)).fetchall()
    return ok([dict(r) for r in rows])


@bp.route("/api/groups/<int:gid>/members/reorder", methods=["POST"])
@require_edit
def api_group_members_reorder(gid):
    """分组内角色独立排序：写 character_groups.sort_order（不影响全局 characters.sort_order）"""
    row = get_db().execute("SELECT id FROM story_groups WHERE id=? AND deleted=0", (gid,)).fetchone()
    if not row:
        return fail("分组不存在", 404)
    ids = []
    for x in (load_json().get("ids") or []):
        try:
            ids.append(int(x))
        except (TypeError, ValueError):
            pass
    if not ids:
        return fail("排序参数为空")
    if len(ids) != len(set(ids)):
        return fail("排序参数含重复角色")
    # 防越权：提交的角色集合必须与组内现有有效成员一致（不允许借端点增删成员）
    cur = get_db().execute(
        "SELECT cg.character_id FROM character_groups cg "
        "JOIN characters c ON c.id=cg.character_id "
        "WHERE cg.group_id=? AND c.deleted=0", (gid,)).fetchall()
    if {r["character_id"] for r in cur} != set(ids):
        return fail("排序列表与组内成员不一致")

    def _do(db):
        for i, cid in enumerate(ids):
            db.execute(
                "UPDATE character_groups SET sort_order=? WHERE character_id=? AND group_id=?",
                (i, cid, gid))
    run_tx(_do)
    add_log("update", "group", gid, "调整分组「#%s」内角色顺序" % gid)
    return ok({"order": ids}, msg="组内排序已保存")


@bp.route("/api/characters/<int:cid>/collections")
def api_char_collections(cid):
    """角色详情【相关故事】：列出绑定了该角色的全部合集（跨该角色全部状态绑定，
    每合集一行；优先展示与 ?state= 匹配的绑定身份）。
    修复：此前严格按单一状态过滤，导致「路过」等绑定在其他状态的合集不显示。"""
    db = get_db()
    if not db.execute(
            "SELECT 1 FROM characters WHERE id=? AND deleted=0", (cid,)).fetchone():
        return fail("角色不存在", 404)
    sid = _resolve_state_id(cid, request.args.get("state"))
    return ok(char_collections_merged(cid, sid))


@bp.route("/api/characters/<int:cid>/versions")
def api_char_versions(cid):
    if not get_db().execute(
            "SELECT 1 FROM characters WHERE id=? AND deleted=0", (cid,)).fetchone():
        return fail("角色不存在", 404)
    # ?state=<sid>：仅列出该状态的快照；缺省列出全部状态快照
    sid = request.args.get("state")
    if sid is not None:
        sid = _resolve_state_id(cid, sid)
    return ok(list_snapshots("character", cid, state_id=sid))


@bp.route("/api/characters/<int:cid>/export")
def api_character_export(cid):
    """导出单个角色的独立数据包（基础信息/图集/标签/属性/分组/关系/多状态），zip 格式。
    ?state=<sid>：仅导出指定状态；缺省导出该角色全部状态（states 数组）。"""
    db = get_db()
    row = db.execute("SELECT * FROM characters WHERE id=? AND deleted=0", (cid,)).fetchone()
    if not row:
        return fail("角色不存在", 404)
    # 状态作用域
    scopes = []
    if request.args.get("state"):
        sid = _resolve_state_id(cid, request.args.get("state"))
        st = db.execute(
            "SELECT name FROM character_states WHERE id=? AND character_id=?",
            (sid, cid)).fetchone()
        scopes = [{"id": sid, "name": st["name"] if st else "默认状态"}]
    else:
        scopes = [{"id": r["id"], "name": r["name"]} for r in db.execute(
            "SELECT id, name FROM character_states WHERE character_id=? "
            "ORDER BY is_default DESC, sort_order, id", (cid,)).fetchall()]
    char = char_full(row)     # 默认状态数据（旧导入器兼容）
    states = []
    for sc in scopes:
        d = char_full(row, sc["id"])
        d["state_name"] = sc["name"]
        states.append(d)
    # 关系：按状态分别收集（出向按该状态过滤；入向按对方各自状态），对端用名称锚定
    rel_out = []
    for sc in scopes:
        for r in db.execute(
                "SELECT r.description, r.bidirectional, r.color, "
                "       a.id = ? AS self_is_from, "
                "       CASE WHEN r.from_id = ? THEN b.name ELSE a.name END AS other_name, "
                "       (SELECT CASE WHEN s.is_default=1 THEN NULL ELSE s.name END "
                "        FROM character_states s WHERE s.id=r.to_state_id) AS to_state_name "
                "FROM relations r "
                "JOIN characters a ON a.id=r.from_id AND a.deleted=0 "
                "JOIN characters b ON b.id=r.to_id AND b.deleted=0 "
                "WHERE r.deleted=0 AND ((r.from_id=? AND r.state_id=?) OR r.to_id=?)",
                (cid, cid, cid, sc["id"], cid)).fetchall():
            rel_out.append({"state_name": sc["name"], "other": r["other_name"],
                            "self_is_from": bool(r["self_is_from"]),
                            "to_state_name": r["to_state_name"],
                            "description": r["description"], "bidirectional": r["bidirectional"],
                            "color": r["color"]})
    # 人际关系（单向好感度）：按状态分别收集，对端用名称锚定（跨实例 ID 会变）
    affs = []
    for sc in scopes:
        for a in db.execute(
                "SELECT a.value, a.note, a.rel_group, b.name AS other_name, "
                "       (SELECT CASE WHEN s.is_default=1 THEN NULL ELSE s.name END "
                "        FROM character_states s WHERE s.id=a.to_state_id) AS to_state_name "
                "FROM affections a JOIN characters b ON b.id = a.to_id "
                "WHERE a.from_id = ? AND a.state_id = ? ORDER BY a.sort_order, a.id",
                (cid, sc["id"])).fetchall():
            d = dict(a)
            d["state_name"] = sc["name"]
            d["direction"] = "out"
            affs.append(d)
    # 入向好感（别人对 TA）：不挂本角色状态维度，整包输出一次；
    # state_id 属于发起方（对方），导入端按对方默认状态近似锚定（与入向关系口径一致）
    for a in db.execute(
            "SELECT a.value, a.note, a.rel_group, b.name AS other_name, "
            "       (SELECT CASE WHEN s.is_default=1 THEN NULL ELSE s.name END "
            "        FROM character_states s WHERE s.id=a.state_id) AS from_state_name, "
            "       (SELECT CASE WHEN s.is_default=1 THEN NULL ELSE s.name END "
            "        FROM character_states s WHERE s.id=a.to_state_id) AS to_state_name "
            "FROM affections a JOIN characters b ON b.id = a.from_id "
            "WHERE a.to_id = ? AND b.deleted = 0 ORDER BY a.sort_order, a.id",
            (cid,)).fetchall():
        d = dict(a)
        d["state_name"] = None
        d["direction"] = "in"
        affs.append(d)
    # 合集出场身份：按状态分别收集（按合集名称锚定，导入时重新关联）
    col_bindings = []
    for sc in scopes:
        for r in db.execute(
                "SELECT col.name, cc.role_tag FROM collections col "
                "JOIN collection_characters cc ON cc.collection_id=col.id "
                "WHERE cc.character_id=? AND cc.state_id=? AND col.deleted=0 "
                "ORDER BY col.sort_order, col.id", (cid, sc["id"])).fetchall():
            col_bindings.append({"state_name": sc["name"], "name": r["name"],
                                 "role_tag": r["role_tag"] or ""})
    # 关联世界观：角色级软关联（跨状态全局生效），按条目标题锚定（跨实例 ID 会变）
    world_links = [dict(r) for r in db.execute(
        "SELECT w.title, w.category FROM world_entries w "
        "JOIN world_chars wc ON wc.world_id = w.id "
        "WHERE wc.character_id=? AND w.deleted=0 ORDER BY w.title", (cid,)).fetchall()]
    pack = {
        "app": "oc_charpack", "version": 3, "exported_at": now_str(),
        "character": char, "states": states, "relations": rel_out,
        "affections": affs, "collections": col_bindings, "worlds": world_links,
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("character.json", json.dumps(pack, ensure_ascii=False))
        # 图集图片文件（全部状态去重；磁盘丢失则跳过）
        paths = []
        for st in states:
            for i in st.get("images") or []:
                if i.get("path"):
                    paths.append(i["path"])
            if st.get("cover"):
                paths.append(st["cover"])
        for p in dict.fromkeys(x for x in paths if x):
            full = os.path.join(BASE_DIR, "static", p.replace("/", os.sep))
            if os.path.isfile(full):
                try:
                    zf.write(full, arcname=p)
                except OSError:
                    pass
    fname = "%s_角色包_%s.zip" % (safe_download_name(char["name"]),
                                 datetime.now().strftime("%Y%m%d_%H%M%S"))
    add_log("export", "character", cid, "导出单角色数据包「%s」（%d 个状态）"
            % (char["name"], len(states)))
    return send_file(io.BytesIO(buf.getvalue()), as_attachment=True, download_name=fname,
                     mimetype="application/zip")


def _pack_missing_refs(db, pack, self_name):
    """导入预检（方案C）：解析角色包人际关系声明的对端角色名，返回当前档案库中
    不存在的名单（去重保序、排除包内角色自身、上限 20）。probe 阶段随响应下发，
    供前端在导入前告知用户「哪些关系将因对端缺失而暂不建立」。"""
    names, seen = [], set()
    for rel in pack.get("relations") or []:
        n = (rel.get("other") or "").strip()
        if n and n != self_name and n not in seen:
            seen.add(n)
            names.append(n)
    for a in pack.get("affections") or []:
        n = (a.get("other_name") or "").strip()
        if n and n != self_name and n not in seen:
            seen.add(n)
            names.append(n)
    if not names:
        return []
    have = {r["name"] for r in db.execute(
        "SELECT name FROM characters WHERE deleted=0 AND name IN (%s)"
        % ",".join("?" * len(names)), names).fetchall()}
    return [n for n in names if n not in have][:20]


def _fmt_skip_warn(unit, cnt, names):
    """跳过明细格式化（方案A）：「N 条…因对端角色不在库而未建立（名单超出 5 个折叠）」"""
    ns = sorted(names)
    shown = "、".join(ns[:5])
    if len(ns) > 5:
        shown += " 等 %d 个角色" % len(ns)
    return "%d %s因对端角色「%s」不在当前档案库而未建立" % (cnt, unit, shown)


@bp.route("/api/characters/import", methods=["POST"])
@require_edit
def api_character_import():
    """
    导入单角色数据包：
      · probe=1：仅解析冲突信息，不落库，返回 {exists, existing_id, name}
      · mode=skip/overwrite/rename：遇到同名角色时的处理策略
    """
    f = request.files.get("file")
    if not f or not f.filename:
        return fail("未选择角色包文件")
    mode = request.form.get("mode") or "rename"
    if mode not in ("skip", "overwrite", "rename"):
        return fail("无效的冲突处理方式")
    probe = request.form.get("probe") == "1"
    raw = f.read()
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw))
        pack = json.loads(zf.read("character.json").decode("utf-8"))
    except Exception:
        return fail("角色包无效或已损坏")
    if pack.get("app") != "oc_charpack" or not isinstance(pack.get("character"), dict):
        return fail("不是有效的角色数据包")
    ch = pack["character"]
    name = ch.get("name") or "未命名角色"
    db = get_db()
    existing = db.execute(
        "SELECT id FROM characters WHERE name=? AND deleted=0", (name,)).fetchone()
    if probe:
        return ok({"name": name, "exists": bool(existing),
                   "existing_id": existing["id"] if existing else None,
                   "missing_refs": _pack_missing_refs(db, pack, name)})
    if existing and mode == "skip":
        return ok({"skipped": True, "id": existing["id"]}, msg="已跳过同名角色「%s」" % name)

    # ---- 解压图片（白名单后缀 + 纯文件名防 zip-slip，统一随机命名）----
    mapping = {}
    for info in zf.infolist():
        if info.is_dir() or not info.filename.startswith("uploads/"):
            continue
        base = os.path.basename(info.filename.replace("\\", "/"))
        ext = base.rsplit(".", 1)[-1].lower() if "." in base else ""
        if ext not in ALLOWED_EXT:
            continue
        sub = "characters"
        os.makedirs(os.path.join(UPLOAD_DIR, sub), exist_ok=True)
        new_name = "%s.%s" % (uuid.uuid4().hex, ext)
        try:
            with zf.open(info) as src, open(os.path.join(UPLOAD_DIR, sub, new_name), "wb") as out:
                shutil.copyfileobj(src, out)
        except Exception:
            continue
        old = "uploads/" + info.filename[len("uploads/"):].replace("\\", "/")
        mapping[old] = "uploads/%s/%s" % (sub, new_name)

    def mp(p):
        return mapping.get(p, p) if isinstance(p, str) else None

    target_id = None
    final_name = name
    aff_cnt = 0
    import_warnings = []   # 导入提示（状态名超长截断等非致命调整，随响应透传给前端 toast）
    # 方案A：跳过明细统计（对端角色不在库 / 好感指向自身），随响应下发不再静默
    skip_stats = {"rel_missing": 0, "rel_names": set(),
                  "aff_missing": 0, "aff_names": set(), "aff_self": 0}

    def _write(xdb):
        nonlocal target_id, final_name, aff_cnt
        intro, story = ch.get("intro"), ch.get("story")
        cover = mp(ch.get("cover"))
        status = valid_status(ch.get("status"), "unknown")
        # 状态数据源：v2 包 states 数组；v1 旧包回退 ch 单一默认状态
        states_in = pack.get("states")
        if not isinstance(states_in, list) or not states_in:
            states_in = [dict(ch)]

        def _albums_from(st):
            albums_in = []
            if isinstance(st.get("albums"), list) and st.get("albums"):
                for ai, a in enumerate(st.get("albums")):
                    imgs = []
                    for ii, im in enumerate(a.get("images") or []):
                        p = mp(im.get("path"))
                        if p:
                            imgs.append({"path": p, "caption": nv(im.get("caption")),
                                         "sort_order": im.get("sort_order") if im.get("sort_order") is not None else ii})
                    albums_in.append({"name": nv(a.get("name")) or "默认图集",
                                      "note": (nv(a.get("note")) or "")[:500],
                                      "sort_order": ai, "images": imgs})
            elif st.get("images"):
                imgs = []
                for i, im in enumerate(st.get("images") or []):
                    p = mp(im.get("path"))
                    if p:
                        imgs.append({"path": p, "caption": nv(im.get("caption")),
                                     "sort_order": im.get("sort_order") if im.get("sort_order") is not None else i})
                albums_in = [{"name": "默认图集", "note": None, "sort_order": 0, "images": imgs}]
            return albums_in

        def _write_state(xdb, cid, sid, st):
            # 属性
            xdb.execute("DELETE FROM character_attrs WHERE character_id=? AND state_id=?", (cid, sid))
            for i, a in enumerate(st.get("attrs") or []):
                k, v = nv(a.get("attr_key") or a.get("key")), nv(a.get("attr_value") or a.get("value"))
                if k is None and v is None:
                    continue
                xdb.execute(
                    "INSERT INTO character_attrs(character_id, state_id, attr_key, attr_value, sort_order) "
                    "VALUES(?,?,?,?,?)", (cid, sid, k, v, i))
            # 故事分支：按导入包顺序整体重建
            replace_branches(cid, st.get("story_branches"), sid)
            # 标签 / 分组：按名称锚定，缺失则自动创建
            tag_ids, group_ids = [], []
            for t in st.get("tags") or []:
                tname = t.get("name")
                if tname:
                    tag_ids.append(_find_or_create_tag(xdb, tname, t.get("color")))
            for g in st.get("groups") or []:
                gname = g.get("name")
                if gname:
                    group_ids.append(_find_or_create_group(xdb, gname, g.get("description")))
            xdb.execute("DELETE FROM character_tags WHERE character_id=? AND state_id=?", (cid, sid))
            xdb.execute("DELETE FROM character_groups WHERE character_id=? AND state_id=?", (cid, sid))
            for tid in tag_ids:
                xdb.execute("INSERT OR IGNORE INTO character_tags(character_id, state_id, tag_id) VALUES(?,?,?)",
                            (cid, sid, tid))
            for gid in group_ids:
                # 恢复绑定放该分组末尾（组内独立排序取 MAX+1）
                xdb.execute(
                    "INSERT OR IGNORE INTO character_groups(character_id, state_id, group_id, sort_order) "
                    "SELECT ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM character_groups WHERE group_id = ?)",
                    (cid, sid, gid, gid))
            # 子图集与图片整体重建
            replace_albums(cid, _albums_from(st), sid)

        if existing and mode == "overwrite":
            cid = existing["id"]
            xdb.execute(
                "UPDATE characters SET name=?, intro=?, story=?, cover=?, status=?, pinned=?, archive_no=?, "
                "updated_at=? WHERE id=?",
                (name, nv(intro), nv(story), cover, status, 1 if ch.get("pinned") else 0,
                 parse_archive_no(ch.get("archive_no")), now_str(), cid))
            # 覆盖导入：清空该角色全部旧状态与附属（图片文件保留，丢失引用待回收站清理）
            for t in ("character_attrs", "character_tags", "character_groups", "story_branches",
                      "character_albums", "character_images", "character_states"):
                xdb.execute(f"DELETE FROM {t} WHERE character_id=?", (cid,))
            xdb.execute("DELETE FROM affections WHERE from_id=?", (cid,))
            xdb.execute("DELETE FROM collection_characters WHERE character_id=?", (cid,))
        else:
            final_name = name if not existing else _unique_char_name(xdb, name)
            ts = now_str()
            cur = xdb.execute(
                "INSERT INTO characters(name, intro, story, cover, status, pinned, sort_order, archive_no, "
                "created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (final_name, nv(intro), nv(story), cover, status, 1 if ch.get("pinned") else 0,
                 int(ch.get("sort_order") or 0), parse_archive_no(ch.get("archive_no")), ts, ts))
            cid = cur.lastrowid
        # ---- 逐状态写入：创建/复用状态行，写入全套独立配置 ----
        sid_by_name, sid_default = {}, None
        for i, st in enumerate(states_in):
            raw_nm = (st.get("state_name") or st.get("name") or "").strip()
            st_name = normalize_state_name(raw_nm)
            if len(raw_nm) > MAX_STATE_NAME_LEN:
                import_warnings.append(
                    "状态名「%s」超过 %d 字，导入时已截断为「%s」" % (raw_nm[:40], MAX_STATE_NAME_LEN, st_name))
            r0 = xdb.execute(
                "SELECT id FROM character_states WHERE character_id=? AND name=?", (cid, st_name)).fetchone()
            if r0:
                sid = r0["id"]
            else:
                cur = xdb.execute(
                    "INSERT INTO character_states(character_id, name) VALUES(?,?)", (cid, st_name))
                sid = cur.lastrowid
            xdb.execute(
                "UPDATE character_states SET intro=?, story=?, cover=?, status=?, updated_at=? "
                "WHERE id=? AND character_id=?",
                (nv(st.get("intro")), nv(st.get("story")), mp(st.get("cover")),
                 valid_status(st.get("status"), "unknown"),
                 now_str(), sid, cid))
            _write_state(xdb, cid, sid, st)
            sid_by_name[st_name] = sid
            if sid_default is None:
                sid_default = sid
        # 默认状态：导入包第一个状态设为默认（与导出顺序一致），并镜像 characters 遗留列
        if sid_default is not None:
            xdb.execute("UPDATE character_states SET is_default=0 WHERE character_id=?", (cid,))
            xdb.execute("UPDATE character_states SET is_default=1 WHERE id=?", (sid_default,))
            xdb.execute(
                "UPDATE characters SET intro=?, story=?, cover=?, status=? WHERE id=?",
                (nv(ch.get("intro")), nv(ch.get("story")), mp(ch.get("cover")),
                 valid_status(ch.get("status"), "unknown"), cid))
        # 合集出场身份：按合集名称锚定 + 按状态名锚定状态（跨实例 ID 会变）
        for cb in pack.get("collections") or []:
            cname = cb.get("name")
            if not cname:
                continue
            cc_row = xdb.execute(
                "SELECT id FROM collections WHERE name=? AND deleted=0", (cname,)).fetchone()
            if not cc_row:
                continue
            sname = normalize_state_name(cb.get("state_name"))
            sid = sid_by_name.get(sname) or sid_default
            xdb.execute(
                "INSERT OR IGNORE INTO collection_characters(collection_id, character_id, state_id, role_tag) "
                "VALUES(?,?,?,?)",
                (cc_row["id"], cid, sid, _valid_role_tag(cb.get("role_tag"))))
        # 关联世界观：按条目标题锚定（存在同名未删除条目即建立软关联；v3 包字段，旧包无此数据静默跳过）
        for wl in pack.get("worlds") or []:
            wtitle = (wl.get("title") or "").strip()
            if not wtitle:
                continue
            wrow = xdb.execute(
                "SELECT id FROM world_entries WHERE title=? AND deleted=0", (wtitle,)).fetchone()
            if wrow:
                xdb.execute(
                    "INSERT OR IGNORE INTO world_chars(world_id, character_id) VALUES(?,?)",
                    (wrow["id"], cid))
        # 人际关系（单向好感度）：按状态名锚定状态；对端按名称锚定（含目标状态名解析）。
        # direction="in" 为入向（对方发起，旧版包无此字段按出向处理，前向兼容）：
        # from=对端、to=本角色，state_id 归属对方（按其默认状态近似锚定），
        # to_state_id 解析本角色状态（to_state_name 在导出侧即本角色状态名）
        for a in pack.get("affections") or []:
            other = xdb.execute(
                "SELECT id FROM characters WHERE name=? AND deleted=0",
                (a.get("other_name"),)).fetchone()
            if not other:
                skip_stats["aff_missing"] += 1
                skip_stats["aff_names"].add((a.get("other_name") or "").strip() or "（空名）")
                continue
            if other["id"] == cid:
                skip_stats["aff_self"] += 1
                continue
            if a.get("direction") == "in":
                r0 = xdb.execute(
                    "SELECT id FROM character_states WHERE character_id=? AND is_default=1",
                    (other["id"],)).fetchone()
                if r0:
                    sid = r0["id"]
                else:
                    sid = xdb.execute(
                        "INSERT INTO character_states(character_id, name, is_default) VALUES(?,?,1)",
                        (other["id"], "默认状态")).lastrowid
                from_id, to_id = other["id"], cid
                tsid = _char_state_id_by_name(xdb, cid, a.get("to_state_name"))
            else:
                sname = normalize_state_name(a.get("state_name"))
                sid = sid_by_name.get(sname) or sid_default
                from_id, to_id = cid, other["id"]
                tsid = _char_state_id_by_name(xdb, other["id"], a.get("to_state_name"))
            cur = xdb.execute(
                "INSERT OR IGNORE INTO affections(from_id, to_id, state_id, to_state_id, value, note, rel_group, sort_order) "
                "VALUES(?,?,?,?,?,?,?,?)",
                (from_id, to_id, sid, tsid, parse_aff_value(a.get("value")) or 50, nv(a.get("note")),
                 a.get("rel_group") or "其他", a.get("sort_order") or 0))
            if cur.rowcount:
                aff_cnt += 1
        target_id = cid
        return cid, sid_by_name, sid_default

    cid, sid_by_name, sid_default = run_tx(_write)

    # 关系：按对端名称锚定当前在库角色 + 状态名锚定状态，同描述同状态不重复创建
    rel_cnt = 0
    for rel in pack.get("relations") or []:
        other = db.execute(
            "SELECT id FROM characters WHERE name=? AND deleted=0", (rel.get("other"),)).fetchone()
        if not other:
            skip_stats["rel_missing"] += 1
            skip_stats["rel_names"].add((rel.get("other") or "").strip() or "（空名）")
            continue
        oid = other["id"]
        f, t = (cid, oid) if rel.get("self_is_from") else (oid, cid)
        # 目标端状态解析（t 端）：出向 → 对方状态；入向 → 自身状态，均按名称锚定回退默认
        tsid = _char_state_id_by_name(db, t, rel.get("to_state_name"))
        if rel.get("self_is_from"):
            sname = normalize_state_name(rel.get("state_name"))
            rsid = sid_by_name.get(sname) or sid_default
        else:
            # 入向关系属于对方的状态：按对方默认状态（缺失则兜底创建）
            r0 = db.execute(
                "SELECT id FROM character_states WHERE character_id=? AND is_default=1", (oid,)).fetchone()
            if r0:
                rsid = r0["id"]
            else:
                cur = db.execute(
                    "INSERT INTO character_states(character_id, name, is_default) VALUES(?,?,1)",
                    (oid, "默认状态"))
                rsid = cur.lastrowid
                db.commit()
        dup = db.execute(
            "SELECT 1 FROM relations WHERE deleted=0 AND from_id=? AND to_id=? AND state_id=? "
            "AND to_state_id=? AND IFNULL(description,'')=IFNULL(?, '')",
            (f, t, rsid, tsid, rel.get("description"))).fetchone()
        if dup:
            continue
        db.execute(
            "INSERT INTO relations(from_id, to_id, state_id, to_state_id, description, bidirectional, color) "
            "VALUES(?,?,?,?,?,?,?)",
            (f, t, rsid, tsid, nv(rel.get("description")), 1 if rel.get("bidirectional") else 0,
             rel.get("color") or FALLBACK_COLOR))
        rel_cnt += 1
    db.commit()
    # 方案A：对端缺失 / 自指好感等跳过明细随响应下发（对齐备份导入 P2-B1「孤儿引用不再静默」）
    if skip_stats["rel_missing"]:
        import_warnings.append(
            _fmt_skip_warn("条人际关系", skip_stats["rel_missing"], skip_stats["rel_names"]))
    if skip_stats["aff_missing"]:
        import_warnings.append(
            _fmt_skip_warn("条好感度", skip_stats["aff_missing"], skip_stats["aff_names"]))
    if skip_stats["aff_self"]:
        import_warnings.append("%d 条好感度指向角色自身，已忽略" % skip_stats["aff_self"])
    # 每个导入状态分别留存版本快照
    for sname, sid in sid_by_name.items():
        make_snapshot("character", cid, state_id=sid)
    orphans = []
    mode_cn = {"skip": "跳过", "overwrite": "覆盖", "rename": "重命名"}
    add_log("import", "character", cid,
            "导入角色数据包「%s」（%s，%d 个状态、关系 %d 条、好感度 %d 条）"
            % (final_name, mode_cn[mode], len(sid_by_name), rel_cnt, aff_cnt))
    resp_data = {"id": cid, "name": final_name, "src_name": name, "relations": rel_cnt,
                 "affections": aff_cnt, "orphan_files": orphans, "warnings": import_warnings}
    msg = ("角色「%s」已导入，%d 个状态、关联关系 %d 条、好感度 %d 条"
           % (final_name, len(sid_by_name), rel_cnt, aff_cnt))
    if import_warnings:
        msg += "；注意：" + "；".join(import_warnings[:2]) + \
               ("等 %d 条提示" % len(import_warnings) if len(import_warnings) > 2 else "")
    return ok(resp_data, msg=msg)


@bp.route("/api/characters/import_backfill", methods=["POST"])
@require_edit
def api_characters_import_backfill():
    """批量导入第二阶段：跨包人际关系补全（方案B）。
    解析上传的多个角色包，仅为本次已成功导入/覆盖的角色（names 映射内）按包内声明
    补建人际关系与好感度——对端按名称锚定当前在库角色，把首阶段因对端缺失被跳过
    的条目找回。全程幂等：relations 按「端点+状态+描述」查重、affections 走
    UNIQUE + INSERT OR IGNORE，重复执行不产生重复边；不改动角色本体数据。
    names：JSON {包内角色原名: 导入后角色id}。跳过模式与解析失败的角色不参与补全，
    避免把包内关系误挂到同名旧档案上。"""
    files = request.files.getlist("files")
    if not files:
        return fail("未选择角色包文件")
    try:
        name_map = json.loads(request.form.get("names") or "{}")
    except Exception:
        name_map = {}
    if not isinstance(name_map, dict) or not name_map:
        return fail("没有待补全的导入结果")
    db = get_db()
    rel_cnt = aff_cnt = pack_cnt = 0
    notes = []
    for f in files:
        try:
            zf = zipfile.ZipFile(io.BytesIO(f.read()))
            pack = json.loads(zf.read("character.json").decode("utf-8"))
        except Exception:
            continue
        if pack.get("app") != "oc_charpack" or not isinstance(pack.get("character"), dict):
            continue
        ch = pack["character"]
        pname = ch.get("name") or "未命名角色"
        try:
            cid = int(name_map.get(pname) or 0)
        except (TypeError, ValueError):
            cid = 0
        if not cid or not db.execute(
                "SELECT 1 FROM characters WHERE id=? AND deleted=0", (cid,)).fetchone():
            continue
        # 状态锚定表：包内状态名 → 库内已导入状态 id（首阶段导入时已按同名创建）
        sid_by_name, sid_default = {}, None
        states_in = pack.get("states")
        if not isinstance(states_in, list) or not states_in:
            states_in = [dict(ch)]
        for st in states_in:
            st_name = normalize_state_name((st.get("state_name") or st.get("name") or "").strip())
            row = db.execute(
                "SELECT id FROM character_states WHERE character_id=? AND name=? LIMIT 1",
                (cid, st_name)).fetchone()
            if row:
                sid_by_name[st_name] = row["id"]
                if sid_default is None:
                    sid_default = row["id"]
        if sid_default is None:
            r0 = db.execute(
                "SELECT id FROM character_states WHERE character_id=? AND is_default=1 LIMIT 1",
                (cid,)).fetchone()
            if r0:
                sid_default = r0["id"]
        pack_rel = pack_aff = 0
        # ---- 好感度补全（与单包导入同口径：direction=in 归属对端默认状态）----
        for a in pack.get("affections") or []:
            other = db.execute(
                "SELECT id FROM characters WHERE name=? AND deleted=0",
                (a.get("other_name"),)).fetchone()
            if not other or other["id"] == cid:
                continue
            if a.get("direction") == "in":
                r0 = db.execute(
                    "SELECT id FROM character_states WHERE character_id=? AND is_default=1",
                    (other["id"],)).fetchone()
                if r0:
                    sid = r0["id"]
                else:
                    sid = db.execute(
                        "INSERT INTO character_states(character_id, name, is_default) VALUES(?,?,1)",
                        (other["id"], "默认状态")).lastrowid
                from_id, to_id = other["id"], cid
                tsid = _char_state_id_by_name(db, cid, a.get("to_state_name"))
            else:
                sname = normalize_state_name(a.get("state_name"))
                sid = sid_by_name.get(sname) or sid_default
                from_id, to_id = cid, other["id"]
                tsid = _char_state_id_by_name(db, other["id"], a.get("to_state_name"))
            if sid is None:
                continue
            cur = db.execute(
                "INSERT OR IGNORE INTO affections(from_id, to_id, state_id, to_state_id, value, note, rel_group, sort_order) "
                "VALUES(?,?,?,?,?,?,?,?)",
                (from_id, to_id, sid, tsid, parse_aff_value(a.get("value")) or 50, nv(a.get("note")),
                 a.get("rel_group") or "其他", a.get("sort_order") or 0))
            if cur.rowcount:
                aff_cnt += 1
                pack_aff += 1
        # ---- 关系补全（同口径：端点+状态+描述五元组查重）----
        for rel in pack.get("relations") or []:
            other = db.execute(
                "SELECT id FROM characters WHERE name=? AND deleted=0",
                (rel.get("other"),)).fetchone()
            if not other or other["id"] == cid:
                continue
            oid = other["id"]
            f, t = (cid, oid) if rel.get("self_is_from") else (oid, cid)
            tsid = _char_state_id_by_name(db, t, rel.get("to_state_name"))
            if rel.get("self_is_from"):
                sname = normalize_state_name(rel.get("state_name"))
                rsid = sid_by_name.get(sname) or sid_default
            else:
                r0 = db.execute(
                    "SELECT id FROM character_states WHERE character_id=? AND is_default=1",
                    (oid,)).fetchone()
                if r0:
                    rsid = r0["id"]
                else:
                    rsid = db.execute(
                        "INSERT INTO character_states(character_id, name, is_default) VALUES(?,?,1)",
                        (oid, "默认状态")).lastrowid
            if rsid is None:
                continue
            dup = db.execute(
                "SELECT 1 FROM relations WHERE deleted=0 AND from_id=? AND to_id=? AND state_id=? "
                "AND to_state_id=? AND IFNULL(description,'')=IFNULL(?, '')",
                (f, t, rsid, tsid, rel.get("description"))).fetchone()
            if dup:
                continue
            db.execute(
                "INSERT INTO relations(from_id, to_id, state_id, to_state_id, description, bidirectional, color) "
                "VALUES(?,?,?,?,?,?,?)",
                (f, t, rsid, tsid, nv(rel.get("description")), 1 if rel.get("bidirectional") else 0,
                 rel.get("color") or FALLBACK_COLOR))
            rel_cnt += 1
            pack_rel += 1
        pack_cnt += 1
        if pack_rel or pack_aff:
            notes.append("「%s」补建关系 %d 条、好感度 %d 条" % (pname, pack_rel, pack_aff))
    db.commit()
    if pack_cnt:
        add_log("import", "character", None,
                "批量导入跨包关系补全：%d 个角色包，新增人际关系 %d 条、好感度 %d 条"
                % (pack_cnt, rel_cnt, aff_cnt))
    return ok({"packs": pack_cnt, "relations": rel_cnt, "affections": aff_cnt, "notes": notes},
              msg=("跨包关系补全完成：%d 个角色包，新增人际关系 %d 条、好感度 %d 条"
                   % (pack_cnt, rel_cnt, aff_cnt)) if pack_cnt else "没有可补全的导入结果")


@bp.route("/api/characters/completeness")
def api_characters_completeness():
    """档案完成度批量打分（C-N2 仪表盘 / X-1 书房复用；排除软删除）。
    口径与详情抽屉雷达（common.js computeProfileCompleteness）一致；
    intro 取默认状态（与首页画廊展示口径一致），人际关系跨状态统计。"""
    db = get_db()
    chars = db.execute(
        "SELECT c.id, c.name, "
        "       (SELECT s.intro FROM character_states s WHERE s.character_id=c.id AND s.is_default=1 LIMIT 1) AS intro "
        "FROM characters c WHERE c.deleted=0").fetchall()
    # 完成度 7 维度批量聚合（替代逐角色 7 条 COUNT 的 N+1，模式同 _collection_cores_batch）
    # 人际/好感按 from/to 双向合并：双向各一次 GROUP BY，再减去自环行避免重复计数
    story_map = {r["character_id"]: r["n"] for r in db.execute(
        "SELECT character_id, COALESCE(SUM(LENGTH(content)),0) n FROM story_branches GROUP BY character_id")}
    tag_map = {r["character_id"]: r["n"] for r in db.execute(
        "SELECT character_id, COUNT(*) n FROM character_tags GROUP BY character_id")}
    group_map = {r["character_id"]: r["n"] for r in db.execute(
        "SELECT character_id, COUNT(*) n FROM character_groups GROUP BY character_id")}
    attr_map = {r["character_id"]: r["n"] for r in db.execute(
        "SELECT character_id, COUNT(*) n FROM character_attrs GROUP BY character_id")}
    img_map = {r["character_id"]: r["n"] for r in db.execute(
        "SELECT character_id, COUNT(*) n FROM character_images WHERE deleted=0 GROUP BY character_id")}

    def _both_dirs(table, deleted_filter=""):
        """from_id/to_id 双向计数合并为 {角色: 总数}（自环行只计一次，与 OR 语义一致）"""
        frm = {r["k"]: r["n"] for r in db.execute(
            f"SELECT from_id k, COUNT(*) n FROM {table} WHERE 1=1{deleted_filter} GROUP BY from_id")}
        to = {r["k"]: r["n"] for r in db.execute(
            f"SELECT to_id k, COUNT(*) n FROM {table} WHERE 1=1{deleted_filter} GROUP BY to_id")}
        self = {r["k"]: r["n"] for r in db.execute(
            f"SELECT from_id k, COUNT(*) n FROM {table} WHERE 1=1{deleted_filter} "
            f"AND from_id=to_id GROUP BY from_id")}
        return {k: frm.get(k, 0) + to.get(k, 0) - self.get(k, 0) for k in set(frm) | set(to) | set(self)}

    aff_map = _both_dirs("affections")
    rel_map = _both_dirs("relations", " AND deleted=0")
    out = []
    for ch in chars:
        cid = ch["id"]
        intro = ch["intro"] or ""
        dims = _profile_dims(len(re.sub(r"\s", "", intro)), story_map.get(cid, 0),
                             tag_map.get(cid, 0), group_map.get(cid, 0),
                             aff_map.get(cid, 0) + rel_map.get(cid, 0),
                             img_map.get(cid, 0), attr_map.get(cid, 0))
        out.append({
            "id": cid, "name": ch["name"] or "未命名角色",
            "score": _profile_score(dims), "dims": dims,
            "missing": [k for k, v in dims.items() if v < 1],
        })
    out.sort(key=lambda x: (x["score"], x["name"]))
    return ok({"dims": COMPLETENESS_LABELS, "characters": out,
               "avg": round(sum(x["score"] for x in out) / len(out)) if out else 0})


@bp.route("/api/characters/<int:cid>/appearances")
def api_char_appearances(cid):
    """登场章节（C-O3）：显式登记优先，回退正文自动提及；按合集分组，排除软删除。"""
    db = get_db()
    if not db.execute("SELECT 1 FROM characters WHERE id=? AND deleted=0", (cid,)).fetchone():
        return fail("角色不存在", 404)
    cols = db.execute(
        "SELECT col.id, col.name, cc.role_tag FROM collection_characters cc "
        "JOIN collections col ON col.id=cc.collection_id AND col.deleted=0 "
        "WHERE cc.character_id=? ORDER BY col.sort_order, col.id", (cid,)).fetchall()
    # 去重：collection_characters 主键含 state_id，同一角色的多个状态可各自绑定同一合集，
    # 逐行遍历会为同一合集生成多个重复分组；此处按合集 id 归并为一组，
    # 出场身份取最高档（主角 > 配角 > 路过 > 未设置），保证每个合集只出现一次
    _ROLE_PRIO = {"main": 3, "support": 2, "cameo": 1}
    uniq = {}
    col_order = []
    for r in cols:
        c = r["id"]
        if c not in uniq:
            uniq[c] = r
            col_order.append(c)
        elif _ROLE_PRIO.get(r["role_tag"] or "", 0) > _ROLE_PRIO.get(uniq[c]["role_tag"] or "", 0):
            uniq[c] = r
    cols = [uniq[c] for c in col_order]
    names = {r["id"]: r["name"] for r in db.execute(
        "SELECT id, name FROM characters WHERE deleted=0").fetchall()}
    my_name = names.get(cid, "")
    aliases = set()
    for r in db.execute("SELECT attr_value FROM character_attrs WHERE character_id=? AND attr_key='别名'",
                        (cid,)).fetchall():
        for piece in re.split(r"[、,，/;；]", r["attr_value"] or ""):
            if piece.strip():
                aliases.add(piece.strip())
    groups = []
    for col in cols:
        chs = db.execute(
            "SELECT id, title, content FROM chapters WHERE collection_id=? AND deleted=0 "
            "ORDER BY sort_order, id", (col["id"],)).fetchall()
        man = {}
        for r in db.execute(
                "SELECT chapter_id, state_id FROM collection_char_appearances "
                "WHERE collection_id=? AND character_id=?", (col["id"], cid)).fetchall():
            man.setdefault(r["chapter_id"], []).append(r["state_id"])
        entries = []
        for h in chs:
            if h["id"] in man:
                states = [db.execute("SELECT name FROM character_states WHERE id=?",
                                     (sid,)).fetchone()["name"] for sid in man[h["id"]]]
                entries.append({"chapter_id": h["id"], "title": h["title"] or "未命名章节",
                                "source": "manual", "states": states})
            elif any(t in (h["content"] or "") + (h["title"] or "") for t in ([my_name] if my_name else []) + sorted(aliases)):
                entries.append({"chapter_id": h["id"], "title": h["title"] or "未命名章节",
                                "source": "auto", "states": None})
        if entries:
            groups.append({"collection_id": col["id"], "name": col["name"] or "未命名合集",
                           "role_tag": col["role_tag"] or "", "entries": entries})
    return ok({"groups": groups})


