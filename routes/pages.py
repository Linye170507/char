# -*- coding: utf-8 -*-
"""
routes/pages.py —— 页面渲染（全部 HTML 页面与打印页）路由层（Blueprint）。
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

bp = Blueprint("pages", __name__)

@bp.route("/")
def page_index():
    return render_template("index.html")


@bp.route("/favicon.ico")
def favicon():
    """站点图标：浏览器默认请求根路径 /favicon.ico，避免控制台 404 噪声"""
    return send_file(static_fs_path("favicon.ico"),
                     mimetype="image/x-icon")


@bp.route("/relations")
def page_relations():
    return render_template("relations.html")


@bp.route("/affections")
def page_affections():
    """好感度统计页（排行榜 + 热力矩阵，浏览与编辑模式均可查看）"""
    return render_template("affections.html")


@bp.route("/world")
def page_world():
    return render_template("world.html")


@bp.route("/collections")
def page_collections():
    """故事合集列表页（多角色合集故事创作模块入口）"""
    return render_template("collections.html")


@bp.route("/collections/<int:cid>")
def page_collection_detail(cid):
    """单个合集阅读主页（章节目录 + 正文阅读；不存在时前端展示空提示）"""
    row = get_db().execute(
        "SELECT id FROM collections WHERE id=? AND deleted=0", (cid,)).fetchone()
    return render_template("collection_detail.html", collection_id=cid,
                           exists=bool(row))


@bp.route("/recent")
def page_recent():
    return render_template("recent.html")


@bp.route("/settings")
def page_settings():
    return render_template("settings.html")


@bp.route("/help")
def page_help():
    """帮助与文档页（使用说明 / 快捷键 / FAQ，浏览与编辑模式均可访问）"""
    return render_template("help.html")


@bp.route("/recycle")
def page_recycle():
    """回收站（已软删除的角色/分组/关系/资料，浏览可查看，编辑可恢复或彻底删除）"""
    return render_template("recycle.html")


@bp.route("/logs")
def page_logs():
    """系统操作日志页（关键操作审计追溯，浏览模式可查看）"""
    return render_template("logs.html")


@bp.route("/print/<int:cid>")
def page_print(cid):
    """角色档案打印页（浏览器打印 → 另存为 PDF）/ 长图导出页
    输出模块可由 ?modules=base,gallery,story,tags,aff 勾选（默认全选），
    fmt=pdf 打印样式 / fmt=img 长图下载样式（同一套内容选项）；
    ?state=<sid> 指定导出角色状态（缺省为该角色默认状态）"""
    ALLOWED = {"base", "gallery", "story", "tags", "aff", "collections", "world"}
    m = set((request.args.get("modules") or "").split(",")) & ALLOWED
    if not m:
        m = set(ALLOWED)
    fmt = request.args.get("fmt") or "pdf"
    if fmt not in ("pdf", "img"):
        fmt = "pdf"
    show_no = get_setting("show_archive_no", "1") == "1"
    db = get_db()
    row = db.execute(
        "SELECT * FROM characters WHERE id = ? AND deleted=0", (cid,)).fetchone()
    if not row:
        return render_template("print.html", char=None, char_json="null",
                               modules=m, fmt=fmt, char_collections=[],
                               state_name="", all_states=[], states_detail=None, show_no=show_no)
    # ?all=1 全部状态导出：每套状态生成完整独立章节（基础/图集/故事/标签/合集/关系好感）
    if request.args.get("all") == "1":
        states_detail = []
        for st in _state_list(cid):
            sd = char_full(row, st["id"])
            srels = []
            if "aff" in m:
                srels = [dict(r) for r in db.execute(
                    "SELECT r.*, a.name AS from_name, b.name AS to_name, "
                    "       (SELECT s4.name FROM character_states s4 WHERE s4.id=r.to_state_id) AS to_state_name "
                    "FROM relations r "
                    "LEFT JOIN characters a ON a.id=r.from_id "
                    "LEFT JOIN characters b ON b.id=r.to_id "
                    "WHERE r.deleted=0 AND ((r.from_id=? AND r.state_id=?) OR r.to_id=?) ORDER BY r.id",
                    (cid, st["id"], cid)).fetchall()]
            scol = []
            if "collections" in m:
                scol = char_collections_merged(cid, st["id"])   # 跨状态合并口径（与详情页一致）
            states_detail.append({
                "state": dict(st), "char": sd, "rels": srels,
                "char_collections": scol,
            })
        return render_template("print.html", char=None, char_json="null",
                               modules=m, fmt=fmt,
                               char_collections=[], rels=[],
                               bins=affect_bins(), state_name="",
                               all_states=_state_list(cid),
                               states_detail=states_detail, show_no=show_no)
    sid = _resolve_state_id(cid, request.args.get("state"))
    char = char_full(row, sid)
    st = db.execute(
        "SELECT name FROM character_states WHERE id=? AND character_id=?", (sid, cid)).fetchone()
    # 人物关系网络（涉及该角色的连线；出向按该状态过滤，入向按对方各自状态显示）
    rels = []
    if "aff" in m:
        rels = db.execute(
            "SELECT r.*, a.name AS from_name, b.name AS to_name, "
            "       (SELECT s4.name FROM character_states s4 WHERE s4.id=r.to_state_id) AS to_state_name "
            "FROM relations r "
            "LEFT JOIN characters a ON a.id=r.from_id "
            "LEFT JOIN characters b ON b.id=r.to_id "
            "WHERE r.deleted=0 AND ((r.from_id=? AND r.state_id=?) OR r.to_id=?) ORDER BY r.id",
            (cid, sid, cid)).fetchall()
    # 参与的故事合集：跨全部状态合并（每合集一行，优先展示与导出状态一致的绑定身份，
    # 绑定在其它状态时带 bound_state_name 供档案书标注）——与详情页【相关故事】口径一致
    char_collections = []
    if "collections" in m:
        char_collections = char_collections_merged(cid, sid)
    return render_template("print.html", char=char,
                           char_json=json.dumps(char, ensure_ascii=False),
                           modules=m, fmt=fmt, rels=rels,
                           char_collections=char_collections,
                           bins=affect_bins(),
                           state_name=(st["name"] if st else "默认状态"),
                           all_states=_state_list(cid),
                           states_detail=None, show_no=show_no)


@bp.route("/print_world/<int:wid>")
def page_print_world(wid):
    """世界观资料条目打印页（浏览器打印 → 另存为 PDF）/ 长图导出页——与角色档案 /print 同构
    输出模块可由 ?modules=meta,content,gallery,chars,cols 勾选（缺省全选）：
      meta 头部信息（分类/时间戳） / content 条目正文 / gallery 图集 / chars 关联角色 / cols 关联合集
    fmt=pdf 打印样式 / fmt=img 长图下载样式；dl=1 打开即自动执行导出"""
    ALLOWED = {"meta", "content", "gallery", "chars", "cols"}
    m = set((request.args.get("modules") or "").split(",")) & ALLOWED
    if not m:
        m = set(ALLOWED)
    fmt = request.args.get("fmt") or "pdf"
    if fmt not in ("pdf", "img"):
        fmt = "pdf"
    db = get_db()
    row = db.execute(
        "SELECT * FROM world_entries WHERE id = ? AND deleted=0", (wid,)).fetchone()
    if not row:
        return render_template("print_world.html", entry=None, images=[], chars=[],
                               cols=[], modules=m, fmt=fmt)
    entry = dict(row)
    # 图集图片（含图集名；图集与图片双软删过滤，排序与条目页一致）
    images = [dict(r) for r in db.execute(
        "SELECT i.*, a.name AS album_name FROM world_images i "
        "LEFT JOIN world_albums a ON a.id = i.album_id "
        "WHERE i.world_id=? AND i.deleted=0 AND (i.album_id IS NULL OR a.deleted=0) "
        "ORDER BY a.sort_order, a.id, i.sort_order, i.id", (wid,)).fetchall()]
    # 关联角色（与条目页「关联角色」一致，按名称排序）
    chars = [dict(r) for r in db.execute(
        "SELECT c.id, c.name, c.cover FROM characters c "
        "JOIN world_chars wc ON wc.character_id = c.id "
        "WHERE wc.world_id=? AND c.deleted=0 ORDER BY c.name", (wid,)).fetchall()]
    # 关联故事合集（软关联；与合集详情页「绑定世界观」互为镜像）
    cols = [dict(r) for r in db.execute(
        "SELECT col.id, col.name FROM collections col "
        "JOIN collection_worlds cw ON cw.collection_id = col.id "
        "WHERE cw.world_id=? AND col.deleted=0 ORDER BY col.name", (wid,)).fetchall()]
    return render_template("print_world.html", entry=entry, images=images,
                           chars=chars, cols=cols, modules=m, fmt=fmt)


@bp.route("/print_collection/<int:cid>")
def page_print_collection(cid):
    """合集章节打印页（打印 → 另存 PDF）/ 长图导出页
    ?ch=<chid> 单章 / all=1 全组合并；fmt=pdf 打印样式 / fmt=img 长图样式；dl=1 自动执行"""
    fmt = request.args.get("fmt") or "pdf"
    if fmt not in ("pdf", "img"):
        fmt = "pdf"
    col = _active_collection(cid)
    if not col:
        return render_template("print_collection.html", col=None, chapters=[], fmt=fmt, cast=[], worlds=[])
    col = dict(col)
    db = get_db()
    # 登场角色清单：绑定「角色+角色状态」条目及各自出场身份（按用户调整后的展示顺序）
    cast = [dict(r) for r in db.execute(
        "SELECT c.id, c.name, cc.state_id AS state_id, "
        "       CASE WHEN s.is_default=1 THEN NULL ELSE s.name END AS state_name, "
        "       cc.role_tag AS role_tag FROM characters c "
        "JOIN collection_characters cc ON cc.character_id=c.id "
        "LEFT JOIN character_states s ON s.id = cc.state_id "
        "WHERE cc.collection_id=? AND c.deleted=0 ORDER BY cc.sort_order, cc.rowid", (cid,)).fetchall()]
    # 绑定世界观清单（软关联索引；与合集详情页「绑定世界观」一致）
    worlds = [dict(r) for r in db.execute(
        "SELECT w.title, w.category FROM world_entries w "
        "JOIN collection_worlds cw ON cw.world_id = w.id "
        "WHERE cw.collection_id=? AND w.deleted=0 ORDER BY w.title", (cid,)).fetchall()]
    ch_id = request.args.get("ch")
    chapters = []
    if ch_id:
        ch = db.execute(
            "SELECT title, content FROM chapters WHERE id=? AND collection_id=? AND deleted=0",
            (int(ch_id) if ch_id.isdigit() else -1, cid)).fetchone()
        if ch:
            chapters = [dict(ch)]
    if not chapters:
        chapters = [dict(r) for r in db.execute(
            "SELECT title, content FROM chapters WHERE collection_id=? AND deleted=0 "
            "ORDER BY sort_order, id", (cid,)).fetchall()]
    # 千章分卷/分段保护（单章导出不受影响）：
    #   fmt=pdf：>PDF_VOL_CHAPTERS 强制分卷渲染（?vol=N 选卷，缺省第 1 卷）；
    #   fmt=img：按 IMG_SEG_CHAPTERS 分段，模板渲染多个 .print-sheet，导出脚本逐段截图下载
    total_vols = v = 0
    seg = chapters
    if fmt == "pdf" and len(chapters) > PDF_VOL_CHAPTERS:
        total_vols = (len(chapters) + PDF_VOL_CHAPTERS - 1) // PDF_VOL_CHAPTERS
        try:
            v = int(request.args.get("vol") or 0)
        except (TypeError, ValueError):
            v = 0
        if not (1 <= v <= total_vols):
            v = 1
        seg = chapters[(v - 1) * PDF_VOL_CHAPTERS: v * PDF_VOL_CHAPTERS]
    elif fmt == "img" and len(chapters) > IMG_SEG_CHAPTERS:
        total_vols = (len(chapters) + IMG_SEG_CHAPTERS - 1) // IMG_SEG_CHAPTERS
        v = 1   # 长图模式不分卷选段：模板按段渲染，导出脚本逐段输出
        seg = chapters
    img_chunks = None
    if fmt == "img" and len(seg) > IMG_SEG_CHAPTERS:
        img_chunks = [seg[i:i + IMG_SEG_CHAPTERS] for i in range(0, len(seg), IMG_SEG_CHAPTERS)]
    return render_template("print_collection.html", col=col, chapters=seg, fmt=fmt, cast=cast,
                           worlds=worlds,
                           vol_info={"v": v, "total": total_vols} if (fmt == "pdf" and total_vols > 1) else None,
                           img_chunks=img_chunks)


@bp.route("/dashboard")
def page_dashboard():
    """书房总览页（X-1）：全站数据聚合第一屏"""
    return render_template("dashboard.html")


