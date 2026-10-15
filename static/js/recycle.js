/* ====================================================================
   recycle.js —— 回收站页面
   --------------------------------------------------------------------
   · 分类 tab + 关键词搜索
   · 单条 / 批量恢复
   · 单条 / 批量彻底删除（物理清库）
   · 彻底删除后若存在无引用图片，弹窗二次确认才删除磁盘文件
   · 浏览模式只能查看，写操作按钮由 data-edit-only 隐藏
   ==================================================================== */
"use strict";

(async function () {
    await window.commonReady;

    const TYPE_CN = { character: "角色", group: "分组", relation: "关系", world: "资料",
                      collection: "合集", chapter: "章节" };
    const listBox = $("#rc-list");
    let curType = "";
    let curRows = [];

    /* ---------------- 加载与渲染 ---------------- */
    async function load() {
        listBox.innerHTML = '<div class="loading-tip">正在整理回收站…</div>';
        try {
            curRows = await api("/api/recycle?type=" + encodeURIComponent(curType)
                + "&q=" + encodeURIComponent($("#rc-search").value.trim()));
        } catch (e) {
            listBox.innerHTML = '<div class="empty-tip"><div class="empty-icon">⚠️</div>'
                + '<div class="empty-main">加载失败</div>'
                + '<div class="empty-sub">' + escapeHtml(e.message) + '</div></div>';
            return;
        }
        render();
    }

    function render() {
        if (!curRows.length) {
            listBox.innerHTML = '<div class="empty-tip"><div class="empty-icon">🗑️</div>'
                + '<div class="empty-main">回收站是空的</div>'
                + '<div class="empty-sub">删除的角色、分组、关系与世界观资料会先暂存到这里，随时可以恢复</div></div>';
            updateBatchBar();
            return;
        }
        listBox.innerHTML = curRows.map(r =>
            '<div class="rc-item paper" data-type="' + r.type + '" data-id="' + r.id + '">'
            + '<label class="rc-check" data-edit-only-wrap><input type="checkbox" class="rc-cb" data-edit-only></label>'
            + '<span class="rc-badge rc-badge-' + r.type + '">' + (TYPE_CN[r.type] || "其他") + '</span>'
            + '<div class="rc-main">'
            +   '<div class="rc-name">' + escapeHtml(r.name || "（未命名）") + '</div>'
            +   '<div class="rc-extra text-xs text-muted">' + escapeHtml(r.extra || "") + '</div>'
            + '</div>'
            + '<div class="rc-time text-xs text-muted">' + escapeHtml(r.deleted_at || "") + '</div>'
            + '<div class="rc-ops">'
            +   '<button class="btn btn-xs rc-restore-one" data-edit-only title="恢复到删除前的位置">↩ 恢复</button>'
            +   '<button class="btn btn-danger btn-xs rc-purge-one" data-edit-only title="从数据库永久清除，不可恢复">彻底删除</button>'
            + '</div>'
            + '</div>').join("");
        updateBatchBar();
    }

    function updateBatchBar() {
        const n = $$(".rc-cb", listBox).filter(cb => cb.checked).length;
        $("#rc-restore").textContent = n ? ("↩ 批量恢复（" + n + "）") : "↩ 批量恢复";
        $("#rc-purge").textContent = n ? ("✕ 批量彻底删除（" + n + "）") : "✕ 批量彻底删除";
        const allCb = $("#rc-all");
        const cbs = $$(".rc-cb", listBox);
        allCb.checked = cbs.length > 0 && cbs.every(cb => cb.checked);
    }

    function picked() {
        return $$(".rc-cb", listBox).filter(cb => cb.checked).map(cb => {
            const item = cb.closest(".rc-item");
            return { type: item.getAttribute("data-type"), id: parseInt(item.getAttribute("data-id"), 10) };
        });
    }

    /* ---------------- 彻底删除后的孤儿图片确认 ---------------- */
    async function confirmOrphanFiles(files) {
        if (!files || !files.length) return;
        const shown = files.slice(0, 12).map(p =>
            '<li>' + escapeHtml(decodeURIComponent(p.split("/").pop() || p)) + '</li>').join("");
        const more = files.length > 12 ? '<li class="text-muted">…等共 ' + files.length + ' 个文件</li>' : "";
        const go = await qmodal({
            title: "是否同时删除磁盘图片文件？",
            html: '<div class="warn-box">这些图片在数据库中已经<b>没有任何引用</b>（其他档案均不再使用它们）。'
                + '为防止误删素材，系统不会自动删除磁盘文件，请你确认。</div>'
                + '<ul class="rc-file-list text-sm mt-3">' + shown + more + '</ul>'
                + '<div class="text-xs text-muted mt-2">选择「保留」不会影响任何数据，文件继续留在 uploads 文件夹中。</div>',
            buttons: [
                { text: "保留图片文件", value: "keep", type: "ghost" },
                { text: "确认删除文件", value: "del", type: "danger" },
            ],
        });
        if (go === "del") {
            try {
                const r = await api("/api/recycle/delete-files", {
                    method: "POST", body: { paths: files },
                }, "rc-delfiles");
                toast("已删除 " + r.deleted.length + " 个无引用图片文件");
            } catch (e) { toast(e.message, "error"); }
        }
    }

    /* ---------------- 恢复 ---------------- */
    async function doRestore(items) {
        if (!items.length) { toast("请先勾选要恢复的项目", "warn"); return; }
        try {
            const r = await api("/api/recycle/restore", { method: "POST", body: { items } }, "rc-restore");
            toast(r.msg || ("已恢复 " + r.count + " 项"));
            const failed = (r.results || []).filter(x => !x.ok);
            if (failed.length) {
                await qmodal({
                    title: "部分项目未能恢复",
                    html: '<div class="warn-box">有 ' + failed.length + ' 项无法恢复：</div>'
                        + '<ul class="text-sm mt-2" style="line-height:1.9;">'
                        + failed.slice(0, 10).map(f =>
                            '<li>[' + escapeHtml(TYPE_CN[f.type] || f.type) + '] #' + f.id
                            + '：' + escapeHtml(f.msg || "未知原因") + '</li>').join("")
                        + '</ul>',
                    buttons: [{ text: "知道了", value: 1 }],
                });
            }
            await load();
        } catch (e) { toast(e.message, "error"); }
    }

    /* ---------------- 彻底删除 ---------------- */
    async function doPurge(items) {
        if (!items.length) { toast("请先勾选要彻底删除的项目", "warn"); return; }
        const go = await qmodal({
            title: "确认彻底删除 " + items.length + " 个项目？",
            html: '<div class="warn-box strong">彻底删除会从数据库中<b>永久清除</b>这些记录，无法再恢复。'
                + '删除后若有不再被任何档案引用的图片文件，系统会再次询问你是否删除磁盘文件。</div>',
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                { text: "永久删除", value: 1, type: "danger" },
            ],
        });
        if (go !== 1) return;
        try {
            const r = await api("/api/recycle/purge", { method: "POST", body: { items } }, "rc-purge");
            toast(r.msg || ("已彻底删除 " + r.count + " 项"));
            await load();
            await confirmOrphanFiles(r.orphan_files);
        } catch (e) { toast(e.message, "error"); }
    }

    /* ---------------- 事件绑定 ---------------- */
    $("#rc-tabs").addEventListener("click", (e) => {
        const b = e.target.closest("button[data-type]");
        if (!b) return;
        $$("#rc-tabs button").forEach(x => x.classList.toggle("on", x === b));
        curType = b.getAttribute("data-type");
        load();
    });

    let searchTimer = null;
    $("#rc-search").addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(load, 280);
    });

    listBox.addEventListener("change", (e) => {
        if (e.target.classList.contains("rc-cb")) updateBatchBar();
    });

    listBox.addEventListener("click", async (e) => {
        const one = e.target.closest(".rc-restore-one, .rc-purge-one");
        if (!one) return;
        const item = one.closest(".rc-item");
        const payload = [{
            type: item.getAttribute("data-type"),
            id: parseInt(item.getAttribute("data-id"), 10),
        }];
        if (one.classList.contains("rc-restore-one")) await doRestore(payload);
        else await doPurge(payload);
    });

    $("#rc-all").addEventListener("change", (e) => {
        $$(".rc-cb", listBox).forEach(cb => { cb.checked = e.target.checked; });
        updateBatchBar();
    });
    $("#rc-restore").addEventListener("click", () => doRestore(picked()));
    $("#rc-purge").addEventListener("click", () => doPurge(picked()));

    load();
})();
