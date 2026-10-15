/* ====================================================================
   logs.js —— 系统操作日志页面
   · 倒序展示操作类型徽章 / 对象类型 / 内容摘要 / 时间
   · 支持清空（编辑模式；清空前会先记录一条「清空日志」）
   · 日志只存摘要，不存大文本
   ==================================================================== */
"use strict";

(async function () {
    await window.commonReady;

    const OP_CN = {
        create: "新增", update: "修改", delete: "删除", restore: "恢复",
        purge: "彻底删除", batch: "批量", export: "导出", import: "导入",
        autobackup: "自动备份", rollback: "版本回滚", repair: "校验修复",
    };
    const TARGET_CN = {
        character: "角色", group: "分组", relation: "关系", world: "世界观资料",
        tag: "标签", system: "系统",
    };
    const box = $("#lg-list");

    async function load() {
        box.innerHTML = '<div class="loading-tip">正在翻阅操作记录…</div>';
        let rows = [];
        try {
            rows = await api("/api/logs?limit=500");
        } catch (e) {
            box.innerHTML = '<div class="empty-tip"><div class="empty-icon">⚠️</div>'
                + '<div class="empty-main">加载失败</div>'
                + '<div class="empty-sub">' + escapeHtml(e.message) + '</div></div>';
            return;
        }
        $("#lg-count").textContent = rows.length ? ("最近 " + rows.length + " 条") : "";
        if (!rows.length) {
            box.innerHTML = '<div class="empty-tip"><div class="empty-icon">📒</div>'
                + '<div class="empty-main">暂无操作日志</div>'
                + '<div class="empty-sub">新增、修改、删除、导入导出等关键操作会记录在这里，方便追溯改动</div></div>';
            return;
        }
        box.innerHTML =
            '<div class="paper lg-table-wrap" style="padding:0;overflow:hidden;">'
            + rows.map(r => {
                const op = OP_CN[r.op_type] || r.op_type;
                const tg = TARGET_CN[r.target_type] || (r.target_type || "—");
                return '<div class="lg-row">'
                    + '<span class="lg-badge lg-op-' + escapeHtml(r.op_type || "") + '">'
                    +   escapeHtml(op) + '</span>'
                    + '<span class="lg-target">' + escapeHtml(tg) + '</span>'
                    + '<span class="lg-summary">' + escapeHtml(r.summary || "") + '</span>'
                    + '<span class="lg-time text-xs text-muted">' + escapeHtml(r.created_at || "") + '</span>'
                    + '</div>';
            }).join("")
            + '</div>';
    }

    $("#lg-refresh").addEventListener("click", load);

    $("#lg-clear").addEventListener("click", async () => {
        const go = await qmodal({
            title: "确认清空全部操作日志？",
            html: '<div class="warn-box strong">清空后历史操作记录将无法找回；系统会重新记录一条「清空日志」作为起点。</div>',
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                { text: "清空", value: 1, type: "danger" },
            ],
        });
        if (go !== 1) return;
        try {
            await api("/api/logs", { method: "DELETE" }, "lg-clear");
            toast("操作日志已清空");
            await load();
        } catch (e) { toast(e.message, "error"); }
    });

    load();
})();
