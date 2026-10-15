/* ====================================================================
   dashboard.js —— 书房总览页（X-1）
   数据源：GET /api/dashboard（聚合统计，写作成就 / 本月变更每 30 秒自动刷新）
          GET/POST/PUT/DELETE /api/study/*（备忘便签 + 日历备注，持久化）
   ==================================================================== */
"use strict";

(async () => {
    await window.commonReady;

    const OP_ICONS = {
        create: "✚", update: "✎", delete: "🗑", restore: "↩", purge: "✖",
        autobackup: "💾", import: "⬆", export: "⬇", repair: "🔧", rollback: "⏱",
    };
    const NOTE_MAX = 500;
    const NOTE_COLORS = ["yellow", "pink", "blue", "green"];

    const $g = (s) => document.querySelector(s);
    const esc = window.escapeHtml;

    /* ================= 聚合统计渲染（写作成就 / 本月变更 / 其余静态区块） ================= */

    function fmtNum(n) {
        return Number(n || 0).toLocaleString("zh-CN");
    }

    function render(d) {
        $g("#dash-loading").classList.add("hidden");
        $g("#dash-body").classList.remove("hidden");

        // ① 数字卡片区
        const st = d.stats || {};
        const cards = [
            ["👤 角色总数", st.characters],
            ["🌐 世界观条目", st.worlds], ["📚 合集 / 章节", (st.collections || 0) + " / " + (st.chapters || 0)],
            ["🖼 图集图片", st.images],
        ];
        $g("#dash-stats").innerHTML = cards.map(([l, v]) =>
            '<div class="dash-stat"><div class="dash-stat-v">' + v + '</div><div class="dash-stat-l">' + l + '</div></div>').join("");

        // ② 写作成就区（累计总字数 + 合集/章节规模辅助信息）
        renderWriting(d);

        // ③ 本月变更
        renderMonth(d);

        // ④ 资料完成度：候选池渲染 + 按卡片实际空间动态裁剪展示行数（与并排卡片协调等高）
        compPool = d.completeness_top || [];
        $g("#dash-comp-avg").textContent = d.completeness_avg;
        renderCompRows(compPool.length ? Math.min(12, compPool.length) : 0);
        // 布局稳定后按真实尺寸精调（等下一帧渲染完成再量）
        requestAnimationFrame(fitCompRows);

        // ⑤ 好感之最板块已按需求下线（好感统计页仍保留完整榜单）

        $$("#dash-comp .aff-link").forEach(el => {
            el.style.cursor = "pointer";
            el.onclick = () => { location.href = "/?open=" + el.dataset.goto; };
        });
    }

    /* ---- 资料完成度动态行数：按并排卡片（本月变更）的实际高度裁剪/补足行数，
       消除固定 12 名造成的留白；窄屏单列时固定 12 名 ---- */
    let compPool = [];          // 后端候选池（最多 60 名，升序最待补在前）
    let compShown = 0;          // 当前展示行数

    function renderCompRows(n) {
        compShown = n;
        $g("#dash-comp").innerHTML = compPool.slice(0, n).map(c =>
            '<div class="dash-comp-row" title="缺失维度：' + esc((c.missing || []).join("、") || "无") + '">' +
                '<span class="aff-name aff-link" data-goto="' + c.id + '" title="点击打开该角色档案">' + esc(c.name) + '</span>' +
                '<span class="dash-bar"><span class="dash-bar-fill" style="width:' + c.score + '%"></span></span>' +
                '<span class="text-xs text-muted" style="flex-shrink:0">' + c.score + ' 分</span>' +
                '<a class="btn btn-outline btn-xs" style="flex-shrink:0" href="/?open=' + c.id + '">去补充</a></div>').join("") ||
            '<div class="text-sm text-muted">暂无角色</div>';
        const cnt = $g("#dash-comp-cnt");
        if (cnt) cnt.textContent = n;
        $$("#dash-comp .aff-link").forEach(el => {
            el.style.cursor = "pointer";
            el.onclick = () => { location.href = "/?open=" + el.dataset.goto; };
        });
    }

    /** 依空间计算应展示的行数：与并排「本月变更」卡的【自然内容高度】对齐。
        关键：不能用卡片 offsetHeight 推目标高度——.dash-grid 会把两卡等高拉伸，
        拉伸后的 offsetHeight 是互相污染的（自引用），会把行数锁死甚至错误收缩。
        因此改测「自然高度」：末元素底边 + 卡片内边距，完全不受拉伸影响；
        行高测法：首行元素高度 + 网格行距（不能用相邻元素 offsetTop 差——
        两列网格中前两个元素同行，offsetTop 相同会测得 0）。 */
    function fitCompRows() {
        if (!compPool.length) return;
        const list = $g("#dash-comp");
        const compCard = list.closest(".dash-card2");
        // 窄屏（<900px 单列布局）：没有可对齐的并排卡，按视口高度适配（每行约 38px，
        // 上限 24 名，避免单列无限拉长页面）；候选不足时全出
        if (window.innerWidth <= 900 || !compCard) {
            const byViewport = Math.max(4, Math.floor((window.innerHeight * 0.55) / 38));
            const n0 = Math.min(24, byViewport, compPool.length);
            if (compShown !== n0) renderCompRows(n0);
            return;
        }
        const monthLogs = $g("#dash-month-logs");
        const monthCard = monthLogs ? monthLogs.closest(".dash-card2") : null;
        if (!monthCard || !monthCard.lastElementChild) return;
        const rows = $$(".dash-comp-row", list);
        if (!rows.length) return;
        const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
        const rowH = rows[0].offsetHeight + gap;
        if (!rowH) return;

        // 月卡自然内容高度 = 末元素（最近变更列表）底边 + 卡片底部内边距
        // （用 rect 相对差值测量，不依赖 offsetParent 定位上下文）
        const mpcs = getComputedStyle(monthCard);
        const cardTop = monthCard.getBoundingClientRect().top;
        const monthNatural = (monthCard.lastElementChild.getBoundingClientRect().bottom - cardTop) +
            (parseFloat(mpcs.paddingBottom) || 0);

        // 完成度卡「头部 + 内边距」开销（稳定值，与行数无关）
        const head = $(".af-rank-head", compCard);
        const hcs = getComputedStyle(head);
        const cpcs = getComputedStyle(compCard);
        const chrome = head.offsetHeight + (parseFloat(hcs.marginBottom) || 0) +
            (parseFloat(cpcs.paddingTop) || 0);

        // 目标：完成度卡自然高度 ≈ 月卡自然高度 → 换算成两列布局的视觉行数 × 2
        const visualRows = Math.max(1, Math.round((monthNatural - chrome) / rowH));
        const n = Math.min(compPool.length, visualRows * 2);
        if (n !== compShown) renderCompRows(n);
    }

    // 窗口尺寸变化时重算（防抖 200ms；仅书房页存在此监听）
    let compFitT = null;
    window.addEventListener("resize", () => {
        clearTimeout(compFitT);
        compFitT = setTimeout(fitCompRows, 200);
    });

    /** 写作成就区：累计字数大数字 + 万字换算 + 合集/章节规模 */
    function renderWriting(d) {
        const n = Number(d.writing_chars || 0);
        $g("#dash-writing").textContent = fmtNum(n);
        const sub = [];
        if (n >= 10000) sub.push("约 " + (n / 10000).toFixed(1) + " 万字");
        sub.push("共 " + fmtNum((d.stats || {}).chapters || 0) + " 章 · " +
                 fmtNum((d.stats || {}).collections || 0) + " 部合集");
        $g("#dash-writing-sub").textContent = sub.join(" · ");
    }

    /** 本月变更：N/M/K 三项统计 + 本月最近变更列表 */
    function renderMonth(d) {
        const ms = d.month_stats || {};
        $g("#dash-m-chars").textContent = fmtNum(ms.characters);
        $g("#dash-m-chapters").textContent = fmtNum(ms.chapters);
        $g("#dash-m-entries").textContent = fmtNum(ms.entries);
        $g("#dash-month-sub").textContent = new Date().getFullYear() + " 年 " + (new Date().getMonth() + 1) + " 月";
        const logs = d.month_logs || [];
        $g("#dash-month-logs").innerHTML = logs.map(l =>
            '<div class="dash-log-row"><span class="dash-log-ic">' + (OP_ICONS[l.op_type] || "·") + '</span>' +
            '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' +
            esc(l.summary || "") + '">' + esc(l.summary || "") + '</span>' +
            '<span class="text-xs text-muted">' + esc((l.created_at || "").slice(8, 16)) + '</span></div>').join("") ||
            '<div class="text-sm text-muted">本月暂无变更记录</div>';
    }

    /* ================= 实时刷新：写作成就 + 本月变更每 30 秒轻量轮询 ================= */

    let refreshTimer = null;
    async function refreshStats(showTip, fresh) {
        try {
            // O5：手动刷新带 ?fresh=1 绕过服务端 20s 缓存；30s 轮询无参走缓存
            const d = await window.api("/api/dashboard" + (fresh ? "?fresh=1" : ""));
            renderWriting(d);
            renderMonth(d);
            if (showTip) window.toast("统计已刷新", "ok");
        } catch (_) { /* 静默：下个周期重试 */ }
    }
    $g("#dash-refresh").addEventListener("click", () => refreshStats(true, true));
    refreshTimer = setInterval(() => refreshStats(false), 30000);

    /* ================= 书房备忘便签 ================= */

    let newNoteColor = "yellow";
    let notesArr = [];           // 当前便签数据（自动保存的比对基准）
    let newNotePending = false;  // 新便签输入框有未落库内容

    /* S2：便签 / 日历为全局可编辑（有意设计，端点无门禁）——口径说明已静态并入
       "书房备忘便签"标题旁 help-q 图标的悬停提示（dashboard.html），无需运行时追加 */

    /* ---- 便签自定义排序（拖拽 + localStorage 本地持久化） ----
       排序为纯客户端偏好，不写服务端；删除便签后残留的旧 id 无副作用（应用时按存在 id 过滤） */
    const NOTE_ORDER_KEY = "oc_dash_note_order";

    function loadNoteOrder() {
        try {
            const v = JSON.parse(localStorage.getItem(NOTE_ORDER_KEY) || "[]");
            return Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : [];
        } catch (_) { return []; }
    }

    /** 持久化顺序；浏览器本地存储不可用（隐私模式等）时返回 false 供失败提示 */
    function saveNoteOrder(ids) {
        try { localStorage.setItem(NOTE_ORDER_KEY, JSON.stringify(ids)); return true; }
        catch (_) { return false; }
    }

    /** 应用本地顺序：已记录的便签按自定义序，新便签（未记录 id）按服务端顺序追加在后 */
    function applyNoteOrder(notes) {
        const order = loadNoteOrder();
        if (!order.length || !notes.length) return notes;
        const idx = new Map(order.map((id, i) => [id, i]));
        const rank = (n) => (idx.has(n.id) ? idx.get(n.id) : 1e12 + n.id);
        return notes.slice().sort((a, b) => rank(a) - rank(b));
    }

    /* ---- 便签折叠 / 展开（数量多时默认只显示前 NOTE_COLLAPSE_N 条） ----
       展开态为客户端偏好，记忆于 localStorage；切换带容器高度过渡动画（测量式：
       记录切换前后容器实际高度做 height 过渡，结束后恢复 auto，布局不抖动）。 */
    const NOTE_COLLAPSE_N = 6;
    const NOTE_OPEN_KEY = "oc_dash_notes_open";

    function loadNoteOpen() {
        try { return localStorage.getItem(NOTE_OPEN_KEY) === "1"; } catch (_) { return false; }
    }
    function saveNoteOpen(v) {
        try { localStorage.setItem(NOTE_OPEN_KEY, v ? "1" : "0"); } catch (_) { /* 隐私模式等：仅本次生效 */ }
    }
    let noteOpen = loadNoteOpen();

    /** 重建折叠条并按当前状态隐藏余量便签（渲染后与状态切换共用） */
    function applyNoteFold() {
        const box = $g("#dash-notes");
        if (!box) return;
        const cards = $$(".dash-note", box);
        const fold = !noteOpen && cards.length > NOTE_COLLAPSE_N;
        cards.forEach((c, i) => c.classList.toggle("note-folded", fold && i >= NOTE_COLLAPSE_N));
        const old = $g("#dash-note-foldbar");
        if (old) old.remove();
        if (cards.length <= NOTE_COLLAPSE_N) return;   // 数量少：无折叠交互
        const bar = document.createElement("div");
        bar.id = "dash-note-foldbar";
        bar.className = "dash-note-foldbar";
        bar.innerHTML = noteOpen
            ? '<span class="text-xs text-muted">已展开全部 ' + cards.length + ' 条</span>' +
              '<button type="button" class="btn btn-outline btn-xs">收起 ▴</button>'
            : '<span class="text-xs text-muted">还有 ' + (cards.length - NOTE_COLLAPSE_N) + ' 条备忘录</span>' +
              '<button type="button" class="btn btn-outline btn-xs">展开全部 ▾</button>';
        bar.querySelector("button").onclick = toggleNotesOpen;
        box.insertAdjacentElement("afterend", bar);
    }

    /** 切换折叠 / 展开：测量式高度过渡（切换前后各取一次实际高度），避免内容突兀跳变 */
    function toggleNotesOpen() {
        const box = $g("#dash-notes");
        if (!box) return;
        const h0 = box.offsetHeight;
        noteOpen = !noteOpen;
        saveNoteOpen(noteOpen);
        applyNoteFold();
        const h1 = box.offsetHeight;
        if (Math.abs(h1 - h0) < 2) return;   // 高度几乎不变（视口换列数等），直接结束
        box.style.overflow = "hidden";       // 动画期间裁切，避免内容露出/阴影溢出
        box.style.height = h0 + "px";
        void box.offsetHeight;               // 强制 reflow 使起始高度生效
        box.style.transition = "height .3s ease";
        box.style.height = h1 + "px";
        box.addEventListener("transitionend", function te(e) {
            if (e.propertyName !== "height") return;
            box.removeEventListener("transitionend", te);
            box.style.transition = "";
            box.style.overflow = "";
            box.style.height = "";           // 恢复自然高度（auto），后续增删不残留固定值
        });
    }

    function renderNotes(notes) {
        const box = $g("#dash-notes");
        notes = applyNoteOrder(notes);   // 每次渲染套用本地自定义顺序（刷新/重访保持）
        box.innerHTML = notes.length ? notes.map(n =>
            '<div class="dash-note dash-note-' + esc(n.color || "yellow") + '" data-id="' + n.id + '">' +
                '<textarea class="dash-note-ta" rows="3" maxlength="' + NOTE_MAX + '" title="点击编辑，失焦自动保存">' + esc(n.content) + '</textarea>' +
                '<div class="dash-note-foot">' +
                    '<span class="dash-note-drag" draggable="true" title="拖动调整便签顺序">⠿</span>' +
                    '<span class="text-xs text-muted" title="最近更新">' + esc((n.updated_at || "").slice(5, 16)) + '</span>' +
                    '<span class="dash-note-btns">' +
                        (NOTE_COLORS.map(c =>
                            '<button type="button" class="dash-note-color dash-note-mini' +
                            ((n.color || "yellow") === c ? " on" : "") + '" data-c="' + c + '" title="换底色"></button>').join("")) +
                        '<button type="button" class="dash-note-del" title="删除便签">✕</button>' +
                    '</span>' +
                '</div>' +
            '</div>').join("")
            : '<div class="text-sm text-muted" style="padding:4px 2px 8px">还没有便签，在下方写一条吧。</div>';
        applyNoteFold();   // 折叠 / 展开状态与折叠条（每次渲染按记忆状态应用，无动画）
        bindNoteDnD(box);

        // 编辑：失焦自动保存（内容变化才请求）
        $$(".dash-note", box).forEach(card => {
            const id = +card.dataset.id;
            const ta = $(".dash-note-ta", card);
            ta.addEventListener("focus", () => card.classList.add("editing"));
            ta.addEventListener("blur", async () => {
                card.classList.remove("editing");
                const note = notes.find(x => x.id === id);
                if (!note || ta.value.trim() === (note.content || "").trim()) return;
                if (!ta.value.trim()) { window.toast("便签内容不能为空", "warn"); ta.value = note.content; return; }
                note.content = ta.value.trim();
                try {
                    await window.api("/api/study/notes/" + id, { method: "PUT", body: { content: note.content, color: note.color } });
                    await reloadNotes(false);
                } catch (e) { window.toast(e.message, "error"); }
            });
            // 换底色
            $$(".dash-note-mini", card).forEach(btn => btn.onclick = async () => {
                const note = notes.find(x => x.id === id);
                if (!note || note.color === btn.dataset.c) return;
                note.color = btn.dataset.c;
                try {
                    await window.api("/api/study/notes/" + id, { method: "PUT", body: { content: note.content, color: note.color } });
                    await reloadNotes(false);
                } catch (e) { window.toast(e.message, "error"); }
            });
            // 删除
            $(".dash-note-del", card).onclick = async () => {
                const v = await window.qmodal({
                    title: "删除便签",
                    html: "<p>确定删除这条便签吗？删除后不可恢复。</p>",
                    buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "删除", value: 1, type: "danger" }],
                });
                if (v !== 1) return;
                try {
                    await window.api("/api/study/notes/" + id, { method: "DELETE" });
                    window.toast("便签已删除", "ok");
                    await reloadNotes(false);
                } catch (e) { window.toast(e.message, "error"); }
            };
        });
    }

    /* ---- 便签拖拽排序交互（事件委托绑一次；实时移动 DOM 节点做插入预览，O(1)/次，百条便签仍流畅） ---- */
    function bindNoteDnD(box) {
        if (box.__noteDndBound) return;
        box.__noteDndBound = true;
        const st = { id: null, el: null, beforeIds: [], dropped: false };

        box.addEventListener("dragstart", (e) => {
            const handle = e.target.closest(".dash-note-drag");
            if (!handle) return;
            const card = handle.closest(".dash-note");
            if (!card) return;
            st.id = +card.dataset.id;
            st.el = card;
            st.dropped = false;
            st.beforeIds = $$(".dash-note", box).map(c => +c.dataset.id);
            card.classList.add("dragging");
            e.dataTransfer.effectAllowed = "move";
            try { e.dataTransfer.setData("text/plain", String(st.id)); } catch (_) { /* 兼容兜底 */ }
            try { e.dataTransfer.setDragImage(card, 24, 16); } catch (_) { /* 部分浏览器不支持，忽略 */ }
        });

        box.addEventListener("dragover", (e) => {
            if (!st.el) return;
            e.preventDefault();   // 允许放置
            const tgt = e.target.closest(".dash-note");
            if (!tgt || tgt === st.el) return;
            tgt.classList.add("drop-target");
            const rect = tgt.getBoundingClientRect();
            const before = e.clientY < rect.top + rect.height / 2;
            // 实时反馈：直接移动被拖节点到插入点（不整面板重渲染）
            box.insertBefore(st.el, before ? tgt : tgt.nextSibling);
        });
        box.addEventListener("dragleave", (e) => {
            const tgt = e.target.closest(".dash-note");
            if (tgt) tgt.classList.remove("drop-target");
        });

        box.addEventListener("drop", () => { st.dropped = true; });   // dragend 据此区分「完成放置」与「中途取消」

        box.addEventListener("dragend", () => {
            if (!st.el) return;
            st.el.classList.remove("dragging");
            $$(".dash-note.drop-target", box).forEach(c => c.classList.remove("drop-target"));
            const finish = () => { st.id = null; st.el = null; st.beforeIds = []; st.dropped = false; };
            // 需求 4b：拖拽未完成（Esc 取消/丢到面板外）→ 回滚原位，不提示成功
            if (!st.dropped) {
                // 按拖拽前顺序重排恢复原位（仅 DOM 操作，无请求、无任何提示）
                st.beforeIds.forEach(id => {
                    const c = $('.dash-note[data-id="' + id + '"]', box);
                    if (c) box.appendChild(c);
                });
                finish();
                return;
            }
            // 需求 4a/4c：仅当顺序确实变化且成功落盘才提示成功
            const ids = $$(".dash-note", box).map(c => +c.dataset.id);
            const changed = st.beforeIds.length !== ids.length ||
                st.beforeIds.some((v, i) => v !== ids[i]);
            if (!changed) { finish(); return; }
            if (saveNoteOrder(ids)) {
                // 同步内存数组顺序（后续编辑/换色按 id 查找，不受影响；保持基准一致）
                const map = new Map(notesArr.map(n => [n.id, n]));
                notesArr = ids.map(i => map.get(i)).filter(Boolean);
                window.toast("便签顺序已保存", "ok");
            } else {
                window.toast("排序保存失败：浏览器本地存储不可用（隐私模式？），顺序仅本次生效", "error");
            }
            finish();
        });
    }

    async function reloadNotes(showTip) {
        try {
            const r = await window.api("/api/study/notes");
            notesArr = r.notes || [];
            renderNotes(notesArr);
            calData = r.calendar || {};
            renderCalendar();
            if (showTip) window.toast("便签已更新", "ok");
        } catch (e) { window.toast(e.message, "error"); }
    }

    // 新便签：颜色选择 + 添加（Ctrl+Enter 快捷保存）
    $$("#dash-note-colors .dash-note-color").forEach(btn => btn.onclick = () => {
        newNoteColor = btn.dataset.c;
        $$("#dash-note-colors .dash-note-color").forEach(x => x.classList.toggle("on", x === btn));
    });
    let noteAdding = false;   // 保存期间防重入：双击/按钮+快捷键连发只创建一条
    async function addNote() {
        if (noteAdding) return;
        const ta = $g("#dash-note-new");
        const content = ta.value.trim();
        if (!content) { window.toast("便签内容不能为空", "warn"); return; }
        if (content.length > NOTE_MAX) { window.toast("便签内容最多 " + NOTE_MAX + " 字", "warn"); return; }
        noteAdding = true;
        const btn = $g("#dash-note-add-btn");
        if (btn) btn.disabled = true;
        try {
            await window.api("/api/study/notes", { method: "POST", body: { content, color: newNoteColor } });
            ta.value = "";
            newNotePending = false;
            if (!noteOpen) { noteOpen = true; saveNoteOpen(true); }   // 新写的便签排在末尾：自动展开避免"刚写就不见"
            await reloadNotes(false);
            window.toast("便签已添加", "ok");
        } catch (e) { window.toast(e.message, "error"); }
        finally {
            noteAdding = false;
            if (btn) btn.disabled = false;
        }
    }
    $g("#dash-note-add-btn").onclick = addNote;
    $g("#dash-note-new").addEventListener("input", () => { newNotePending = true; });
    $g("#dash-note-new").addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); addNote(); }
    });

    /* ================= 便签自动保存：从书房切换到其他模块时兜底落库 =================
       触发：pagehide / beforeunload / 页面转入后台（visibilitychange）。
       兜底范围：① 新便签输入框有内容未保存 → 自动创建；② 便签卡片 textarea
       已改动但失焦保存未发生 → 自动更新。使用 fetch keepalive 保证导航期间请求不丢。 */
    function flushPendingNotes() {
        const ops = [];
        const ta = $g("#dash-note-new");
        if (newNotePending && ta && ta.value.trim()) {
            ops.push({ m: "POST", url: "/api/study/notes",
                       body: { content: ta.value.trim(), color: newNoteColor } });
        }
        $$("#dash-notes .dash-note").forEach(card => {
            const note = notesArr.find(x => x.id === +card.dataset.id);
            const taN = $(".dash-note-ta", card);
            if (!note || !taN) return;
            const v = taN.value.trim();
            if (v && v !== (note.content || "").trim()) {
                ops.push({ m: "PUT", url: "/api/study/notes/" + note.id,
                           body: { content: v, color: note.color } });
            }
        });
        ops.forEach(op => {
            try {
                fetch(op.url, { method: op.m, keepalive: true,
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify(op.body) });
            } catch (_) { /* 页面卸载期尽最后努力，失败不阻断导航 */ }
        });
        if (ops.length) newNotePending = false;
    }
    window.addEventListener("pagehide", flushPendingNotes);
    window.addEventListener("beforeunload", flushPendingNotes);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flushPendingNotes();
    });

    /* ================= 日历备注 ================= */

    let calData = {};            // {"YYYY-MM-DD": content}
    let calYear = new Date().getFullYear();
    let calMonth = new Date().getMonth();   // 0-based

    const pad = (n) => String(n).padStart(2, "0");
    const dateKey = (y, m, d) => y + "-" + pad(m + 1) + "-" + pad(d);

    function renderCalendar() {
        const grid = $g("#dash-cal-grid");
        $g("#dash-cal-title").textContent = calYear + " 年 " + (calMonth + 1) + " 月";
        const first = new Date(calYear, calMonth, 1);
        let startDow = (first.getDay() + 6) % 7;        // 周一=0
        const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
        const today = new Date();
        const todayKey = dateKey(today.getFullYear(), today.getMonth(), today.getDate());

        let html = "";
        for (let i = 0; i < startDow; i++) html += '<span class="dash-cal-cell blank"></span>';
        for (let d = 1; d <= daysInMonth; d++) {
            const key = dateKey(calYear, calMonth, d);
            const has = !!(calData[key] || "").trim();
            const isToday = key === todayKey;
            html += '<button type="button" class="dash-cal-cell' + (has ? " has-note" : "") +
                (isToday ? " today" : "") + '" data-d="' + d + '" title="' +
                (has ? esc(calData[key]) : "点击添加备注") + '">' +
                '<span class="dash-cal-day">' + d + '</span>' +
                (has ? '<span class="dash-cal-dot"></span>' : "") +
                (isToday ? '<span class="dash-cal-today-tag">今</span>' : "") +
                '</button>';
        }
        grid.innerHTML = html;
        $$(".dash-cal-cell[data-d]", grid).forEach(cell => cell.onclick = () => editCalNote(+cell.dataset.d));
        renderTodayTip();
    }

    /** 当日备注提醒：系统日期到达已备注日期时，在日历顶部展示 */
    function renderTodayTip() {
        const tip = $g("#dash-cal-tip");
        const today = new Date();
        const key = dateKey(today.getFullYear(), today.getMonth(), today.getDate());
        const content = (calData[key] || "").trim();
        if (content) {
            tip.innerHTML = '<span class="dash-cal-tip-ico">📌</span><span class="dash-cal-tip-txt"><b>今日备注（' + key + '）：</b>' + esc(content) + '</span>';
            tip.classList.remove("hidden");
        } else {
            tip.classList.add("hidden");
            tip.innerHTML = "";
        }
    }

    async function editCalNote(day) {
        const key = dateKey(calYear, calMonth, day);
        const cur = calData[key] || "";
        const v = await window.qmodal({
            title: "📅 " + key + " 的备注",
            html: '<textarea id="cal-note-ta" class="inp" rows="4" maxlength="' + NOTE_MAX + '" ' +
                  'placeholder="写下这一天要做 / 要记的事…（≤' + NOTE_MAX + ' 字）">' + esc(cur) + '</textarea>' +
                  '<div class="text-xs text-muted mt-2">清空内容并保存即删除该日备注。</div>',
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                { text: "清除备注", value: 2, type: "danger" },
                { text: "保存备注", value: 1, type: "primary" },
            ],
            onMount: (panel) => { $("#cal-note-ta", panel).focus(); },
        });
        if (v === 0) return;
        const content = v === 2 ? "" : ($("#cal-note-ta") ? $("#cal-note-ta").value.trim() : "");
        if (v === 1 && !content) { window.toast("备注内容为空：如需删除请点「清除备注」", "warn"); return; }
        try {
            const r = await window.api("/api/study/calendar/" + key, { method: "PUT", body: { content } });
            calData[key] = content;
            renderCalendar();
            window.toast(r && r.msg ? r.msg : "备注已保存", "ok");
        } catch (e) { window.toast(e.message, "error"); }
    }

    $g("#dash-cal-prev").onclick = () => {
        calMonth--; if (calMonth < 0) { calMonth = 11; calYear--; }
        renderCalendar();
    };
    $g("#dash-cal-next").onclick = () => {
        calMonth++; if (calMonth > 11) { calMonth = 0; calYear++; }
        renderCalendar();
    };
    $g("#dash-cal-today").onclick = () => {
        const t = new Date();
        calYear = t.getFullYear(); calMonth = t.getMonth();
        renderCalendar();
    };

    /* ================= 首次加载 ================= */

    try {
        const d = await window.api("/api/dashboard?fresh=1");   // O5：初始加载绕缓存拿最新聚合
        render(d);
    } catch (e) {
        $g("#dash-loading").innerHTML = '<span class="text-sm text-muted">加载失败：' + esc(e.message) + '</span>';
    }

    /* ================= 关系探索（v3.3：只读推荐，独立于 30s 轮询） ================= */

    const EXPLORE_IGNORE_KEY = "oc_rel_explore_ignore";

    function loadExploreIgnore() {
        try {
            const v = JSON.parse(localStorage.getItem(EXPLORE_IGNORE_KEY) || "[]");
            return Array.isArray(v) ? v.map(String).filter(Boolean) : [];
        } catch (_) { return []; }
    }

    function saveExploreIgnore(ids) {
        try { localStorage.setItem(EXPLORE_IGNORE_KEY, JSON.stringify(ids)); return true; }
        catch (_) { return false; }
    }

    function dexpAva(p) {
        return p && p.cover
            ? '<img class="dexp-ava" src="' + imgUrl(p.cover) + '" alt="" onerror="imgErr(this)">'
            : '<span class="dexp-ava dexp-ava-ph">👤</span>';
    }

    function renderExplore(data) {
        const box = $g("#dexp-list");
        if (!box) return;
        if (data && data.cold_start) {
            box.innerHTML = '<div class="text-sm text-muted">关系网还太小，先连几条关系或好感再来看探索结果</div>';
            return;
        }
        const ignored = new Set(loadExploreIgnore());   // Set 过滤，O(1)
        const rows = ((data && data.pairs) || []).filter(p => !ignored.has(p.a.id + "-" + p.b.id));
        if (!rows.length) {
            box.innerHTML = '<div class="text-sm text-muted">暂无待探索的关系缺口</div>';
            return;
        }
        box.innerHTML = rows.map(p => {
            const key = p.a.id + "-" + p.b.id;
            return '<div class="dexp-row" data-key="' + key + '">' +
                '<div class="dexp-pair">' +
                    dexpAva(p.a) +
                    '<span class="dexp-name" data-goto="' + p.a.id + '" title="点击查看「' + esc(p.a.name) + '」档案">' + esc(p.a.name) + '</span>' +
                    '<span class="dexp-link">—</span>' +
                    dexpAva(p.b) +
                    '<span class="dexp-name" data-goto="' + p.b.id + '" title="点击查看「' + esc(p.b.name) + '」档案">' + esc(p.b.name) + '</span>' +
                '</div>' +
                '<span class="dexp-score" title="综合推荐分（0~100）">' + Math.round((p.score || 0) * 100) + '</span>' +
                '<div class="dexp-reasons">' + (p.reasons || []).map(r => '<div>' + esc(r) + '</div>').join("") + '</div>' +
                '<button type="button" class="dexp-x" data-x="' + key + '" title="忽略该推荐（不再展示）">✕</button>' +
            '</div>';
        }).join("");
        // 点击姓名 → 首页打开对应角色档案（照抄完成度卡既有模式）
        $$(".dexp-name", box).forEach(el => {
            el.onclick = () => { location.href = "/?open=" + el.dataset.goto; };
        });
        // ✕ 忽略：写 localStorage JSON 数组（便签排序同款读写模式），刷新后仍生效
        $$(".dexp-x", box).forEach(btn => {
            btn.onclick = () => {
                const ig = loadExploreIgnore();
                if (!ig.includes(btn.dataset.x)) ig.push(btn.dataset.x);
                if (saveExploreIgnore(ig)) {
                    const row = btn.closest(".dexp-row");
                    if (row) row.remove();
                    if (!$g("#dexp-list .dexp-row")) renderExplore(data);   // 全部忽略完 → 空态
                }
            };
        });
    }

    async function loadExplore(fresh) {
        try {
            renderExplore(await window.api("/api/relations/explore" + (fresh ? "?fresh=1" : "")));
        } catch (_) { /* 静默降级：不阻塞书房其他卡片 */ }
    }

    // 首次加载异步发起，绝不进入 30 秒轮询（refreshStats 只拉 /api/dashboard）
    loadExplore(false);
    $g("#dexp-refresh").onclick = () => loadExplore(true);
    await reloadNotes(false);
})();
