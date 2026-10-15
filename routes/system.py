# -*- coding: utf-8 -*-
"""
routes/system.py —— 系统与运维（设置 / 备份恢复 / 回收站 / 日志 / 搜索 / 书房 / 维护）路由层（Blueprint）。
由重构脚本自 app.py 按域机械迁出：函数体与原实现完全一致，仅装饰器由
@app.route(...) 改为 @bp.route(...)。共享设施（get_db / _resolve_state_id /
char_full / replace_albums 等）经下方「命名空间引导」自 core 按原名引用。
"""
from flask import Blueprint, Response, abort, jsonify, make_response, \
    redirect, render_template, request, send_file, session, url_for

from urllib.parse import quote

import core as _core

# —— 命名空间引导：把 core 的全部公共与私有设施注入本模块命名空间，
#    迁入的函数体无需任何改动即可按原名调用。core 在自身导入尾部才加载
#    本包，此处拿到的是已完成初始化的 core 模块（无循环导入问题）。
for _n in dir(_core):
    if not _n.startswith("__"):
        globals().setdefault(_n, getattr(_core, _n))

bp = Blueprint("system", __name__)

@bp.route("/api/settings", methods=["GET", "POST"])
def api_settings():
    """读取系统设置；POST 仅允许切换 view_mode / edit_mode（其余须走 /api/system）"""
    if request.method == "GET":
        stored = get_setting("edit_password", "")
        resp = ok({
            "view_mode": get_setting("view_mode", "grid"),
            "edit_mode": get_setting("edit_mode", "0"),
            "has_password": bool(stored),
            "system_name": get_setting("system_name", "角色档案展柜系统") or "角色档案展柜系统",
            "system_subtitle": get_setting("system_subtitle", ""),
            "spoiler_default": get_setting("spoiler_default", "0"),
            "show_archive_no": get_setting("show_archive_no", "1"),
            "snapshot_limit": get_setting("snapshot_limit", "30"),
            "autobackup_on": get_setting("autobackup_on", "0"),
            "autobackup_dir": get_setting("autobackup_dir", ""),
            "backup_keep": get_setting("backup_keep", "10"),
            "affect_bins": affect_bins(),            # 好感度区间标签（文字/范围/配色）
            "affect_groups": affect_groups(),        # 人际关系分组名称
        })
        resp.headers["Cache-Control"] = "no-store"   # 设置必须实时读取，防止模式切换后读到缓存旧值
        return resp
    b = load_json()
    key, value = b.get("key"), b.get("value")
    if key == "view_mode":
        if value not in ("grid", "list", "waterfall", "storygroups"):
            return fail("无效的视图模式")
        set_setting(key, value)
        return ok()
    if key == "edit_mode":
        if value not in ("0", "1"):
            return fail("无效的模式值")
        if value == "1":
            # 进入编辑模式：若设置了密码，必须先通过 /api/unlock 解锁
            if get_setting("edit_password", "") and not session.get("unlocked"):
                return fail("需要先输入编辑密码解锁", 403)
        else:
            # 退出编辑模式时清除解锁状态（下次进入需重新输入密码）
            session.pop("unlocked", None)
        set_setting(key, value)
        return ok()
    return fail("未知设置项")


@bp.route("/api/unlock", methods=["POST"])
def api_unlock():
    """编辑模式密码解锁：未设置密码时直接通过"""
    b = load_json()
    stored = get_setting("edit_password", "")
    if not stored:
        session["unlocked"] = True
        return ok(True)
    if hashlib.sha256((b.get("password") or "").encode("utf-8")).hexdigest() == stored:
        session["unlocked"] = True
        return ok(True)
    return fail("密码错误", 403)


@bp.route("/api/group-members", methods=["GET", "POST"])
@require_edit
def api_group_member_admin():
    """故事分组成员管理（按角色「默认状态」归属维度）：
    GET  ?gid=       → 该分组下的成员 [{id, name, cover}]
    POST {add:[{cid,gid}], remove:[{cid,gid}]}
                     → 批量加入 / 移除（写入或删除角色默认状态的归属行；
                       其他状态的分组归属不受影响，保持状态独立原则）
    鉴权：require_edit 仅拦截 POST（写方法），浏览模式下 GET 仍可读，全站策略一致"""
    db = get_db()
    if request.method == "GET":
        gid = request.args.get("gid", type=int)
        if not gid or not db.execute("SELECT 1 FROM story_groups WHERE id=?", (gid,)).fetchone():
            return fail("分组不存在", 404)
        rows = db.execute(
            "SELECT c.id, c.name, s.cover "
            "FROM character_groups cg "
            "JOIN characters c ON c.id = cg.character_id AND c.deleted = 0 "
            "JOIN character_states s ON s.character_id = c.id AND s.is_default = 1 "
            "WHERE cg.group_id = ? AND cg.state_id = s.id "
            "ORDER BY c.name", (gid,)).fetchall()
        return ok([dict(r) for r in rows])
    b = load_json()

    def _do(xdb):
        def default_sid(cid):
            r = xdb.execute(
                "SELECT id FROM character_states WHERE character_id=? AND is_default=1", (cid,)).fetchone()
            return r["id"] if r else None
        for item in (b.get("remove") or []):
            try:
                cid, gid = int(item.get("cid")), int(item.get("gid"))
            except (TypeError, ValueError):
                continue
            sid = default_sid(cid)
            if sid is not None:
                xdb.execute(
                    "DELETE FROM character_groups WHERE character_id=? AND group_id=? AND state_id=?",
                    (cid, gid, sid))
        for item in (b.get("add") or []):
            try:
                cid, gid = int(item.get("cid")), int(item.get("gid"))
            except (TypeError, ValueError):
                continue
            if not xdb.execute("SELECT 1 FROM story_groups WHERE id=?", (gid,)).fetchone():
                continue
            if not xdb.execute("SELECT 1 FROM characters WHERE id=? AND deleted=0", (cid,)).fetchone():
                continue
            sid = default_sid(cid)
            if sid is None:
                continue
            xdb.execute(
                "INSERT OR IGNORE INTO character_groups(character_id, state_id, group_id, sort_order, disp_order) "
                "SELECT ?, ?, ?, "
                "(SELECT COALESCE(MAX(sort_order), -1) + 1 FROM character_groups WHERE group_id = ?), "
                "(SELECT COALESCE(MAX(disp_order), -1) + 1 FROM character_groups WHERE character_id=? AND state_id=?)",
                (cid, sid, gid, gid, cid, sid))

    run_tx(_do)
    add_log("update", "character", None, "调整故事分组成员（加入 %d / 移除 %d）" %
            (len(b.get("add") or []), len(b.get("remove") or [])))
    return ok(msg="分组成员已更新")


@bp.route("/api/system", methods=["POST"])
@require_edit
def api_system():
    """系统设置（仅编辑模式）：自定义档案集名称 / 副标题 / 编辑密码 / 全局剧透默认状态"""
    b = load_json()
    if "system_name" in b:
        name = (b.get("system_name") or "").strip()
        set_setting("system_name", name or "角色档案展柜系统")   # 空值回退默认名称
    if "system_subtitle" in b:
        set_setting("system_subtitle", nv(b.get("system_subtitle")) or "")
    if "spoiler_default" in b:
        # 全局剧透默认状态：1=默认全部显示 0=默认遮挡（仅影响从未手动切换过的浏览器）
        set_setting("spoiler_default", "1" if str(b.get("spoiler_default")) == "1" else "0")
    if "show_archive_no" in b:
        # 档案编号显示开关：1=首页角色卡与打印/长图显示 No.xx（0=隐藏；打印值用自定义档案编号，未设置回退角色 ID）
        set_setting("show_archive_no", "1" if str(b.get("show_archive_no")) == "1" else "0")
    if "snapshot_limit" in b:
        # 版本快照保留上限（1~200，非法值回退 30）
        try:
            lim = max(1, min(200, int(str(b.get("snapshot_limit")).strip())))
        except (TypeError, ValueError):
            lim = 30
        set_setting("snapshot_limit", str(lim))
    if "autobackup_on" in b:
        set_setting("autobackup_on", "1" if str(b.get("autobackup_on")) == "1" else "0")
    if "autobackup_dir" in b:
        # 自动备份目录：允许为空（回退默认 backups/）；仅做去空格，不强制创建
        set_setting("autobackup_dir", (b.get("autobackup_dir") or "").strip())
    if "backup_keep" in b:
        try:
            keep = max(1, min(500, int(str(b.get("backup_keep")).strip())))
        except (TypeError, ValueError):
            keep = 10
        set_setting("backup_keep", str(keep))
    if "affect_bins" in b:
        # 好感度区间标签：校验各区间为 {label, min, max, color} 并排序后保存
        bins = [x for x in (b.get("affect_bins") or []) if isinstance(x, dict)]
        clean = []
        for x in bins:
            try:
                mn, mx = int(x.get("min")), int(x.get("max"))
            except (TypeError, ValueError):
                continue
            if not (1 <= mn <= mx <= 100):
                continue
            clean.append({"label": (x.get("label") or "").strip() or "区间",
                          "min": mn, "max": mx,
                          "color": (x.get("color") or FALLBACK_COLOR).strip()})
        if clean and clean[-1]["max"] < 100:
            clean[-1]["max"] = 100
        if clean:
            clean.sort(key=lambda x: x["min"])
            set_setting("affect_bins", json.dumps(clean, ensure_ascii=False))
    if "affect_groups" in b:
        # 人际关系分组名称：去重去空，至少保留一个
        groups = []
        for x in (b.get("affect_groups") or []):
            g = str(x).strip()
            if g and g not in groups:
                groups.append(g)
        if groups:
            set_setting("affect_groups", json.dumps(groups, ensure_ascii=False))
    if b.get("clear_password"):
        set_setting("edit_password", "")
    elif "edit_password" in b and b["edit_password"]:
        set_setting("edit_password",
                    hashlib.sha256(b["edit_password"].encode("utf-8")).hexdigest())
    return ok({
        "system_name": get_setting("system_name", "角色档案展柜系统"),
        "system_subtitle": get_setting("system_subtitle", ""),
        "spoiler_default": get_setting("spoiler_default", "0"),
        "show_archive_no": get_setting("show_archive_no", "1"),
        "has_password": bool(get_setting("edit_password", "")),
    }, msg="系统设置已保存")


@bp.route("/api/maintenance/chapter-images", methods=["GET"])
@require_edit
def api_chapter_img_orphans():
    """孤儿章节插图扫描（设置区管理入口）：未被任何引用（章节正文/封面/角色图/分组封面，
    含软删除章节与克隆共享）且超过 7 天保护期的文件才进入删除候选"""
    candidates, protected = _chapter_img_orphans()
    return ok({"candidates": candidates, "protected": protected,
               "grace_days": ORPHAN_GRACE_DAYS})


@bp.route("/api/maintenance/chapter-images/purge", methods=["POST"])
@require_edit
def api_chapter_img_purge():
    """删除孤儿章节插图：服务端重新执行引用比对 + 保护期校验，绝不信客户端清单"""
    paths = [p for p in (load_json() or {}).get("paths") or [] if isinstance(p, str)]
    if not paths:
        return fail("未提供删除清单")
    candidates, _ = _chapter_img_orphans()
    safe_names = {c["path"].rsplit("/", 1)[-1] for c in candidates}
    deleted, skipped = [], []
    for p in paths:
        name = p.rsplit("/", 1)[-1]
        if not p.startswith("uploads/chapters/") or name not in safe_names:
            skipped.append(p)   # 仍有引用 / 保护期内 / 非法路径 → 拒删
            continue
        full = os.path.join(UPLOAD_DIR, "chapters", name)
        try:
            os.remove(full)
            deleted.append(p)
        except OSError:
            skipped.append(p)
    if deleted:
        add_log("purge", "system", None, "清理 %d 个未引用章节插图文件" % len(deleted))
    return ok({"deleted": deleted, "skipped": skipped},
              msg="已删除 %d 个孤儿插图" % len(deleted) if deleted else "没有可删除的文件")


@bp.route("/api/recent")
def api_recent():
    """最近浏览记录（按角色去重，取最近 30 名；不含回收站角色；封面/状态按默认状态）"""
    rows = get_db().execute(
        "SELECT c.id, c.name, s.cover AS cover, s.status AS status, s.intro AS intro, "
        "       MAX(v.visited_at) AS last_visit "
        "FROM visit_logs v JOIN characters c ON c.id = v.character_id "
        "LEFT JOIN character_states s ON s.character_id = c.id AND s.is_default=1 "
        "WHERE c.deleted=0 GROUP BY c.id ORDER BY last_visit DESC LIMIT 30").fetchall()
    # 无默认状态封面时回退图集首图（与首页 cover_eff 口径一致，避免旧版羊皮纸占位）
    out = []
    for r in rows:
        d = dict(r)
        if not d["cover"]:
            d["cover"] = _core.first_album_image(d["id"])
        out.append(d)
    return ok(out)


@bp.route("/api/recent/delete", methods=["POST"])
def api_recent_delete():
    """
    批量删除浏览记录（按角色 ID 勾选删除）。
    · 物理彻底删除，不进入回收站、不生成版本快照、删除后无法恢复
    · 浏览模式与编辑模式均可执行（历史管理不要求编辑权限）
    """
    ids = []
    for x in (load_json() or {}).get("ids") or []:
        try:
            ids.append(int(x))
        except (TypeError, ValueError):
            pass
    if not ids:
        return fail("未选择任何浏览记录")
    db = get_db()
    marks = ",".join("?" * len(ids))
    cur = db.execute(
        f"DELETE FROM visit_logs WHERE character_id IN ({marks})", ids)
    db.commit()
    add_log("delete", "recent", None,
            "彻底删除 %d 名角色的浏览记录（不可恢复）" % cur.rowcount)
    return ok({"count": cur.rowcount},
              msg="已彻底删除 %d 条浏览记录（不可恢复）" % cur.rowcount)


@bp.route("/api/recent/clear", methods=["POST"])
def api_recent_clear():
    """清空全部浏览记录（物理彻底删除，不可恢复；浏览/编辑模式均可执行）"""
    db = get_db()
    cur = db.execute("DELETE FROM visit_logs")
    db.commit()
    add_log("delete", "recent", None,
            "清空全部浏览记录 %d 条（不可恢复）" % cur.rowcount)
    return ok({"count": cur.rowcount},
              msg="已清空全部 %d 条浏览记录（不可恢复）" % cur.rowcount)


@bp.route("/api/batch", methods=["POST"])
@require_edit
def api_batch():
    b = load_json()
    ids = []
    for x in (b.get("ids") or []):
        try:
            ids.append(int(x))
        except (TypeError, ValueError):
            pass
    action = b.get("action")
    if not ids:
        return fail("未选择任何角色，请先勾选角色卡片")
    LOOK = ("add_tag", "remove_tag", "add_group", "remove_group",
            "pin", "unpin", "set_status", "delete")
    if action not in LOOK:
        return fail("未知的批量操作")
    db = get_db()
    n = len(ids)

    if action == "delete":
        cnt = 0
        names = []
        for cid in ids:
            row = db.execute(
                "SELECT name FROM characters WHERE id = ? AND deleted=0", (cid,)).fetchone()
            if row:
                soft_delete_character(cid)
                cnt += 1
                names.append(row["name"])
        if cnt:
            preview = "、".join(names[:5]) + ("…" if len(names) > 5 else "")
            add_log("batch", "character", None,
                    "批量删除 %d 名角色（已移入回收站）：%s" % (cnt, preview))
        return ok({"count": cnt}, msg=f"已将 {cnt} 名角色移入回收站")

    def _do(_db):
        if action == "pin":
            for cid in ids:
                _db.execute("UPDATE characters SET pinned=1, updated_at=? WHERE id=? AND deleted=0",
                            (now_str(), cid))
        elif action == "unpin":
            for cid in ids:
                _db.execute("UPDATE characters SET pinned=0, updated_at=? WHERE id=? AND deleted=0",
                            (now_str(), cid))
        elif action == "set_status":
            status = b.get("status")
            if status not in STATUS_LIST:
                raise ValueError("无效的状态值")
            for cid in ids:
                # 状态展示读取 character_states.status（char_summary），遗留列 characters.status 同步维护
                _db.execute(
                    "UPDATE character_states SET status=?, updated_at=? WHERE id=("
                    " SELECT s.id FROM character_states s WHERE s.character_id=?"
                    " ORDER BY s.is_default DESC, s.id LIMIT 1)",
                    (status, now_str(), cid))
                _db.execute("UPDATE characters SET status=?, updated_at=? WHERE id=? AND deleted=0",
                            (status, now_str(), cid))
        elif action in ("add_tag", "remove_tag"):
            tid = b.get("tag_id")
            if not tid:
                raise ValueError("请先选择要操作的标签")
            # 标签挂在角色状态维度（character_tags 主键含 state_id，展示端按默认状态读取），
            # 必须写入/删除「该角色默认状态」的行——漏写 state_id 会落为 0（不可见脏行）
            if action == "add_tag":
                for cid in ids:
                    _db.execute(
                        "INSERT OR IGNORE INTO character_tags(character_id, state_id, tag_id) "
                        "SELECT ?, (SELECT s.id FROM character_states s WHERE s.character_id=?"
                        " ORDER BY s.is_default DESC, s.id LIMIT 1), ?"
                        " WHERE EXISTS (SELECT 1 FROM characters WHERE id=? AND deleted=0)",
                        (cid, cid, tid, cid))
            else:
                for cid in ids:
                    _db.execute(
                        "DELETE FROM character_tags WHERE character_id=? AND tag_id=? AND state_id=("
                        " SELECT s.id FROM character_states s WHERE s.character_id=?"
                        " ORDER BY s.is_default DESC, s.id LIMIT 1)",
                        (cid, tid, cid))
        elif action in ("add_group", "remove_group"):
            gid = b.get("group_id")
            if not gid:
                raise ValueError("请先选择要操作的分组")
            # 分组同挂角色状态维度（character_groups 主键含 state_id，展示端按默认状态读取），
            # 写入/删除必须落在「该角色默认状态」的行——漏写 state_id 会落为 0（不可见脏行）
            if action == "add_group":
                for cid in ids:
                    _db.execute(
                        "INSERT OR IGNORE INTO character_groups(character_id, state_id, group_id, sort_order) "
                        "SELECT ?, (SELECT s.id FROM character_states s WHERE s.character_id=?"
                        " ORDER BY s.is_default DESC, s.id LIMIT 1), ?,"
                        " (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM character_groups WHERE group_id = ?)"
                        " WHERE EXISTS (SELECT 1 FROM characters WHERE id=? AND deleted=0)",
                        (cid, cid, gid, gid, cid))
            else:
                for cid in ids:
                    _db.execute(
                        "DELETE FROM character_groups WHERE character_id=? AND group_id=? AND state_id=("
                        " SELECT s.id FROM character_states s WHERE s.character_id=?"
                        " ORDER BY s.is_default DESC, s.id LIMIT 1)",
                        (cid, gid, cid))

    try:
        run_tx(_do)
    except ValueError as e:
        return fail(str(e))
    except sqlite3.Error:
        return fail("批量操作失败，请稍后重试")
    ACTION_CN = {"add_tag": "批量加标签", "remove_tag": "批量移除标签",
                 "add_group": "批量加入分组", "remove_group": "批量移出分组",
                 "pin": "批量置顶", "unpin": "批量取消置顶", "set_status": "批量设置状态"}
    add_log("batch", "character", None, "%s（%d 名角色）" % (ACTION_CN.get(action, "批量操作"), n))
    return ok({"count": n}, msg=f"批量操作完成（{n} 名角色）")


@bp.route("/api/backup/export")
def api_backup_export():
    """一键备份导出：全量 JSON + 图片资源打包为 zip（浏览模式也可导出）"""
    data, _ = build_backup_package()
    # 备份 zip 文件名同步使用自定义系统名称
    fname = f"{safe_download_name(get_setting('system_name'))}_备份_{datetime.now().strftime('%Y%m%d_%H%M%S')}.zip"
    add_log("export", "system", None, "导出全量备份包：%s" % fname)
    # 落盘临时文件后流式发送：响应体用生成器分块读盘（响应阶段不再持有整包内存副本），
    # 生成器读毕即焚临时文件（finally 兜底客户端断连场景，不依赖 close 回调链，
    # 规避 Windows「句柄未释放不可删」的竞态）
    tmp = tempfile.NamedTemporaryFile(suffix=".zip", prefix="oc_backup_", delete=False)
    try:
        with tmp:
            tmp.write(data)

        def _stream_and_cleanup():
            try:
                with open(tmp.name, "rb") as fh:
                    while True:
                        chunk = fh.read(65536)
                        if not chunk:
                            break
                        yield chunk
            finally:
                try:
                    os.unlink(tmp.name)
                except OSError:
                    pass

        resp = Response(_stream_and_cleanup(), mimetype="application/zip", direct_passthrough=True)
        # RFC 5987 编码：dev server 以 latin-1 编码响应头，中文文件名必须经
        # filename*=UTF-8'' 转义，否则 UnicodeEncodeError 导致整个响应失败
        ascii_name = fname.encode("ascii", "ignore").decode("ascii").strip()
        if not ascii_name.lower().endswith(".zip"):
            ascii_name = (ascii_name or "backup") + ".zip"
        resp.headers["Content-Disposition"] = (
            f"attachment; filename=\"{ascii_name}\"; "
            f"filename*=UTF-8''{quote(fname)}"
        )
        return resp
    except Exception:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass
        raise


@bp.route("/api/backup/import", methods=["POST"])
@require_edit
def api_backup_import():
    """
    导入恢复备份（编辑模式）：
      · 覆盖导入：清空现有业务数据后恢复（二次确认由前端完成）
      · 追加导入：保留现有数据，追加备份内容（自动处理 ID 与重名冲突）
      · 进度：边导入边写 settings.import_progress，前端轮询展示百分比
      · 保护：zip 炸弹体积上限校验 / 非法图片文件跳过 / 超限直接拒绝
    """
    f = request.files.get("file")
    mode = request.form.get("mode") or "append"
    if not f or not f.filename:
        return fail("未选择备份文件")
    if mode not in ("overwrite", "append"):
        return fail("无效的导入模式")
    set_progress({"stage": "正在接收并解析备份文件", "pct": 5, "total": 1, "done": 0})
    # 先落临时文件再开 zip：避免整包读入内存（流式写盘，大包内存峰值大幅下降），请求结束即焚
    f.seek(0, 2)
    too_big = f.tell() > MAX_UPLOAD
    f.seek(0)
    if too_big:
        return fail("备份文件过大（超过 512MB），请先拆分后再导入")
    tmp = tempfile.NamedTemporaryFile(suffix=".zip", prefix="oc_restore_", delete=False)
    try:
        with tmp:
            shutil.copyfileobj(f.stream, tmp)
    except Exception:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass
        raise
    zf = None
    try:
        zf = zipfile.ZipFile(tmp.name)
        total_un = sum(i.file_size for i in zf.infolist())
        if total_un > MAX_ZIP_UNCOMPRESSED:
            return fail("备份包解压后体积异常（超过 8GB），已拒绝以防资源耗尽")
        data = json.loads(zf.read("backup.json").decode("utf-8"))
    except Exception:
        if zf is not None:
            try:
                zf.close()
            except Exception:
                pass
        try:
            os.unlink(tmp.name)
        except OSError:
            pass
        return fail("备份文件无效或已损坏")
    tables = data.get("tables") or {}
    if not tables.get("characters"):
        zf.close()
        os.unlink(tmp.name)
        return fail("备份内容缺少角色数据")
    if len(zf.infolist()) > 20000:
        zf.close()
        os.unlink(tmp.name)
        return fail("备份包内文件数量过多，已拒绝")

    # ---- 解压暂存目录（新建随机子目录，杜绝路径冲突）----
    batch = f"{datetime.now().strftime('%Y%m%d%H%M%S')}_{uuid.uuid4().hex[:6]}"
    target = os.path.join(UPLOAD_DIR, "restore", batch)
    os.makedirs(target, exist_ok=True)

    # 以下全部路径（成功 / 失败 / 异常）结束后统一关闭 zip 并删除临时文件
    try:
        return _import_backup_payload(zf, data, tables, mode, batch, target)
    finally:
        if zf is not None:
            try:
                zf.close()
            except Exception:
                pass
        try:
            os.unlink(tmp.name)
        except OSError:
            pass


def _import_backup_payload(zf, data, tables, mode, batch, target):
    """备份导入的三个阶段（G6 拆出）：解压图片资源 → 写库 → 清理暂存孤儿。
    zip 与临时文件的生命周期由调用方 api_backup_import 管理。"""
    # ---- 阶段一：解压图片资源到 restore 目录（新建随机子目录，杜绝路径冲突）----
    entries = [i for i in zf.infolist()
               if not i.is_dir() and i.filename.startswith("uploads/")]
    total_steps = max(len(entries), 1) + 20   # 20 为数据库写入阶段的固定步数
    mapping, done = {}, 0
    for info in entries:
        base = os.path.basename(info.filename)          # 仅取纯文件名（防 zip-slip）
        ext = base.rsplit(".", 1)[-1].lower() if "." in base else ""
        if ext not in ALLOWED_EXT:
            done += 1
            continue    # 跳过非图片文件
        new_name = f"{uuid.uuid4().hex}.{ext}"          # 统一随机命名
        try:
            with zf.open(info) as src, open(os.path.join(target, new_name), "wb") as out:
                shutil.copyfileobj(src, out)
        except Exception:
            done += 1
            continue
        old = "uploads/" + info.filename[len("uploads/"):].replace("\\", "/")
        mapping[old] = f"uploads/restore/{batch}/{new_name}"
        done += 1
        if done % 20 == 0:
            set_progress({"stage": "解压图片资源", "pct": 10 + int(done / total_steps * 60),
                          "total": total_steps, "done": done})

    def mp(p):
        return mapping.get(p, p) if isinstance(p, str) else p

    # ---- 阶段二：写入数据库（单事务，失败自动回滚）----
    set_progress({"stage": "写入数据库（请勿关闭页面）", "pct": 75, "total": total_steps, "done": done})
    try:
        counts, warnings = run_tx(lambda db: _import_data(db, tables, mode, mp))   # P2-B1：解包跳行明细
    except sqlite3.Error as e:
        err = (str(e) or type(e).__name__)[:160]
        set_progress({"stage": "导入失败", "pct": 0, "total": 0, "done": 0, "error": err})
        shutil.rmtree(target, ignore_errors=True)   # 失败回滚后本批暂存图片全部为孤儿，一并清理
        return fail(f"数据写入失败，已回滚（现有档案未受影响）。原因：{err}")
    # ---- 阶段三：清理 restore 暂存区孤儿（历史批次遗留 + 本批未被引用的文件），防止备份体积滚雪球 ----
    try:
        removed = cleanup_restore_orphans(get_db())
    except OSError:
        removed = 0
    set_progress({"stage": "导入完成", "pct": 100, "total": total_steps, "done": total_steps})
    mode_text = "覆盖导入" if mode == "overwrite" else "追加导入"
    # P2-B1：跳行明细拼入成功消息与响应 data.warnings，杜绝「导入成功但部分数据静默丢失」不可见
    warn_text = ""
    if warnings:
        warn_text = "；跳过：" + "、".join(f"{k} {v} 条" for k, v in warnings.items())
    add_log("import", "system", None,
            "%s全量备份：角色 %d 名、关系 %d 条、好感度 %d 条、资料 %d 条%s%s"
            % (mode_text, counts.get("characters", 0), counts.get("relations", 0),
               counts.get("affections", 0), counts.get("world_entries", 0),
               f"；清理暂存孤儿 {removed} 个" if removed else "", warn_text))
    data = dict(counts)
    if warnings:
        data["warnings"] = warnings
    return ok(data, msg=f"{mode_text}完成：角色 {counts.get('characters', 0)} 名、"
                        f"关系 {counts.get('relations', 0)} 条、好感度 {counts.get('affections', 0)} 条、"
                        f"资料 {counts.get('world_entries', 0)} 条{warn_text}")


@bp.route("/api/import-progress")
def api_import_progress():
    """导入进度轮询接口：返回 {stage, pct, total, done, error}（error 为最近一次失败的异常摘要）"""
    try:
        data = json.loads(get_setting("import_progress", "") or "{}")
    except (ValueError, TypeError):
        data = {}
    return ok({
        "stage": data.get("stage", "空闲"),
        "pct": int(data.get("pct") or 0),
        "total": int(data.get("total") or 0),
        "done": int(data.get("done") or 0),
        "error": data.get("error", ""),
    })


@bp.route("/api/clear-data", methods=["POST"])
@require_edit
def api_clear_data():
    """
    清空数据重新开始（仅编辑模式）：
      · 删除全部用户创作内容（角色 / 世界观 / 合集 / 素材 / 标签分组 / 回收站 / 快照草稿等）
      · 保留系统设置（settings 表：名称、密码、自动备份、好感度展示自定义等）
      · 物理删除磁盘上的全部图片文件（删除后不可恢复）
      · 二次确认由前端弹窗完成；操作后前端刷新首页并重置新手引导
    """
    db = get_db()
    img_paths = _collect_all_image_paths(db)
    counts = run_tx(lambda d: {t: d.execute(f"DELETE FROM {t}").rowcount for t in _CLEAR_TABLES})
    delete_files(img_paths)
    add_log("clear", "system", None, "清空全部数据重新开始（系统设置保留）")
    return ok({"cleared": sum(counts.values()), "tables": counts},
              msg=f"数据已清空，系统恢复初始空白状态（共清除 {sum(counts.values())} 条记录）")


@bp.route("/api/recycle")
def api_recycle_list():
    """浏览回收站条目（浏览模式可查看；?type= 过滤类型 &q= 关键词）"""
    typ = (request.args.get("type") or "").strip()
    q = (request.args.get("q") or "").strip()
    if typ and typ not in RECYCLE_TYPES:
        return fail("未知类型")
    return ok(list_recycle(typ, q))


@bp.route("/api/recycle/restore", methods=["POST"])
@require_edit
def api_recycle_restore():
    """批量恢复：items=[{type,id}, ...]，返回每项结果与汇总"""
    items = (load_json() or {}).get("items") or []
    results, ok_cnt = [], 0
    type_cn = {"character": "角色", "group": "分组", "relation": "关系", "world": "资料条目",
               "collection": "故事合集", "chapter": "章节"}
    for it in items:
        typ, rid = it.get("type"), it.get("id")
        if typ not in RECYCLE_TYPES or not isinstance(rid, int):
            results.append({"type": typ, "id": rid, "ok": False, "msg": "参数无效"})
            continue
        good, msg = restore_item(typ, rid)
        results.append({"type": typ, "id": rid, "ok": good, "msg": msg})
        if good:
            ok_cnt += 1
            add_log("restore", typ, rid, "从回收站恢复%s #%s" % (type_cn.get(typ, typ), rid))
    if not ok_cnt and results:
        return fail("恢复失败：%s" % results[0].get("msg"))
    return ok({"results": results, "count": ok_cnt},
              msg="已恢复 %d 项" % ok_cnt if ok_cnt else "没有可恢复的项目")


@bp.route("/api/recycle/purge", methods=["POST"])
@require_edit
def api_recycle_purge():
    """
    批量彻底删除：物理清除数据库记录。
    返回 orphan_files（数据库中已无引用的图片路径），由前端二次确认后再调删除文件接口，
    服务器绝不主动删除磁盘图片，防止误删素材。
    """
    items = (load_json() or {}).get("items") or []
    results, done_cnt, orphans = [], 0, []
    type_cn = {"character": "角色", "group": "分组", "relation": "关系", "world": "资料条目",
               "collection": "故事合集", "chapter": "章节"}
    for it in items:
        typ, rid = it.get("type"), it.get("id")
        if typ not in RECYCLE_TYPES or not isinstance(rid, int):
            results.append({"type": typ, "id": rid, "ok": False, "msg": "参数无效"})
            continue
        files, err = purge_item(typ, rid)
        if err:
            results.append({"type": typ, "id": rid, "ok": False, "msg": err})
            continue
        results.append({"type": typ, "id": rid, "ok": True})
        done_cnt += 1
        orphans.extend(files or [])
        add_log("purge", typ, rid, "彻底删除%s #%s（不可恢复）" % (type_cn.get(typ, typ), rid))
    # 去重（同一张图可能被多条记录引用）
    orphans = list(dict.fromkeys(orphans))
    msg = "已彻底删除 %d 项" % done_cnt
    # O4：world 条目 purge 与磁盘文件清理是两步设计——成功响应补一句去向指引
    if any(r.get("ok") and r.get("type") == "world" for r in results):
        msg += "；其磁盘图片文件可在回收站页「清理无引用文件」中确认删除"
    return ok({"results": results, "count": done_cnt, "orphan_files": orphans}, msg=msg)


@bp.route("/api/recycle/delete-files", methods=["POST"])
@require_edit
def api_recycle_delete_files():
    """彻底删除后经用户确认，才物理删除无引用图片文件"""
    paths = (load_json() or {}).get("paths") or []
    # 二次保险：只删当前确实无任何引用的图片
    safe = orphan_files([p for p in paths if isinstance(p, str)])
    delete_files(safe)
    add_log("purge", "system", None, "清理 %d 个无引用图片文件" % len(safe))
    return ok({"deleted": safe}, msg="已删除 %d 个图片文件" % len(safe))


@bp.route("/api/branches/<int:bid>/versions")
def api_branch_versions(bid):
    """故事分支独立版本快照列表（每次内容改动自动留存，可对比/回滚）"""
    row = get_db().execute("SELECT id FROM story_branches WHERE id=?", (bid,)).fetchone()
    if not row:
        return fail("故事分支不存在", 404)
    return ok(list_snapshots("branch", bid))


@bp.route("/api/<vt>/<int:tid>/versions/clear", methods=["POST"])
@require_edit
def api_versions_clear(vt, tid):
    """手动清空某对象的全部旧快照"""
    if vt not in ("characters", "world", "branches", "chapters") or not str(tid).isdigit():
        return fail("参数无效")
    target = {"characters": "character", "world": "world",
              "branches": "branch", "chapters": "chapter"}[vt]
    n = get_db().execute(
        "DELETE FROM version_snapshots WHERE target_type=? AND target_id=?", (target, tid)).rowcount
    get_db().commit()
    add_log("purge", target, tid, "手动清空 %s 个历史版本快照" % n)
    return ok({"count": n}, msg="已清空 %d 个旧快照" % n)


@bp.route("/api/integrity")
def api_integrity():
    """手动触发只读校验（不修改数据），返回问题报告"""
    return ok(run_integrity_check(repair=False))


@bp.route("/api/integrity/repair", methods=["POST"])
@require_edit
def api_integrity_repair():
    """一键修复：清理失效引用与孤立数据（绝不删除磁盘图片）"""
    rep = run_integrity_check(repair=True)
    add_log("repair", "system", None,
            "完整性修复：发现 %d 项问题，已修复 %d 项"
            % (rep["total_issues"], rep["total_fixed"]))
    return ok(rep, msg="校验修复完成：发现 %d 项，已修复 %d 项"
                       % (rep["total_issues"], rep["total_fixed"]))


@bp.route("/api/integrity/last")
def api_integrity_last():
    """读取上次（含启动时自动）体检报告"""
    raw = get_setting("last_integrity_report", "")
    if not raw:
        return ok(None)
    try:
        return ok(json.loads(raw))
    except (ValueError, TypeError):
        return ok(None)


@bp.route("/api/backup/run-now", methods=["POST"])
@require_edit
def api_backup_run_now():
    """手动立即执行一次「启动式自动备份」（写入配置的备份目录，遵循保留份数）"""
    try:
        p = do_autobackup()
    except OSError as e:
        return fail("备份失败：%s（请检查备份目录是否可写）" % e)
    return ok({"path": p}, msg="备份已完成：%s" % os.path.basename(p))


@bp.route("/api/logs")
def api_logs():
    """查看操作日志（倒序，默认 200 条）"""
    try:
        limit = max(1, min(MAX_LOGS, int(request.args.get("limit", 200))))
    except ValueError:
        limit = 200
    rows = get_db().execute(
        "SELECT id, op_type, target_type, target_id, summary, created_at "
        "FROM op_logs ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return ok([dict(r) for r in rows])


@bp.route("/api/logs", methods=["DELETE"])
@require_edit
def api_logs_clear():
    """清空全部操作日志（不可恢复）"""
    n = get_db().execute("SELECT COUNT(*) AS c FROM op_logs").fetchone()["c"]
    get_db().execute("DELETE FROM op_logs")
    get_db().commit()
    add_log("purge", "system", None, "清空历史操作日志（共 %d 条）" % n)
    return ok(msg="操作日志已清空")


@bp.route("/api/search")
def api_global_search():
    """全局搜索（C-O2 命令面板）：角色 / 世界观条目 / 合集 / 章节四类一次聚合。
    打分：名称/标题前缀命中 > 包含命中 > 正文包含；排除软删除；LIKE 转义。"""
    q = nv(request.args.get("q"))
    q = q[:60] if isinstance(q, str) else None   # 先判类型再切片（缺参/非字符串 → 空结果）
    if not q:
        return ok({"characters": [], "worlds": [], "collections": [], "chapters": []})
    try:
        limit = max(1, min(int(request.args.get("limit") or 8), 20))
    except (TypeError, ValueError):
        limit = 8   # 非法 limit 回落默认值（与 api_logs 同口径）
    db = get_db()
    esc = _like_escape(q)
    like_pre, like_in = "%" + esc, "%" + esc + "%"

    def score_row(text):
        t = (text or "").lower()
        ql = q.lower()
        if t.startswith(ql):
            return 0
        return 1 if ql in t else 2

    chars = [{"id": r["id"], "name": r["name"], "cover": r["cover"], "score": score_row(r["name"])}
             for r in db.execute(
                 "SELECT c.id, c.name, "
                 "       (SELECT s.cover FROM character_states s WHERE s.character_id=c.id AND s.is_default=1 LIMIT 1) AS cover "
                 "FROM characters c WHERE c.deleted=0 AND (c.name LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')",
                 (like_pre, like_in)).fetchall()]
    worlds = [{"id": r["id"], "title": r["title"], "category": r["category"], "score": score_row(r["title"])}
              for r in db.execute(
                  "SELECT id, title, category FROM world_entries WHERE deleted=0 "
                  "AND (title LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')",
                  (like_pre, like_in, like_in)).fetchall()]
    cols = [{"id": r["id"], "name": r["name"], "intro": r["intro"], "score": score_row(r["name"])}
            for r in db.execute(
                "SELECT id, name, intro FROM collections WHERE deleted=0 "
                "AND (name LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR intro LIKE ? ESCAPE '\\')",
                (like_pre, like_in, like_in)).fetchall()]
    chapters = [{"id": r["id"], "collection_id": r["collection_id"], "collection_name": r["cname"],
                 "title": r["title"], "snippet": "", "score": score_row(r["title"])}
                for r in db.execute(
                    "SELECT h.id, h.collection_id, h.title, col.name AS cname "
                    "FROM chapters h JOIN collections col ON col.id=h.collection_id AND col.deleted=0 "
                    "WHERE h.deleted=0 AND (h.title LIKE ? ESCAPE '\\' OR h.title LIKE ? ESCAPE '\\' "
                    "OR h.content LIKE ? ESCAPE '\\') LIMIT 60",
                    (like_pre, like_in, like_in)).fetchall()]
    for ch in chapters:
        row = db.execute("SELECT content FROM chapters WHERE id=?", (ch["id"],)).fetchone()
        text = (row["content"] or "") if row else ""
        pos = text.lower().find(q.lower())
        if pos >= 0:
            start, end = max(0, pos - 24), min(len(text), pos + len(q) + 24)
            ch["snippet"] = ("…" if start > 0 else "") + re.sub(r"\s", " ", text[start:end]) + \
                ("…" if end < len(text) else "")
    def pick(lst):
        lst.sort(key=lambda x: (x["score"], x.get("name") or x.get("title") or ""))
        return lst[:limit]
    return ok({"characters": pick(chars), "worlds": pick(worlds),
               "collections": pick(cols), "chapters": pick(chapters)})


_DASH_TTL = 20                                   # 书房聚合缓存秒数（< 前端 30s 轮询间隔）
_DASH_CACHE = {"ts": 0.0, "data": None}          # 与 _EXPLORE_CACHE 同款模块级 TTL 缓存（共用 _CACHE_LOCK）


@bp.route("/api/dashboard")
def api_dashboard():
    """书房 Dashboard 单聚合端点（X-1）：全部区块数据一次取齐（只读，排除软删除）。
    模块级 TTL 缓存 20 秒（< 前端 30s 轮询间隔）；?fresh=1 绕缓存强制重算。"""
    now = time.time()
    if request.args.get("fresh") != "1":
        with _CACHE_LOCK:                        # R6：判读与回写持锁，杜绝半更新窗口
            if (_DASH_CACHE["data"] is not None
                    and now - _DASH_CACHE["ts"] < _DASH_TTL):
                return ok(_DASH_CACHE["data"])
    data = _dashboard_data()
    with _CACHE_LOCK:
        _DASH_CACHE["ts"] = now
        _DASH_CACHE["data"] = data
    return ok(data)


def _dashboard_data():
    """书房聚合计算体（缓存 miss / fresh=1 时执行；仅只读查询）"""
    db = get_db()
    stats = {
        "characters": db.execute("SELECT COUNT(*) c FROM characters WHERE deleted=0").fetchone()["c"],
        "worlds": db.execute("SELECT COUNT(*) c FROM world_entries WHERE deleted=0").fetchone()["c"],
        "collections": db.execute("SELECT COUNT(*) c FROM collections WHERE deleted=0").fetchone()["c"],
        "chapters": db.execute(
            "SELECT COUNT(*) c FROM chapters h JOIN collections col ON col.id=h.collection_id "
            "WHERE h.deleted=0 AND col.deleted=0").fetchone()["c"],
        "images": db.execute("SELECT COUNT(*) c FROM character_images WHERE deleted=0").fetchone()["c"],
    }
    logs = [dict(r) for r in db.execute(
        "SELECT op_type, target_type, target_id, summary, created_at FROM op_logs "
        "ORDER BY id DESC LIMIT 10").fetchall()]
    # 完成度 TOP5 待补（升序前 5，批量聚合一次取齐——与 /api/characters/completeness 同口径；
    # 禁止循环内逐角色子查询，避免 N+1）
    chars = db.execute(
        "SELECT c.id, c.name, "
        "       (SELECT s.intro FROM character_states s WHERE s.character_id=c.id AND s.is_default=1 LIMIT 1) AS intro "
        "FROM characters c WHERE c.deleted=0").fetchall()
    story_len = {r["cid"]: r["n"] for r in db.execute(
        "SELECT character_id cid, COALESCE(SUM(LENGTH(content)),0) n FROM story_branches GROUP BY character_id")}
    tags_cnt = {r["cid"]: r["n"] for r in db.execute(
        "SELECT character_id cid, COUNT(*) n FROM character_tags GROUP BY character_id")}
    groups_cnt = {r["cid"]: r["n"] for r in db.execute(
        "SELECT character_id cid, COUNT(*) n FROM character_groups GROUP BY character_id")}
    imgs_cnt = {r["cid"]: r["n"] for r in db.execute(
        "SELECT character_id cid, COUNT(*) n FROM character_images WHERE deleted=0 GROUP BY character_id")}
    attrs_cnt = {r["cid"]: r["n"] for r in db.execute(
        "SELECT character_id cid, COUNT(*) n FROM character_attrs GROUP BY character_id")}
    aff_cnt, rel_cnt = {}, {}

    def _cnt_acc(r, acc):
        f, t = r["fid"], r["tid"]
        acc[f] = acc.get(f, 0) + 1
        if f != t:          # from=to 的脏行按原 OR 语义只计一次
            acc[t] = acc.get(t, 0) + 1

    for r in db.execute("SELECT from_id fid, to_id tid FROM affections"):
        _cnt_acc(r, aff_cnt)
    for r in db.execute("SELECT from_id fid, to_id tid FROM relations WHERE deleted=0"):
        _cnt_acc(r, rel_cnt)
    scored = []
    for ch in chars:
        cid = ch["id"]
        dims = _profile_dims(
            len(re.sub(r"\s", "", ch["intro"] or "")), story_len.get(cid, 0),
            tags_cnt.get(cid, 0), groups_cnt.get(cid, 0),
            aff_cnt.get(cid, 0) + rel_cnt.get(cid, 0),
            imgs_cnt.get(cid, 0), attrs_cnt.get(cid, 0))
        scored.append({"id": cid, "name": ch["name"] or "未命名角色",
                       "score": _profile_score(dims),
                       "missing": [COMPLETENESS_LABELS[k] for k, v in dims.items() if v < 1]})
    scored.sort(key=lambda x: (x["score"], x["name"]))
    # 好感之最板块已按需求下线（好感统计页仍保留完整榜单与同口径计算）
    # 叙事热度：最近 30 天打开章节 Top5
    hot = [dict(r) for r in db.execute(
        "SELECT h.id, h.title, h.collection_id, col.name AS cname, COUNT(*) c FROM collection_read_logs rl "
        "JOIN chapters h ON h.id=rl.chapter_id AND h.deleted=0 "
        "JOIN collections col ON col.id=rl.collection_id AND col.deleted=0 "
        "WHERE rl.read_at >= datetime('now', '-30 day') "
        "GROUP BY rl.chapter_id ORDER BY c DESC LIMIT 5").fetchall()]
    # 写作成就：合集故事模块章节正文累计总字数（不含已删除章节；LENGTH 对 TEXT 按字符计）
    writing_chars = db.execute(
        "SELECT COALESCE(SUM(LENGTH(h.content)),0) n FROM chapters h "
        "JOIN collections col ON col.id=h.collection_id AND col.deleted=0 "
        "WHERE h.deleted=0").fetchone()["n"]
    # 本月变更：按自然月（本地时区）统计新建角色数 / 新章节数 / 世界观条目改动数
    month_stats = {
        "characters": db.execute(
            "SELECT COUNT(*) c FROM op_logs WHERE op_type='create' AND target_type='character' "
            "AND created_at >= datetime('now','localtime','start of month')").fetchone()["c"],
        "chapters": db.execute(
            "SELECT COUNT(*) c FROM op_logs WHERE op_type='create' AND target_type='chapter' "
            "AND created_at >= datetime('now','localtime','start of month')").fetchone()["c"],
        "entries": db.execute(
            "SELECT COUNT(*) c FROM op_logs WHERE op_type IN ('create','update') "
            "AND target_type='world' "
            "AND created_at >= datetime('now','localtime','start of month')").fetchone()["c"],
    }
    # 本月变更明细（最近 8 条，供「本月变更」卡片展示）
    month_logs = [dict(r) for r in db.execute(
        "SELECT op_type, target_type, target_id, summary, created_at FROM op_logs "
        "WHERE created_at >= datetime('now','localtime','start of month') "
        "ORDER BY id DESC LIMIT 8").fetchall()]
    # completeness_top 为候选池：仅收录真正待补（<100 分）的角色，升序最待补在前，
    # 最多 60 名——前端按卡片实际空间动态裁剪展示行数；
    # 消费方仅 dashboard.js（书房完成度卡）；键名与结构不变
    pool = [x for x in scored if x["score"] < 100]
    return {"stats": stats, "logs": logs,
            "writing_chars": writing_chars, "month_stats": month_stats,
            "month_logs": month_logs,
            "completeness_top": pool[:60], "completeness_avg":
            round(sum(x["score"] for x in scored) / len(scored)) if scored else 0,
            "hot_chapters": hot}


@bp.route("/api/relations/explore")
def api_rel_explore():
    """关系探索（书房 v3.3）：推荐「理论上应有关系但未直连」的角色对。
    只读 GET，不加 @require_edit（与 /api/dashboard 浏览模式可用口径一致）；
    模块级 TTL 缓存 _EXPLORE_TTL 秒，?fresh=1 绕缓存强制重算并记录耗时。"""
    fresh = request.args.get("fresh") == "1"
    now = time.time()
    if not fresh:
        with _CACHE_LOCK:                        # R6：与 dashboard 同款缓存锁
            if (_EXPLORE_CACHE["data"] is not None
                    and now - _EXPLORE_CACHE["ts"] < _EXPLORE_TTL):
                return ok(_EXPLORE_CACHE["data"])  # 命中缓存直接返回
    t0 = time.time()
    data = relation_explore(get_db())               # miss：批量取数 + 内存计算
    data["ms"] = round((time.time() - t0) * 1000, 1)
    with _CACHE_LOCK:
        _EXPLORE_CACHE["ts"] = now
        _EXPLORE_CACHE["data"] = data
    return ok(data)


@bp.route("/api/study/notes", methods=["GET"])
def api_study_notes():
    """书房备忘便签 + 日历备注一次取齐（日历备注以 {YYYY-MM-DD: content} 返回）"""
    db = get_db()
    notes = [dict(r) for r in db.execute(
        "SELECT id, content, color, created_at, updated_at FROM study_notes "
        "ORDER BY updated_at DESC, id DESC").fetchall()]
    calendar = {r["note_date"]: r["content"] for r in db.execute(
        "SELECT note_date, content FROM calendar_notes").fetchall()}
    return ok({"notes": notes, "calendar": calendar})


@bp.route("/api/study/notes", methods=["POST"])
def api_study_note_create():
    """新建便签（浏览 / 编辑模式均可用；60 秒窗口内同内容同色幂等复用已有行）"""
    b = load_json() or {}
    content = (nv(b.get("content")) or "").strip()
    if not content:
        return fail("便签内容不能为空")
    if len(content) > NOTE_MAX:
        return fail("便签内容最多 %d 字" % NOTE_MAX)
    color = b.get("color") if b.get("color") in _STUDY_NOTE_COLORS else "yellow"
    db = get_db()

    def _do(d):
        # 幂等（查询时间窗实现，无表结构变更）：60 秒内同内容同色视为重复提交，复用已有行
        dup = d.execute(
            "SELECT id FROM study_notes WHERE content=? AND color=? "
            "AND created_at >= datetime('now','localtime','-60 seconds') "
            "ORDER BY id DESC LIMIT 1", (content, color)).fetchone()
        if dup:
            return dup["id"], True
        return d.execute(
            "INSERT INTO study_notes(content, color) VALUES(?,?)", (content, color)).lastrowid, False

    nid, is_dup = run_tx(_do)
    row = db.execute(
        "SELECT id, content, color, created_at, updated_at FROM study_notes WHERE id=?",
        (nid,)).fetchone()
    if not is_dup:
        add_log("create", "system", None, "新建书房便签")
    return ok(dict(row) if row else {"id": nid},
              msg="检测到 60 秒内的相同便签，已复用" if is_dup else "便签已创建")


@bp.route("/api/study/notes/<int:nid>", methods=["PUT", "DELETE"])
def api_study_note(nid):
    """编辑 / 删除便签（空内容 400；主写段走 run_tx，操作留审计日志）"""
    db = get_db()
    row = db.execute("SELECT id FROM study_notes WHERE id=?", (nid,)).fetchone()
    if not row:
        return fail("便签不存在", 404)
    if request.method == "DELETE":
        def _do(d):
            d.execute("DELETE FROM study_notes WHERE id=?", (nid,))
        run_tx(_do)
        add_log("delete", "system", None, "删除书房便签 #%d" % nid)
        return ok(msg="便签已删除")
    b = load_json() or {}
    content = (nv(b.get("content")) or "").strip()
    if not content:
        return fail("便签内容不能为空")
    if len(content) > NOTE_MAX:
        return fail("便签内容最多 %d 字" % NOTE_MAX)
    color = b.get("color") if b.get("color") in _STUDY_NOTE_COLORS else "yellow"

    def _do(d):
        d.execute(
            "UPDATE study_notes SET content=?, color=?, updated_at=datetime('now','localtime') "
            "WHERE id=?", (content, color, nid))
    run_tx(_do)
    add_log("update", "system", None, "编辑书房便签 #%d" % nid)
    return ok(msg="便签已保存")


@bp.route("/api/study/calendar/<d>", methods=["PUT"])
def api_study_calendar(d):
    """设置 / 清除某日期的备注（content 为空串或 null 即删除该日备注，清除动作留审计日志）"""
    day = _valid_note_date(d)
    if not day:
        return fail("日期格式应为 YYYY-MM-DD")
    b = load_json() or {}
    content = nv(b.get("content"))
    db = get_db()
    if not content:
        def _del(x):
            x.execute("DELETE FROM calendar_notes WHERE note_date=?", (day,))
        run_tx(_del)
        add_log("delete", "system", None, "清除日历备注 %s" % day)
        return ok(msg="已清除该日备注")
    if len(content) > NOTE_MAX:
        return fail("备注内容最多 %d 字" % NOTE_MAX)

    def _save(x):
        x.execute(
            "INSERT INTO calendar_notes(note_date, content) VALUES(?,?) "
            "ON CONFLICT(note_date) DO UPDATE SET content=?, updated_at=datetime('now','localtime')",
            (day, content, content))
    run_tx(_save)
    add_log("update", "system", None, "保存日历备注 %s" % day)
    return ok(msg="备注已保存")


