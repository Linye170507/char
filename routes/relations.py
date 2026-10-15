# -*- coding: utf-8 -*-
"""
routes/relations.py —— 人物关系网络（统一边聚合 / 连线颜色 / 共同出场）路由层（Blueprint）。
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

bp = Blueprint("relations", __name__)

@bp.route("/api/relations/unified", methods=["GET"])
def api_relations_unified():
    """关系统一视图（只读聚合，供人物关系页网络图/列表/导出消费）：
    手工 relations ∪ 档案好感（affections）按无向对键合并为 UnifiedEdge。
    · 派生边实时计算，不落库、不回写（单向派生架构）；
    · state=<状态id>：derived 仅取该状态（好感记录的 from 端归属状态）；
      state=all / 缺省：聚合全部状态；
    · 手工边端点角色已软删除时保留灰显（gray=true，名称经 LEFT JOIN 兜底）——
      注意常规软删流程（soft_delete_character）会级联置 relations.deleted=1 使
      边直接隐藏，此灰显仅为绕过级联的直插/历史脏数据兜底，常规数据流不可达；
      好感两端任一角色已删除即不派生；
    · from_id == to_id 的自环数据过滤。"""
    db = get_db()
    state = (request.args.get("state") or "all").strip()
    state_id = None
    if state != "all":
        if not state.isdigit():
            return fail("无效的状态参数（应为状态 id 或 all）", 400)
        state_id = int(state)

    # 角色清单（未删除）：默认状态 + 状态列表，一次给足前端
    # 状态列表批量预取（单次查询按角色分组，替代逐角色 N+1 查询；
    # 全局按 sort_order, id 排序后分组，组内相对顺序与逐角色查询一致）
    states_by_char = {}
    for s in db.execute(
            "SELECT id, character_id, name, is_default FROM character_states "
            "ORDER BY sort_order, id").fetchall():
        states_by_char.setdefault(s["character_id"], []).append(
            {"id": s["id"], "name": s["name"], "is_default": s["is_default"]})
    chars_out, char_map = [], {}
    for c in db.execute(
            "SELECT c.id, c.name, cs.status AS def_status, cs.id AS def_sid "
            "FROM characters c "
            "LEFT JOIN character_states cs ON cs.character_id = c.id AND cs.is_default = 1 "
            "WHERE c.deleted = 0 ORDER BY c.name").fetchall():
        sts = states_by_char.get(c["id"], [])
        item = {"id": c["id"], "name": c["name"],
                "status": c["def_status"] or "unknown", "states": sts}
        chars_out.append(item)
        char_map[c["id"]] = item

    edges = {}
    # 行内改色覆盖映射（settings.rel_edge_colors：{pairKey: "#hex"}）
    try:
        color_overrides = json.loads(get_setting("rel_edge_colors", "") or "")
    except (ValueError, TypeError):
        color_overrides = {}
    if not isinstance(color_overrides, dict):
        color_overrides = {}

    def edge_of(x_id, y_id):
        lo, hi = min(x_id, y_id), max(x_id, y_id)
        key = "%d:%d" % (lo, hi)
        if key not in edges:
            edges[key] = {"pairKey": key, "aId": lo, "bId": hi, "manual": None, "a2b": [], "b2a": []}
        return edges[key]

    # 手工关系（未删除；端点已删除时保留灰显，名称经 LEFT JOIN 仍可得）
    for r in db.execute(
            "SELECT r.*, fa.name AS fa_name, fa.deleted AS fa_del, "
            "       fb.name AS fb_name, fb.deleted AS fb_del "
            "FROM relations r "
            "LEFT JOIN characters fa ON fa.id = r.from_id "
            "LEFT JOIN characters fb ON fb.id = r.to_id "
            "WHERE r.deleted = 0").fetchall():
        if r["from_id"] == r["to_id"]:
            app.logger.warning("relations 自环数据已过滤: id=%s", r["id"])
            continue
        e = edge_of(r["from_id"], r["to_id"])
        cand = {"id": r["id"], "description": r["description"],
                "color": r["color"],
                "bidirectional": bool(r["bidirectional"]),
                "from_id": r["from_id"], "to_id": r["to_id"],
                "state_id": r["state_id"], "to_state_id": r["to_state_id"],
                "from_name": r["fa_name"] or "角色#%d" % r["from_id"],
                "to_name": r["fb_name"] or "角色#%d" % r["to_id"]}
        cur = e["manual"]
        # 主边选择：双向标志优先，其次 id 较小者；胜出者作为主边输出并携带
        # hoverExtra 提示（落选边不进输出，其存在仅经主边的提示体现）
        if cur is None or (cand["bidirectional"] and not cur["bidirectional"]) or \
                (cand["bidirectional"] == cur["bidirectional"] and cand["id"] < cur["id"]):
            if cur is not None:
                cand["hoverExtra"] = "另有其他手工关系（同对角色）"
            e["manual"] = cand
        else:
            cur["hoverExtra"] = "另有其他手工关系（同对角色）"

    # 档案好感派生（两端角色均未删除；按状态裁剪）
    aff_sql = ("SELECT a.id, a.from_id, a.to_id, a.state_id, a.to_state_id, a.value, a.note, a.rel_group, "
               "       fs.name AS state_name, ts.name AS to_state_name "
               "FROM affections a "
               "JOIN characters fc ON fc.id = a.from_id AND fc.deleted = 0 "
               "JOIN characters tc ON tc.id = a.to_id AND tc.deleted = 0 "
               "LEFT JOIN character_states fs ON fs.id = a.state_id "
               "LEFT JOIN character_states ts ON ts.id = a.to_state_id")
    args = []
    if state_id is not None:
        aff_sql += " WHERE a.state_id = ?"
        args.append(state_id)
    aff_sql += " ORDER BY a.id"
    for a in db.execute(aff_sql, args).fetchall():
        if a["from_id"] == a["to_id"]:
            app.logger.warning("affections 自环数据已过滤: id=%s", a["id"])
            continue
        e = edge_of(a["from_id"], a["to_id"])
        rec = {"aid": a["id"], "value": a["value"], "note": a["note"],
               "rel_group": a["rel_group"] or "其他",
               "state_id": a["state_id"], "to_state_id": a["to_state_id"],
               "stateName": a["state_name"], "toStateName": a["to_state_name"]}
        (e["a2b"] if a["from_id"] == e["aId"] else e["b2a"]).append(rec)

    # 组装输出（含灰显判定与名称兜底）
    out = []
    for key in sorted(edges):
        e = edges[key]
        ca, cb = char_map.get(e["aId"]), char_map.get(e["bId"])
        m = e["manual"]
        a_name, b_name = (ca or {}).get("name"), (cb or {}).get("name")
        gray = (ca is None) or (cb is None)
        if gray and m:
            if e["aId"] == m["from_id"]:
                a_name = a_name or m["from_name"]
                b_name = b_name or m["to_name"]
            else:
                a_name = a_name or m["to_name"]
                b_name = b_name or m["from_name"]
        a_name = a_name or "角色#%d" % e["aId"]
        b_name = b_name or "角色#%d" % e["bId"]
        has_manual = m is not None
        has_derived = bool(e["a2b"] or e["b2a"])
        group = (e["a2b"] or e["b2a"] or [{}])[0].get("rel_group")
        # 行内改色覆盖（用户在关系列表行首取色器设置的 pairKey 级颜色）：
        # 最高优先级，保证"列表改色 → 网络图对应连线同步换色"所见即所得
        override = color_overrides.get(key)
        eff_color = (override or
                     (m["color"] if has_manual and m["color"] else None) or
                     (_rel_group_color(group) if has_derived else None) or FALLBACK_COLOR)
        out.append({
            "pairKey": key, "aId": e["aId"], "bId": e["bId"],
            "aName": a_name, "bName": b_name,
            "aStatus": (ca or {}).get("status"), "bStatus": (cb or {}).get("status"),
            "manual": m,
            "derived": {"a2b": e["a2b"] or None, "b2a": e["b2a"] or None},
            "effBidirectional": bool((has_manual and m["bidirectional"]) or (e["a2b"] and e["b2a"])),
            "effColor": eff_color,
            "colorOverride": override or None,
            "source": "mixed" if has_manual and has_derived else ("manual" if has_manual else "derived"),
            "gray": gray,
        })
    return ok({"chars": chars_out, "edges": out})


@bp.route("/api/relations/edge-colors", methods=["PUT"])
@require_edit
def api_relation_edge_color():
    """关系连线行内改色（按无向对键 pairKey 存储于设置表，派生/混合边实时生效）：
    {pairKey: "a:b", color: "#hex"} 写入；color 传空串/null = 恢复默认配色"""
    b = load_json()
    key = str(b.get("pairKey") or "").strip()
    if not re.fullmatch(r"\d+:\d+", key):
        return fail("无效的关系对键")
    color = norm_hex_color(b.get("color"))
    if b.get("color") and not color:
        return fail("无效的颜色值")
    try:
        overrides = json.loads(get_setting("rel_edge_colors", "") or "")
    except (ValueError, TypeError):
        overrides = {}
    if not isinstance(overrides, dict):
        overrides = {}
    if color:
        overrides[key] = color
        msg = "连线颜色已更新并同步到网络图"
    else:
        overrides.pop(key, None)
        msg = "已恢复默认连线颜色"
    set_setting("rel_edge_colors", json.dumps(overrides, ensure_ascii=False))
    return ok(msg=msg)


@bp.route("/api/relations/coappear")
def api_relations_coappear():
    """共同出场频次（R-N2）：返回 (char_a, char_b, count) 对列表。
    · collection_ids 可选（逗号分隔）：限定统计的合集范围；缺省=全部合集
    · 出场判定：collection_char_appearances 显式登记优先；该章无任何登记时
      回退正文自动提及统计（沿用提及索引既有约定）
    · SQL/服务端一次聚合，前端零逐章扫描"""
    col_ids = []
    for x in (nv(request.args.get("collection_ids")) or "").split(","):
        try:
            col_ids.append(int(x))
        except ValueError:
            pass
    db = get_db()
    ph = ("IN (%s)" % ",".join("?" * len(col_ids))) if col_ids else "NOT NULL"
    chapters = db.execute(
        "SELECT id, collection_id FROM chapters WHERE deleted=0 AND collection_id %s" % ph,
        col_ids if col_ids else ()).fetchall()
    ch_ids = [r["id"] for r in chapters]
    if not ch_ids:
        return ok({"pairs": []})
    # 出场矩阵：chapter → set(char_ids)
    presence = {}
    reg_rows = db.execute(
        "SELECT chapter_id, character_id FROM collection_char_appearances "
        "WHERE chapter_id IN (%s)" % ",".join("?" * len(ch_ids)), ch_ids).fetchall()
    manual_chapters = {r["chapter_id"] for r in reg_rows}
    for r in reg_rows:
        presence.setdefault(r["chapter_id"], set()).add(r["character_id"])
    # 自动提及回退：仅统计「该章无任何显式登记」的章节（沿用提及索引约定）
    auto_chapters = [c for c in ch_ids if c not in manual_chapters]
    if auto_chapters:
        col_of = {r["id"]: r["collection_id"] for r in chapters}
        chars = db.execute(
            "SELECT DISTINCT cc.character_id, c.name, cc.collection_id "
            "FROM collection_characters cc JOIN characters c ON c.id=cc.character_id AND c.deleted=0 "
            "WHERE cc.collection_id %s" % ph,
            col_ids if col_ids else ()).fetchall()
        alias = {}
        # W4 修复（2026-10-10）：别名按「、,，/;；」分隔符录入是存储约定；切分残留的
        # 单字碎片（如「红/蓝巾」→「红」）以子串匹配正文会大量误命中，仅对真实发生
        # 切分的值要求片段 ≥2 字；未含分隔符的整值（含合法单字别名）原样保留不回退
        for r in db.execute(
                "SELECT character_id, attr_value FROM character_attrs WHERE attr_key='别名'").fetchall():
            val = (r["attr_value"] or "").strip()
            if not val:
                continue
            parts = re.split(r"[、,，/;；]", val)
            if len(parts) == 1:
                alias.setdefault(r["character_id"], set()).add(val)
            else:
                for piece in parts:
                    piece = piece.strip()
                    if len(piece) >= 2:
                        alias.setdefault(r["character_id"], set()).add(piece)
        terms = []
        for ch in chars:
            for t in [ch["name"]] + sorted(alias.get(ch["character_id"], set())):
                if t:
                    terms.append((t, ch["character_id"], ch["collection_id"]))
        terms.sort(key=lambda x: len(x[0]), reverse=True)
        contents = db.execute(
            "SELECT id, title, content FROM chapters WHERE id IN (%s)" % ",".join("?" * len(auto_chapters)),
            auto_chapters).fetchall()
        for r in contents:
            text = (r["content"] or "") + "\n" + (r["title"] or "")
            col_id = col_of.get(r["id"])
            hit = set()
            for t, owner, tcol in terms:
                if tcol == col_id and t in text:
                    hit.add(owner)
            if len(hit) >= 1:
                presence[r["id"]] = hit
    # 两两同框计数
    counts = {}
    for _, hit in presence.items():
        arr = sorted(hit)
        for i in range(len(arr)):
            for j in range(i + 1, len(arr)):
                k = _pair_key(arr[i], arr[j])
                counts[k] = counts.get(k, 0) + 1
    names = {r["id"]: r["name"] for r in db.execute("SELECT id, name FROM characters").fetchall()}
    pairs = [{"a": k[0], "b": k[1], "count": v,
              "a_name": names.get(k[0], "?"), "b_name": names.get(k[1], "?")}
             for k, v in sorted(counts.items(), key=lambda x: -x[1])]
    return ok({"pairs": pairs})


