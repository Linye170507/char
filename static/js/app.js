/* ====================================================================
   app.js —— 首页（角色档案画廊）交互脚本
   --------------------------------------------------------------------
   功能覆盖：
     · 角色卡片画廊：网格 / 列表 / 瀑布流三种视图 + 横向长画廊（滚轮横滚）
     · 搜索 + 标签 / 分组 / 状态多条件叠加筛选
     · 编辑模式下卡片拖拽排序（保存到后端）、置顶优先展示
     · 【今日角色】抽取弹窗（共享模块 today.js，入口在书房页；本页仅保留画廊徽标）
     · 角色详情抽屉（属性表 / 富文本故事 / 剧透遮挡 / 图集浏览 / 全屏预览）
     · 沉浸阅读模式（←/→ 切换图片、Esc 退出）
     · 编辑弹窗：富文本（B/I/剧透）、标签与分组勾选与新建、属性增删拖拽、
       图集上传/图注/设封面、草稿自动保存与恢复、未保存三选一确认
     · 批量模式：全选/反选/清空、批量标签/分组/状态/置顶/删除、批量拼接图
     · 角色卡分享图（html2canvas 合图）与 PNG 下载
   依赖全局（common.js）：$ $$ api toast openModal closeModal qmodal
        escapeHtml imgUrl imgErr renderRich applySpoilerState foldLong
        STATUS_MAP STATUS_CLASS STATUS_COLOR DEFAULT_IMG
   ==================================================================== */

"use strict";

(async function () {
        /* ================= 〇、编辑功能包（app.edit.js）懒加载基建 =================
           §六/§十二/§十三/§十四/§十六A 已拆分至 app.edit.js（约 4000 行，仅编辑相关功能）。
           本段必须位于 IIFE 首个 await 之前同步执行：app.edit.js（编辑模式 defer 急加载 /
           浏览模式点击入口动态注入）依赖 window.OC.host 先就绪。
           宿主能力经 OC.host 注入：const 绑定用 getter（此时仍在 TDZ，调用时已初始化），
           函数声明直接引用（提升可用）。 */
        const OC = window.OC = window.OC || { };
        OC.host = {
            get API_CHARS() { return API_CHARS; },
            get KEY_groupSort() { return KEY_groupSort; },
            get KEY_tagSort() { return KEY_tagSort; },
            get galleryEl() { return galleryEl; },
            get batchBar() { return batchBar; },
            get batchCountEl() { return batchCountEl; },
            get st() { return st; },
            get editCtx() { return editCtx; },
            set editCtx(v) { editCtx = v; },
            get esc() { return esc; },
            affMergeOrder, hasFilters, tagStyle, render, renderGroupStack,
            loadMeta, loadData, chipsFoldHeight, openChar, closeDrawer, branchList,
        };
        /** 动态加载编辑功能包（幂等）：script 注入 → 工厂实例化 → resolve(OC.edit) */
        function loadEditChunk() {
            if (OC.edit) return Promise.resolve(OC.edit);
            if (OC._editLoading) return OC._editLoading;
            OC._editLoading = new Promise((resolve, reject) => {
                const done = () => {
                    try { if (!OC.edit && OC.editFactory) OC.edit = OC.editFactory(OC.host); } catch (e) { OC._editLoading = null; reject(e); return; }
                    if (OC.edit) resolve(OC.edit); else { OC._editLoading = null; reject(new Error("编辑功能包初始化失败")); }
                };
                if (OC.editFactory) return done();   // 编辑模式已随首帧急加载注册工厂
                const s = document.createElement("script");
                s.src = window.__EDIT_CHUNK_SRC__ || "/static/js/app.edit.js";
                s.onload = done;
                s.onerror = () => { OC._editLoading = null; s.remove(); reject(new Error("编辑功能包加载失败，请刷新重试")); };
                document.head.appendChild(s);
            });
            return OC._editLoading;
        }
        const whenEditChunk = () => (OC.edit ? Promise.resolve(OC.edit) : loadEditChunk());

        /* —— 拆分薄桩：宿主对编辑功能包的引用全部经同名桩转发（调用点零改动） ——
           异步桩（openTagManager/openGroupManager/openEdit/confirmDeleteChar/enterBatch/
           exitBatch/runBatch/batch*Flow）：仅编辑模式可达的用户入口，首次点击时加载功能包；
           同步桩（updateBatchUI/batchSelIds/collectDraft/dragBlockReason）：调用方在渲染 /
           beforeunload 等同步路径，未加载时按安全缺省返回（浏览模式下不会触发实际逻辑）。 */
        function openTagManager() { return whenEditChunk().then(m => m.openTagManager()).catch(e => toast(e.message, "error")); }
        function openGroupManager() { return whenEditChunk().then(m => m.openGroupManager()).catch(e => toast(e.message, "error")); }
        function openCharOrderManager() { return whenEditChunk().then(m => m.openCharOrderManager()).catch(e => toast(e.message, "error")); }
        function openEdit(char) { return whenEditChunk().then(m => m.openEdit(char)).catch(e => toast(e.message, "error")); }
        function confirmDeleteChar(char) { return whenEditChunk().then(m => m.confirmDeleteChar(char)).catch(e => toast(e.message, "error")); }
        function enterBatch() { return whenEditChunk().then(m => m.enterBatch()).catch(e => toast(e.message, "error")); }
        function exitBatch() { return whenEditChunk().then(m => m.exitBatch()).catch(e => toast(e.message, "error")); }
        function runBatch(action, extra) { return whenEditChunk().then(m => m.runBatch(action, extra)).catch(e => toast(e.message, "error")); }
        function batchTagsFlow() { return whenEditChunk().then(m => m.batchTagsFlow()).catch(e => toast(e.message, "error")); }
        function batchGroupsFlow() { return whenEditChunk().then(m => m.batchGroupsFlow()).catch(e => toast(e.message, "error")); }
        function batchStatusFlow() { return whenEditChunk().then(m => m.batchStatusFlow()).catch(e => toast(e.message, "error")); }
        function batchDeleteFlow() { return whenEditChunk().then(m => m.batchDeleteFlow()).catch(e => toast(e.message, "error")); }
        function updateBatchUI() { if (OC.edit) OC.edit.updateBatchUI(); }
        function batchSelIds() { return OC.edit ? OC.edit.batchSelIds() : []; }
        function collectDraft() { return OC.edit ? OC.edit.collectDraft() : null; }
        function dragBlockReason() { return OC.edit ? OC.edit.dragBlockReason() : "功能模块加载中，请稍候"; }

    await window.commonReady;   // 等待公共层（模式切换 / 剧透开关 / 设置加载）就绪

    const API_CHARS = "/api/characters";   // main character API (unified constant, prevents scattered literals)

    /* localStorage key unified constants (used in multiple places across the file, prevents scattered literals) */
    const KEY_exportCfg = "oc_export_cfg";
    const KEY_filters = "oc_filters";
    const KEY_groupSort = "oc_group_sort";
    const KEY_groupSubview = "oc_group_subview";
    const KEY_hscroll = "oc_hscroll";
    const KEY_tagSort = "oc_tag_sort";


    /* ================= 一、DOM 与全局状态 ================= */
    const galleryEl = $("#gallery");
    const searchInp = $("#search-inp");
    const filterBtn = $("#filter-btn");
    const filterPanel = $("#filter-panel");
    const filterCount = $("#filter-count");
    const activeFiltersBox = $("#active-filters");
    const batchBar = $("#batch-bar");
    const batchCountEl = $("#batch-count");

    const st = {
        chars: [],          // 当前角色列表（含筛选）
        total: 0,           // 系统内角色档案总量（不受筛选影响，提示条展示）
        tags: [],           // 全部标签
        groups: [],         // 全部分组
        worlds: [],         // 全部世界观资料（筛选下拉用）
        collections: [],    // 全部故事合集（筛选下拉用）
        view: (window.SETTINGS.view_mode || "grid"),           // 当前视图
        hscroll: localStorage.getItem(KEY_hscroll) === "1",   // 横廊开关（本地记住）
        filters: { q: "", tags: new Set(), groups: new Set(), status: "", collections: new Set(), worlds: new Set(), starred: false, multistate: false, stateName: "" },
        fSearch: { tags: "", groups: "" },   // 筛选面板标签/分组搜索词（仅内存态：chip 点击重渲染间保持，刷新不保留）
        batch: false,       // 是否批量选择模式
        sel: new Set(),     // 已选角色 ID
        dragSrc: null,      // 拖拽排序源卡片 ID
        dragCommitted: false,   // 本次拖拽是否已进入正常 drop 提交流程
        dragOrigOrder: null,    // 拖拽开始时的可见卡顺序快照（判定“顺序是否真的变了”）
        suppressClick: false, // 拖拽结束后抑制一次 click
        groupStack: { active: false, gid: null, gname: "", virtual: false, subView: "grid" }, // 故事分组堆叠视图二级页状态
    };

    /* 筛选条件记忆：刷新页面后恢复上次选择的 标签/分组/状态/合集/世界观 */
    try {
        const saved = JSON.parse(localStorage.getItem(KEY_filters) || "null");
        if (saved) {
            st.filters.tags = new Set((saved.tags || []).map(Number));
            st.filters.groups = new Set((saved.groups || []).map(Number));
            st.filters.collections = new Set((saved.collections || []).map(Number));
            st.filters.worlds = new Set((saved.worlds || []).map(Number));
            if (saved.status) st.filters.status = saved.status;
            st.filters.starred = !!saved.starred;
            st.filters.multistate = !!saved.multistate;
            if (saved.stateName) st.filters.stateName = String(saved.stateName);
        }
    } catch (e) { /* 损坏的缓存忽略 */ }
    /** 持久化当前筛选条件到 localStorage（renderFilterPanel 每次变更后统一调用） */
    function saveFilters() {
        try {
            localStorage.setItem(KEY_filters, JSON.stringify({
                tags: [...st.filters.tags], groups: [...st.filters.groups],
                status: st.filters.status,
                collections: [...st.filters.collections], worlds: [...st.filters.worlds],
                starred: !!st.filters.starred,
                multistate: !!st.filters.multistate, stateName: st.filters.stateName || "",
            }));
        } catch (e) { /* 存储不可用时不阻断 */ }
    }

    /* 抽屉 / 图集 / 预览相关状态 */
    let drawerMask = null;              // 当前详情抽屉元素
    let drawerSwitchBusy = false;       // 抽屉状态切换淡入淡出进行中标志（防连点竞态）
    let galList = [];                   // 抽屉当前选中子图集的图片 [{path, caption}]
    let galAlbums = [];                 // 抽屉子图集列表 [{id,name,note,images}]
    let galAlbumIdx = 0;                // 当前选中的子图集索引
    let galIdx = 0;
    let viewerEl = null;                // 全屏图片预览层
    let viewerList = [], viewerIdx = 0;
    let immersiveEl = null, immersiveIdx = 0, immersiveList = [];

    /* 编辑弹窗上下文 */
    let editCtx = null;   // { char, draftKey, dirty, albums, formCover, timer, mask }

    /** 合并人际关系分组展示顺序：已保存自定义序 → 设置页预设序 → 其余按出现序（编辑区与详情抽屉共用） */
    function affMergeOrder(saved, present) {
        const preset = window.affGroupNames();
        const sv = (Array.isArray(saved) ? saved : []).filter(g => present.includes(g));
        const rest = present.filter(g => !sv.includes(g));
        return sv.concat(preset.filter(g => rest.includes(g)), rest.filter(g => !preset.includes(g)));
    }

    /* ================= 二、通用小工具 ================= */

    /** 状态徽章 HTML（未知/空一律按「未知」浅灰处理） */
    function stBadge(s) {
        const k = STATUS_MAP[s] ? s : "unknown";
        return `<span class="st-badge ${STATUS_CLASS[k]}"><span class="st-dot"></span>${STATUS_MAP[k]}</span>`;
    }
    const esc = escapeHtml;

    /** 计算当前生效筛选条件数量（用于徽标） */
    function filterActiveCount() {
        return st.filters.tags.size + st.filters.groups.size
            + st.filters.collections.size + st.filters.worlds.size
            + (st.filters.status ? 1 : 0) + (st.filters.starred ? 1 : 0)
            + (st.filters.multistate ? 1 : 0) + (st.filters.stateName ? 1 : 0);
    }
    function hasFilters() {
        return !!(st.filters.q || filterActiveCount());
    }

    /* ---- 角色状态分布聚合 + 客户端状态筛选 ----
       · 聚合：按「状态名称」跨角色合并计数（同名状态合并；空名跳过），
         另计多角色状态（>2 套）数量；基于每次全量拉取结果，随数据变化自动更新
       · 筛选：multistate = 状态数严格大于 2；stateName = 拥有该名称状态（任一状态命中即算）
       · 边界：states 缺失/空数组按 0 套处理（不命中多状态筛选、不参与具名聚合） */
    function buildStateAgg(chars) {
        const byName = new Map();
        let multi = 0;
        (chars || []).forEach(c => {
            const ss = c.states || [];
            if (ss.length > 1) multi++;
            new Set(ss.map(s => (s.name || "").trim())).forEach(n => {
                if (!n) return;
                byName.set(n, (byName.get(n) || 0) + 1);
            });
        });
        return {
            byName: [...byName.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN")),
            multi, total: (chars || []).length,
        };
    }
    function clientStateFilter(c) {
        const ss = c.states || [];
        if (st.filters.multistate && ss.length <= 1) return false;
        if (st.filters.stateName && !ss.some(s => (s.name || "").trim() === st.filters.stateName)) return false;
        return true;
    }

    /* ================= 三、数据加载与画廊渲染 ================= */

    /** 骨架屏：加载过程展示占位卡片，杜绝白板 */
    function renderSkeleton() {
        let h = "";
        for (let i = 0; i < 8; i++) h += '<div class="skeleton"><div class="sk-cover"></div><div style="height:52px"></div></div>';
        galleryEl.className = "skel-grid";
        galleryEl.innerHTML = h;
    }

    /** 空状态占位 */
    function renderEmpty() {
        galleryEl.className = "";
        if (st.chars.length === 0 && !hasFilters()) {
            // 档案库完全为空：引导添加第一位角色
            galleryEl.innerHTML =
                '<div class="empty-tip">' +
                '<div class="empty-icon">📁</div>' +
                '<div class="empty-main">档案库还是空的</div>' +
                '<div class="empty-sub">点击「＋ 添加你的第一位角色」，开启这部故事的人物档案</div>' +
                '<button class="btn" id="empty-new-btn" data-edit-only>＋ 添加你的第一位角色</button>' +
                '<span class="text-xs text-muted">浏览模式下如需添加，请先切换为编辑模式</span>' +
                "</div>";
            const nb = $("#empty-new-btn");
            if (nb) nb.onclick = () => { if (window.EDIT_MODE) openEdit(null); else toast("当前为浏览模式，请先切换到编辑模式", "warn"); };
            // 首次打开系统且档案库为空：自动弹出新手向导弹窗（同浏览器仅一次，可跳过/帮助页重开）
            if (!window.onboardDone() && !window.__obStarted) {
                window.__obStarted = true;
                window.openOnboarding();
            }
            return;
        }
        // 有筛选条件但无匹配结果
        galleryEl.innerHTML =
            '<div class="empty-tip">' +
            '<div class="empty-icon">🔍</div>' +
            '<div class="empty-main">没有匹配的角色</div>' +
            '<div class="empty-sub">试试调整搜索关键词，或清除筛选条件</div>' +
            '<button class="btn btn-outline btn-sm" id="clear-filter-btn">清除全部筛选</button>' +
            "</div>";
        $("#clear-filter-btn").onclick = clearFilters;
    }

    /** 标签便签配色：由标签色生成「浅底 + 同色系深字」，保证 WCAG AA 对比度 */
    function tagStyle(color) {
        const m = /^#?([0-9a-fA-F]{6})$/.exec(String(color || "").trim());
        if (!m) return "background:#efe7d3;color:#5a4a30";
        const n = parseInt(m[1], 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;   // 相对亮度 0-1
        const k = 0.3 + lum * 0.35;                              // 越亮压得越深，保证对比度
        const bg = "rgb(" + Math.round(r + (255 - r) * 0.86) + "," + Math.round(g + (255 - g) * 0.86) + "," + Math.round(b + (255 - b) * 0.86) + ")";
        const tx = "rgb(" + Math.round(r * (1 - k)) + "," + Math.round(g * (1 - k)) + "," + Math.round(b * (1 - k)) + ")";
        return "background:" + bg + ";color:" + tx;
    }

    /** 单张角色卡片 HTML（档案袋样式，自上而下：封面 → 名称+状态角标 → 简介 → 故事分组区 → 标签区）
        层级原则：名字是卡片身份主体，分组/标签是检索元数据，元数据不得压在名字上方 */
    function cardHTML(c) {
        const stKey = STATUS_MAP[c.status] ? c.status : "unknown";
        // 实际生效视图：分组堆叠二级页内为 groupStack.subView（此时 st.view 仍为 "storygroups"），
        // 否则列表模式卡片缺 in-list 修饰类，会以网格信封样式被拉伸至全宽
        const effView = st.groupStack.active ? st.groupStack.subView : st.view;
        const inList = effView === "list" && !st.hscroll ? " in-list" : "";
        const sel = st.sel.has(c.id) ? " selected-card" : "";
        const todayBadge = TodayDraw.todayCharId() === Number(c.id)
            ? '<span class="today-badge" title="今日角色">📅 今日角色</span>' : "";
        // —— 故事分组区：档案封条样式，独占一行，最多 3 个 + "+N" ——
        const gs = c.groups || [];
        const gChips = gs.slice(0, 3).map(g =>
            `<span class="grp-chip" data-gid="${g.id}" title="点击查看同分组角色">📁${esc(g.name)}</span>`).join("");
        const gMore = gs.length > 3
            ? `<span class="grp-chip grp-more">+${gs.length - 3}</span>` : "";
        const groupsHTML = (gChips || gMore)
            ? `<div class="char-card-groups">${gChips}${gMore}</div>` : "";
        // —— 标签区：便签药丸样式，独占一行，最多 4 个 + "+N" ——
        const ts = c.tags || [];
        const tChips = ts.slice(0, 4).map(t =>
            `<span class="tag-pill" data-tid="${t.id}" style="${tagStyle(t.color)}" title="点击按该标签筛选">${esc(t.name)}</span>`).join("");
        const tMore = ts.length > 4
            ? `<span class="tag-pill tag-more">+${ts.length - 4}</span>` : "";
        const tagsHTML = (tChips || tMore)
            ? `<div class="char-card-tags">${tChips}${tMore}</div>` : "";
        // —— 多角色状态角标：≥2 套状态的角色卡显著标识（封面左上角；悬浮列出全部状态名） ——
        const nStates = (c.states || []).length;
        const statesBadge = nStates >= 2
            ? `<span class="states-badge" title="多角色状态：共 ${nStates} 套——${esc((c.states || []).map(s => s.name || "未命名状态").join(" / "))}">🎭 ×${nStates}</span>` : "";
        // —— 档案编号徽标：设置开启时显示 No.xx（自定义编号，未设置回退角色 ID） ——
        const archNoBadge = window.SETTINGS.show_archive_no === "1"
            ? `<span class="arch-no-badge" title="档案编号（可在编辑弹窗自定义）">No.${c.archive_no || c.id}</span>` : "";
        const dragOK = window.EDIT_MODE && !st.batch && !st.hscroll && dragBlockReason() === null;
        // 无封面：不兜底加载硬编码羊皮纸色的 default_cover.svg（暗色主题下与卡片反差过大），
        // 改为内联 SVG 人物剪影 + 主题 token 上色（currentColor 继承 CSS 变量），限高不与真实立绘等大
        const noCover = !(c.cover_eff || c.cover);
        const coverHTML = noCover
            ? '<div class="char-card-cover char-card-nocover">' +
              '<svg viewBox="0 0 600 800" preserveAspectRatio="xMidYMid meet" aria-hidden="true">' +
              '<circle cx="300" cy="330" r="118" fill="currentColor"/>' +
              '<path d="M124 716c10-186 90-274 176-274s166 88 176 274z" fill="currentColor"/></svg>' +
              '<span class="nocover-label">待补充立绘</span>' +
              statesBadge + "</div>"
            : `<div class="char-card-cover"><img src="${imgUrl(c.cover_eff || c.cover)}" alt="${esc(c.name)}" loading="lazy" draggable="false" onerror="imgErr(this)">${statesBadge}</div>`;
        return (
            `<div class="char-card${inList}${sel}${c.starred ? " char-card-star" : ""}" data-id="${c.id}">` +
            '<div class="char-card-tab"></div>' + todayBadge +
            `<input type="checkbox" class="char-card-check" ${st.sel.has(c.id) ? "checked" : ""} data-id="${c.id}">` +
            (dragOK ? '<span class="char-drag-handle" title="拖动调整顺序" aria-label="拖动调整顺序">' +
                // 六点抓握图标（通用拖拽符号，currentColor 随主题）+ 常显「拖拽」文字标签，
                // 彻底解决纯图标辨识度低的问题
                '<svg viewBox="0 0 10 14" aria-hidden="true">' +
                '<circle cx="2.5" cy="2.5" r="1.5"/><circle cx="7.5" cy="2.5" r="1.5"/>' +
                '<circle cx="2.5" cy="7" r="1.5"/><circle cx="7.5" cy="7" r="1.5"/>' +
                '<circle cx="2.5" cy="11.5" r="1.5"/><circle cx="7.5" cy="11.5" r="1.5"/></svg>' +
                '<i class="dh-txt">拖拽</i></span>' : "") +
            coverHTML +
            '<div class="char-card-body">' +
            `<div class="char-card-title"><div class="char-card-name">${esc(c.name)}</div>` +
            `<div class="char-card-badges">${archNoBadge}${stBadge(c.status)}${c.pinned ? '<span class="pin-badge">📌 置顶</span>' : ""}${c.starred ? '<span class="star-badge" title="星标角色">⭐ 星标</span>' : ""}</div></div>` +
            (c.intro ? `<div class="char-card-intro">${esc(c.intro)}</div>` : "") +
            groupsHTML +
            tagsHTML +
            "</div></div>"
        );
    }

    /** 组装筛选查询参数 */
    function buildQuery() {
        const p = new URLSearchParams();
        if (st.filters.q) p.set("search", st.filters.q);
        if (st.filters.tags.size) p.set("tags", [...st.filters.tags].join(","));
        if (st.filters.groups.size) p.set("groups", [...st.filters.groups].join(","));
        if (st.filters.collections.size) p.set("collections", [...st.filters.collections].join(","));
        if (st.filters.worlds.size) p.set("worlds", [...st.filters.worlds].join(","));
        if (st.filters.status) p.set("status", st.filters.status);
        if (st.filters.starred) p.set("starred", "1");
        const s = p.toString();
        return s ? API_CHARS + "?" + s : API_CHARS;
    }

    /** 画廊提示条：拖拽排序引导（编辑模式 + 卡片视图可见）+ 角色总量（始终可见） */
    function updateHintBar() {
        const bar = $("#gallery-hint");
        if (!bar) return;
        // 空档案库（无筛选无角色）时整条隐藏，交由空状态大引导展示
        if (!st.total && !hasFilters()) { bar.classList.add("hidden"); return; }
        bar.classList.remove("hidden");
        const numEl = $("#ghint-count-num");
        if (numEl) numEl.textContent = st.total;
        // 拖拽引导可见性：批量模式 / 横廊 / 分组堆叠总览页（卡片不可拖）时隐藏；
        // 浏览模式隐藏由 CSS（body:not(.edit-mode)）处理，模式切换刷新后自动生效
        const cardView = st.hscroll ? false : (st.view === "storygroups" ? st.groupStack.active : true);
        bar.classList.toggle("hide-drag", st.batch || !cardView);
        // 编辑模式 + 卡片视图下：允许拖拽显示引导文案；被禁用则显示原因（替代诱导性引导）
        const reason = (window.EDIT_MODE && cardView && !st.batch) ? dragBlockReason() : null;
        const guide = bar.querySelector(".ghint-drag");
        const warn = $("#ghint-drag-warn");
        if (guide) guide.classList.toggle("hidden", !!reason);
        if (warn) {
            warn.textContent = reason ? "⚠ " + reason : "";
            warn.classList.toggle("hidden", !reason);
        }
    }

    /** 非空库首启轻量欢迎：分步向导仅由 renderEmpty 空库路径触发，
     *  导入角色包 / 恢复备份的非空库用户在此兜底（openLiteOnboard 见 common.js） */
    function maybeLiteOnboard() {
        if (!st.chars.length || window.onboardDone() || window.__obStarted) return;
        window.__obStarted = true;
        if (typeof window.openLiteOnboard === "function") window.openLiteOnboard();
    }

    /** 重新渲染画廊（根据当前视图 / 横廊 / 批量模式设置容器类名） */
    function render() {
        maybeLiteOnboard();
        updateHintBar();
        hideGroupPop();
        if (st.view === "storygroups" && !st.groupStack.active) { renderGroupStack(); return; }
        if (!st.chars.length) { renderEmpty(); return; }
        let cls = st.hscroll ? "hscroll" : "mode-" + (st.groupStack.active ? st.groupStack.subView : st.view);
        if (st.batch) cls += " batch-mode";
        galleryEl.className = cls;
        let head = "";
        if (st.view === "storygroups" && st.groupStack.active) {
            // 分组二级页操作区：新建角色并入组 + 封面设置（虚拟组无归属不提供）
            const actions = window.EDIT_MODE && !st.groupStack.virtual
                ? '<span class="gstack-actions">' +
                  '<button type="button" class="btn btn-gold btn-xs" data-gaddchar title="新建角色档案并直接加入该分组">＋ 添加角色</button>' +
                  '<button type="button" class="btn btn-outline btn-xs" data-gcover2 title="选择组内角色图片或上传图片作为本分组封面">🖼 封面设置</button>' +
                  '</span>'
                : "";
            head = `<div class="gstack-back" data-role="gstack-back" title="返回故事分组总览">` +
                `<span>← 返回分组总览</span><span class="gstack-back-name">${esc(st.groupStack.gname)}</span>` +
                actions + `</div>`;
        }
        galleryEl.innerHTML = head + st.chars.map(cardHTML).join("");
        updateBatchUI();
    }

    /** 故事分组堆叠视图·一级页：按故事分组渲染堆叠封面卡片 */
    function renderGroupStack() {
        hideGroupPop();
        if (!st.chars.length && !hasFilters()) { renderEmpty(); return; }   // 档案库空 → 复用引导空态
        galleryEl.className = "mode-storygroups";
        // 以当前筛选后的角色列表按 c.groups 归集；groups 为空者归入虚拟组
        const groupMap = new Map();      // gid -> chars[]
        const groupInfo = new Map();     // gid -> st.groups 条目
        st.groups.forEach(g => { groupMap.set(g.id, []); groupInfo.set(g.id, g); });
        const virtual = [];
        st.chars.forEach(c => {
            const gs = c.groups || [];
            if (!gs.length) { virtual.push(c); return; }
            gs.forEach(g => { if (groupMap.has(g.id)) groupMap.get(g.id).push(c); });
        });
        // 组装卡片：真实分组仅显示存在匹配成员者；虚拟组收纳未分配角色
        const cards = [];
        groupMap.forEach((chars, gid) => {
            if (!chars.length) return;
            const info = groupInfo.get(gid);
            const max = chars.reduce((a, b) => (a.id > b.id ? a : b), chars[0]);
            // 封面优先级：自定义封面 > 最新加入角色立绘 > 组内最大 id 成员立绘 > 默认占位图
            let cover = info && (info.custom_cover || info.latest_cover);
            const hasLatest = info && info.latest_char_id && chars.some(c => c.id === info.latest_char_id);
            if (!cover || (info && !info.custom_cover && info.latest_char_id && !hasLatest)) {
                cover = max && (max.cover_eff || max.cover);
                // 最大 id 成员无立绘时回退到任意有有效封面（含图集首图）的成员，避免整组退化为占位图
                if (!cover) {
                    const m = chars.find(ch => ch.cover_eff || ch.cover);
                    cover = m && (m.cover_eff || m.cover);
                }
            }
            cards.push({ gid, gname: info ? info.name : "分组", cnt: chars.length, cover });
        });
        if (virtual.length) {
            const max = virtual.reduce((a, b) => (a.id > b.id ? a : b), virtual[0]);
            const m = virtual.find(ch => ch.cover_eff || ch.cover) || {};
            cards.push({ gid: -1, gname: "未分配故事分组", cnt: virtual.length,
                         cover: (max && (max.cover_eff || max.cover)) || m.cover_eff || m.cover, virtual: true });
        }
        if (!cards.length) {
            galleryEl.innerHTML =
                '<div class="empty-tip"><div class="empty-icon">🗂</div>' +
                '<div class="empty-main">没有匹配的故事分组</div>' +
                '<div class="empty-sub">当前筛选条件下没有符合的角色分组，试试调整搜索或筛选条件</div>' +
                '<button class="btn btn-outline btn-sm" id="gstack-clear-btn">清空筛选</button></div>';
            const cb = $("#gstack-clear-btn");
            if (cb) cb.onclick = clearFilters;
            return;
        }
        const gDragOK = window.EDIT_MODE && !st.batch && dragBlockReason() === null;
        galleryEl.innerHTML = cards.map(c => {
            const cover = c.cover || "";
            const coverBtn = window.EDIT_MODE && !c.virtual
                ? `<button class="gstack-cover-btn" data-coverbtn="${c.gid}" title="设置分组封面">🖼 封面</button>` : "";
            return `<div class="gstack-card${c.virtual ? " gstack-virtual" : ""}" data-gid="${c.gid}" data-virtual="${c.virtual ? "1" : "0"}"${gDragOK && !c.virtual ? ' draggable="true"' : ""} title="查看分组「${esc(c.gname)}」的 ${c.cnt} 名角色">
                <div class="gstack-cover"><img src="${imgUrl(cover)}" alt="${esc(c.gname)}" loading="lazy" draggable="false" onerror="imgErr(this)"></div>
                ${coverBtn}
                <div class="gstack-mask"><div class="gstack-name">${esc(c.gname)}</div><div class="gstack-cnt">${c.cnt} 名角色</div></div>
            </div>`;
        }).join("");
    }

    /** 进入故事分组堆叠视图二级页（复用现有 groups 筛选 + 画廊渲染，全部操作能力天然一致） */
    function enterGroupStack(gid, gname, virtual) {
        const saved = localStorage.getItem(KEY_groupSubview);
        st.groupStack = {
            active: true, gid, gname, virtual: !!virtual,
            subView: (saved === "grid" || saved === "list" || saved === "waterfall") ? saved : "grid",
        };
        if (virtual) st.filters.groups.clear();
        else st.filters.groups = new Set([gid]);
        renderFilterPanel(); updateFilterUI();
        loadCharacters();
    }

    /** 返回故事分组总览（保留搜索 / 标签 / 状态筛选） */
    function exitGroupStack() {
        st.filters.groups.clear();
        st.groupStack.active = false;
        renderFilterPanel(); updateFilterUI();
        loadCharacters();
    }

    /** 请求角色列表（含筛选），失败给出提示并渲染错误占位 */
    async function loadCharacters() {
        renderSkeleton();
        try {
            // 并行拉取角色总量（/api/characters/count 不受筛选影响，供提示条展示）
            const [chars, cnt] = await Promise.all([
                api(buildQuery()),
                api("/api/characters/count").catch(() => null),
            ]);
            st.chars = chars;
            if (cnt && typeof cnt.total === "number") st.total = cnt.total;
            else if (!hasFilters()) st.total = chars.length;   // 接口异常时无筛选场景兜底
            // 状态分布汇总（全量拉取结果口径，不受下方客户端筛选影响；每次拉取重建）
            st.stateAgg = buildStateAgg(chars);
            // 客户端补充筛选（与其他条件叠加，AND）：多角色状态（≥2 套）/ 具名状态
            if (st.filters.multistate || st.filters.stateName) {
                st.chars = st.chars.filter(c => clientStateFilter(c));
            }
            // 故事分组堆叠视图：虚拟组「未分配故事分组」不写 groups 参数，fetch 后客户端过滤
            if (st.view === "storygroups" && st.groupStack.active && st.groupStack.virtual) {
                st.chars = st.chars.filter(c => !(c.groups || []).length);
            }
            // 数据到位后回填筛选面板：状态分布汇总依赖本次拉取结果，
            // 面板可能早于数据渲染（首次打开/切换筛选），此处统一刷新避免停留在空态。
            // 聚合结果未变化时跳过（搜索打字等高频拉取场景不重绘面板，防滚动位置跳动）
            const aggKey = JSON.stringify(st.stateAgg);
            if (aggKey !== loadCharacters._lastAggKey) {
                loadCharacters._lastAggKey = aggKey;
                renderFilterPanel();
            }
        } catch (e) {
            toast(e.message, "error");
            galleryEl.className = "";
            galleryEl.innerHTML =
                '<div class="empty-tip"><div class="empty-icon">⚠</div>' +
                '<div class="empty-main">档案加载失败</div>' +
                '<div class="empty-sub">' + esc(e.message) + '</div>' +
                '<button class="btn btn-outline btn-sm" id="retry-btn">重新加载</button></div>';
            $("#retry-btn").onclick = loadData;
            return;
        }
        render();
        updateBatchUI();
    }

    /** 加载标签 / 分组 / 世界观 / 合集（供筛选面板与编辑弹窗使用） */
    async function loadMeta(forceTags, forceGroups) {
        try {
            const [tags, groups, worlds, cols] = await Promise.all([
                api("/api/tags"), api("/api/groups"),
                api("/api/world").catch(() => []), api("/api/collections").catch(() => []),
            ]);
            st.tags = tags; st.groups = groups; st.worlds = worlds; st.collections = cols;
            // 清理已失效的筛选记忆（被删除的标签/分组/合集/世界观不再作为条件）
            st.filters.tags = new Set([...st.filters.tags].filter(id => st.tags.some(t => t.id === id)));
            st.filters.groups = new Set([...st.filters.groups].filter(id => st.groups.some(g => g.id === id)));
            st.filters.collections = new Set([...st.filters.collections].filter(id => st.collections.some(c => c.id === id)));
            st.filters.worlds = new Set([...st.filters.worlds].filter(id => st.worlds.some(w => w.id === id)));
            renderFilterPanel();
            updateFilterUI();
            // 竞态兜底：若角色列表先于分组加载完成导致分组一级页用空分组渲染，此处补一次重绘
            if (st.view === "storygroups" && !st.groupStack.active && !st.batch) render();
        } catch (e) { toast(e.message, "error"); }
    }

    async function loadData() {
        await Promise.all([loadCharacters(), loadMeta()]);
        /* 角色资料可能已变化（保存 / 删除 / 批量 / 导入等），同步刷新首页完成度速览卡 */
        window.HomeTools.refreshCompletenessWidget();
    }

    /* ================= 四、视图切换 / 横廊 / 搜索 ================= */

    function syncViewButtons() {
        const cur = st.groupStack.active ? st.groupStack.subView : st.view;
        $$("[data-view]").forEach(b => b.classList.toggle("on", b.dataset.view === cur && !st.hscroll));
        $("#hscroll-btn").classList.toggle("on", st.hscroll);
    }

    /** 分组二级页内的子视图切换（只记忆在 localStorage，不写 view_mode，不影响首页默认视图） */
    function setGroupSubView(v) {
        st.groupStack.subView = v;
        localStorage.setItem(KEY_groupSubview, v);
        render();
        syncViewButtons();
    }

    /** 分组二级页「＋ 添加角色」：新建角色档案（名称/头像/简介）并直接加入当前分组。
        单次请求完成建档与入组（POST /api/characters 携带 groups），成功后成员列表实时刷新 */
    function openGroupAddChar(gid, gname) {
        let avatarPath = null;
        const mask = openModal({
            title: "添加角色到分组 · " + gname,
            html:
                '<label class="lbl">角色名称（必填）</label>' +
                '<input id="gac-name" class="inp mt-1" maxlength="100" placeholder="输入角色名称">' +
                '<label class="lbl mt-3">头像（可选，保存于 uploads/characters/）</label>' +
                '<div class="flex items-center gap-3 mt-1">' +
                '<img id="gac-avatar-prev" src="' + DEFAULT_IMG + '" alt="" style="width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid var(--line)">' +
                '<input type="file" id="gac-file" accept="image/*">' +
                '</div>' +
                '<label class="lbl mt-3">简介（可选，卡片与分享图展示）</label>' +
                '<textarea id="gac-intro" class="inp mt-1" rows="3" maxlength="500" placeholder="一句话简介…"></textarea>' +
                '<div class="text-xs text-muted mt-2">保存后该角色将立即加入分组「' + esc(gname) + '」（默认状态关联），并出现在下方成员列表中；后续可在角色编辑中完善其余档案内容。</div>',
            onMount(panel) {
                const nameInp = $("#gac-name", panel);
                setTimeout(() => nameInp.focus(), 80);
                $("#gac-file", panel).onchange = async (ev) => {
                    const f = ev.target.files && ev.target.files[0];
                    if (!f) return;
                    try {
                        const up = await uploadFile(f, { sub: "characters" });
                        avatarPath = up.path;
                        $("#gac-avatar-prev", panel).src = imgUrl(avatarPath);
                        toast("头像已上传", "ok");
                    } catch (err) { toast(err.message, "error"); }
                };
                const foot = $(".modal-foot", panel);
                foot.innerHTML = '<button class="btn btn-gold btn-sm" id="gac-save">💾 创建并加入分组</button>';
                $("#gac-save", panel).onclick = async () => {
                    const name = nameInp.value.trim();
                    if (!name) { toast("角色名称为必填项", "warn"); nameInp.focus(); return; }
                    const btn = $("#gac-save", panel);
                    btn.disabled = true;
                    try {
                        await api(API_CHARS, {
                            method: "POST",
                            body: { name, intro: $("#gac-intro", panel).value.trim(), cover: avatarPath, groups: [gid] },
                        }, "gac-save");
                        closeModal(mask);
                        toast("角色「" + name + "」已创建并加入分组「" + gname + "」", "ok");
                        await loadMeta();
                        await loadCharacters();   // 分组二级页成员列表实时刷新
                        render();
                    } catch (e) {
                        toast(e.message, "error");
                        btn.disabled = false;
                    }
                };
                nameInp.addEventListener("keydown", e => { if (e.key === "Enter") $("#gac-save", panel).click(); });
            },
        });
    }

    /** 打开分组封面设置弹窗：组内立绘选择 / 上传图片 / 恢复自动（写 story_groups.custom_cover） */
    function openGroupCoverModal(gid) {
        const grp = st.groups.find(g => g.id === gid);
        if (!grp) { toast("分组不存在", "error"); return; }
        let members = [];
        const mask = openModal({
            title: "设置分组封面 · " + grp.name, wide: true,
            html:
                '<div class="gcc-tabs">' +
                '<button class="btn btn-sm gcc-tab on" data-gtab="pick">🖼 选择组内图片</button>' +
                '<button class="btn btn-sm gcc-tab" data-gtab="upload">⬆ 上传图片</button>' +
                '<button class="btn btn-sm btn-outline gcc-tab" data-gtab="auto">♻ 恢复自动</button>' +
                '</div>' +
                '<div class="gcc-pane" data-gpane="pick"><div class="gcc-grid gcc-loading">加载角色中…</div></div>' +
                '<div class="gcc-pane" data-gpane="upload" hidden>' +
                '<div class="gcc-upload"><input type="file" accept="image/*" id="gcc-file"></div>' +
                '<p class="gcc-tip">支持 jpg / png / webp / gif 等图片，上传后作为该分组独立封面（保存于 uploads/groups/）</p>' +
                '</div>' +
                '<div class="gcc-pane" data-gpane="auto" hidden>' +
                '<p class="gcc-tip">恢复自动封面：取「最新加入该分组的角色立绘」作为封面。</p>' +
                '<button class="btn btn-outline" id="gcc-restore">恢复自动封面</button>' +
                '</div>',
            onMount: (panel) => {
                // 页签切换
                $$(".gcc-tab", panel).forEach(b => b.onclick = () => {
                    $$(".gcc-tab", panel).forEach(x => x.classList.toggle("on", x === b));
                    $$("[data-gpane]", panel).forEach(p => p.hidden = p.dataset.gpane !== b.dataset.gtab);
                });
                // ① 加载封面候选池：组内全部角色 × 全部状态 ×（状态封面 + 图集图片）
                api("/api/groups/" + gid + "/images").then(list => {
                    members = list || [];
                    const grid = $(".gcc-grid", panel);
                    grid.classList.remove("gcc-loading");
                    grid.innerHTML = members.length
                        ? members.map(m => `<div class="gcc-item" data-p="${esc(m.path)}" title="设为封面：${esc(m.name)} · ${esc(m.state)}">
                            <img src="${imgUrl(m.path)}" alt="${esc(m.name)}" loading="lazy" onerror="imgErr(this)">
                            <div class="gcc-name">${esc(m.name)} · ${esc(m.state)}</div></div>`).join("")
                        : '<div class="gcc-empty">该分组暂无角色图片，可直接切换到「上传图片」</div>';
                    $$(".gcc-item", panel).forEach(el => el.onclick = () => {
                        const path = el.dataset.p;
                        if (!path) { toast("图片无效", "warn"); return; }
                        saveGroupCover(gid, path).then(() => closeModal(mask));
                    });
                }).catch(e => {
                    const grid = $(".gcc-grid", panel);
                    if (grid) { grid.classList.remove("gcc-loading"); grid.innerHTML = '<div class="gcc-empty">' + esc(e.message) + '</div>'; }
                });
                // ② 上传图片
                $("#gcc-file", panel).onchange = async (ev) => {
                    const f = ev.target.files && ev.target.files[0];
                    if (!f) return;
                    try {
                        const up = await uploadFile(f, { sub: "groups" });
                        await saveGroupCover(gid, up.path);
                        closeModal(mask);
                    } catch (err) { toast(err.message, "error"); }
                };
                // ③ 恢复自动
                $("#gcc-restore", panel).onclick = () => {
                    saveGroupCover(gid, "").then(() => closeModal(mask));
                };
            },
        });
    }

    /** 保存分组封面并刷新（path 为空串 = 恢复自动封面） */
    async function saveGroupCover(gid, path) {
        try {
            await api("/api/groups/" + gid, { method: "PUT", body: { custom_cover: path } });
            toast(path ? "分组封面已更新" : "已恢复自动封面", "ok");
            loadMeta(); render();
        } catch (err) { toast(err.message, "error"); }
    }

    /** 切换视图并保存到后端（刷新页面后记住） */
    function setView(v) {
        st.view = v;
        if (v !== "storygroups") st.groupStack.active = false;   // 切出分组堆叠视图时清二级态
        if (st.hscroll) { st.hscroll = false; localStorage.setItem(KEY_hscroll, "0"); }
        render();
        syncViewButtons();
        api("/api/settings", { method: "POST", body: { key: "view_mode", value: v } })
            .catch(e => toast(e.message, "error"));
    }

    /** 横向长画廊开关 */
    function toggleHscroll() {
        if (st.view === "storygroups") { toast("分组堆叠视图不支持横廊模式", "warn"); return; }   // 一级堆叠与横廊互斥
        st.hscroll = !st.hscroll;
        localStorage.setItem(KEY_hscroll, st.hscroll ? "1" : "0");
        render();
        syncViewButtons();
    }

    /* 搜索防抖 300ms */
    let searchTimer = null;
    searchInp.addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => { st.filters.q = searchInp.value.trim(); loadCharacters(); }, 300);
    });

    /* ================= 五、筛选浮层（世界观 / 合集 / 标签 / 分组 / 状态 叠加） ================= */

    /* ---- 筛选面板 chips 折叠/展开 ----
       · 触发条件：标签 > 40 个、故事分组 > 20 个（低于阈值保持全量展示，无折叠按钮）
       · 默认：超过阈值时收起（面板为导航区域，默认精简；收起时限高约 3 行 + 底部渐隐）
       · 收起提示：折叠按钮实时显示「展开全部（共 M 个，已选 K 个）」，已勾选数量一目了然
       · 展开后：完整流式布局；超过 120 个时限高 320px 内部滚动，避免面板被无限拉长
       · 优先级：用户手动展开/收起记入 localStorage，优先于阈值默认；未手动操作时按阈值自动收起 */
    const FILTER_FOLD_THRESHOLD = { tags: 40, groups: 20 };
    const foldPrefs = {};   // 手动操作记忆缓存（localStorage 持久化）
    const foldIsOpen = (key) => {
        if (!(key in foldPrefs)) {
            try { foldPrefs[key] = localStorage.getItem("fp_" + key) === "1"; }
            catch (_) { foldPrefs[key] = false; }
        }
        return foldPrefs[key];
    };
    const setFoldPref = (key, v) => {
        foldPrefs[key] = v;
        try { localStorage.setItem("fp_" + key, v ? "1" : "0"); } catch (_) { /* 隐私模式忽略 */ }
    };
    /** 计算折叠容器的「精确行边界」高度：恰好完整显示 rows 行（第 rows+1 行顶部为裁切线）。
        修复：原先固定 max-height（104px）会把下一行拦腰截断，再叠加 32px 渐隐遮罩，
        导致最下方一行内容被遮挡不可读。仅统计可见 chips（display:none 的不占行）。
        返回 0 表示可见行数不足 rows，无需折叠。 */
    function chipsFoldHeight(box, rows) {
        const chips = $$(".chip", box).filter(c => c.style.display !== "none");
        if (!chips.length) return 0;
        const base = box.getBoundingClientRect().top;
        const tops = [...new Set(chips.map(c => Math.round(c.getBoundingClientRect().top - base)))]
            .sort((a, b) => a - b);
        if (tops.length <= rows) return 0;
        const h = tops[rows] - tops[0];
        return h > 0 ? h + "px" : 0;   // 必须带单位：CSSOM 会静默拒绝无单位长度（如 "90"）
    }
    function applyChipFold(key, box) {
        const threshold = FILTER_FOLD_THRESHOLD[key];
        const chips = $$(".chip", box);
        const n = chips.length;
        // 移除旧的折叠按钮与状态（每次重渲染后重新评估）
        box.classList.remove("chips-folded", "chips-scroll");
        const prev = box.nextElementSibling;
        if (prev && prev.classList && prev.classList.contains("chips-fold-btn")) prev.remove();
        if (n <= threshold) return;   // 未达阈值：保持全量展示
        const open = foldIsOpen(key);
        const sel = chips.filter(c => c.classList.contains("on")).length;
        box.classList.toggle("chips-folded", !open);
        box.classList.toggle("chips-scroll", open && n > 120);
        // 折叠高度按行边界精确裁切（异常时回退 CSS 默认 104px）
        box.style.maxHeight = open ? "" : (chipsFoldHeight(box, 3) || "");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "chips-fold-btn";
        btn.textContent = open ? "▲ 收起" : "▼ 展开全部（共 " + n + " 个" + (sel ? "，已选 " + sel + " 个" : "") + "）";
        btn.onclick = () => { setFoldPref(key, !open); renderFilterPanel(); };
        box.insertAdjacentElement("afterend", btn);
    }

    function renderFilterPanel() {
        const tagChips = st.tags.map(t =>
            `<span class="chip${st.filters.tags.has(t.id) ? " on" : ""}" data-tid="${t.id}">${esc(t.name)}</span>`).join("") ||
            '<span class="text-xs text-muted">暂无标签，编辑模式下可在筛选面板或角色编辑器中新建</span>';
        const groupChips = st.groups.map(g =>
            `<span class="chip${st.filters.groups.has(g.id) ? " on" : ""}" data-gid="${g.id}">${esc(g.name)}</span>`).join("") ||
            '<span class="text-xs text-muted">暂无分组，编辑模式下可新建故事分组</span>';
        const stList = [["alive", "存活"], ["dead", "死亡"], ["missing", "失踪"], ["unknown", "未知"]];
        const statusChips = stList.map(([k, v]) =>
            `<span class="chip${st.filters.status === k ? " on" : ""}" data-st="${k}">${v}</span>`).join("");
        // 🎭 状态分布汇总 chips：按状态名聚合（数量降序、同名次按名称排序），点击筛选拥有该状态的角色
        const agg = st.stateAgg || { byName: [], multi: 0, total: 0 };
        const stateAggChips = agg.byName.map(([n, cnt]) =>
            `<span class="chip${st.filters.stateName === n ? " on" : ""}" data-sname="${esc(n)}" title="筛选拥有「${esc(n)}」状态的角色（共 ${cnt} 名）">${esc(n)} ×${cnt}</span>`).join("") ||
            '<span class="text-xs text-muted">暂无角色状态数据</span>';
        // 世界观 / 故事合集：下拉单选（"全部" 为不筛选）
        const worldOpts = st.worlds.map(w =>
            `<option value="${w.id}">${esc(w.title)}</option>`).join("");
        const colOpts = st.collections.map(c =>
            `<option value="${c.id}">${esc(c.name)}</option>`).join("");
        const curWorld = st.filters.worlds.size ? [...st.filters.worlds][0] : "";
        const curCol = st.filters.collections.size ? [...st.filters.collections][0] : "";
        filterPanel.innerHTML =
            '<div class="filter-sec"><div class="f-title">🌐 世界观（单选）</div>' +
            `<select class="inp inp-sm" id="flt-world" style="width:100%">` +
            '<option value="">全部世界观</option>' + (worldOpts || '<option value="" disabled>暂无世界观</option>') +
            '</select></div>' +
            '<div class="filter-sec"><div class="f-title">📚 故事合集（单选）</div>' +
            `<select class="inp inp-sm" id="flt-col" style="width:100%">` +
            '<option value="">全部合集</option>' + (colOpts || '<option value="" disabled>暂无合集</option>') +
            '</select></div>' +
            '<div class="filter-sec"><div class="f-title">🏷 标签筛选（可多选） ' +
            '<button class="btn btn-xs btn-outline" id="manage-tags-btn" data-edit-only style="float:right">管理</button></div>' +
            (st.tags.length ? '<input id="flt-tag-search" class="inp inp-sm" style="width:100%;margin-bottom:6px" placeholder="搜索标签名称…" title="输入关键词实时筛选下方标签，支持多个关键词（空格分隔）">' : '') +
            `<div class="chips-row" id="f-tags-row">${tagChips}<span class="text-xs text-muted" id="flt-tag-empty" style="display:none;padding:4px 2px;">无匹配的标签，可调整关键词</span></div></div>` +
            '<div class="filter-sec"><div class="f-title">📚 故事分组（可多选） ' +
            '<button class="btn btn-xs btn-outline" id="manage-groups-btn" data-edit-only style="float:right">管理</button></div>' +
            (st.groups.length ? '<input id="flt-grp-search" class="inp inp-sm" style="width:100%;margin-bottom:6px" placeholder="搜索分组名称…" title="输入关键词实时筛选下方分组，支持多个关键词（空格分隔）">' : '') +
            `<div class="chips-row" id="f-groups-row">${groupChips}<span class="text-xs text-muted" id="flt-grp-empty" style="display:none;padding:4px 2px;">无匹配的故事分组，可调整关键词</span></div></div>` +
            '<div class="filter-sec"><div class="f-title">🟢 角色状态（单选，再次点击取消）</div>' +
            `<div class="chips-row">${statusChips}</div></div>` +
            '<div class="filter-sec"><div class="f-title">🎭 状态分布汇总<span class="text-xs text-muted">（全档案口径 · 点击状态名筛选）</span></div>' +
            `<div class="chips-row">${stateAggChips}</div>` +
            '<div class="chips-row" style="margin-top:6px">' +
            `<span class="chip${st.filters.multistate ? " on" : ""}" data-ms="1" title="筛选拥有多套状态（≥2 套）的角色">🎭 多角色状态（≥2 套）· ${agg.multi} 名</span></div></div>` +
            '<div class="filter-sec"><div class="f-title">⭐ 星标角色</div>' +
            '<div class="chips-row"><span class="chip' + (st.filters.starred ? " on" : "") +
            '" data-star="1" title="只看标记为星标的角色">⭐ 仅看星标（点击切换）</span></div></div>' +
            '<div class="flex justify-between items-center"><span class="text-xs text-muted">筛选条件可互相叠加</span>' +
            '<button class="btn btn-outline btn-xs" id="filter-reset">清空筛选</button></div>';
        $("#manage-tags-btn", filterPanel).onclick = () => openTagManager();
        $("#manage-groups-btn", filterPanel).onclick = () => openGroupManager();
        // 标签 / 故事分组 chips 折叠控制（超阈值时收起，手动展开状态记忆）
        applyChipFold("tags", $("#f-tags-row", filterPanel));
        applyChipFold("groups", $("#f-groups-row", filterPanel));
        // 标签 / 故事分组关键词搜索：与编辑弹窗 chips 搜索（bindChipSearch）完全同口径——
        // 不区分大小写子串包含、空格分隔多关键词 AND、仅 display 隐藏不改勾选状态（勾选态
        // 读 .on 类不受影响）、空态提示；词非空时临时展开折叠避免匹配项被收起态藏住，清空后
        // 按折叠记忆恢复。搜索词存于 st.fSearch：chip 点击触发 renderFilterPanel 全量重建时
        // 回填输入值并重过滤，避免丢词；输入本身不触发重渲染，保持焦点与光标。
        const bindPanelChipSearch = (inpId, boxId, tipId, foldKey) => {
            const inp = $("#" + inpId, filterPanel);
            const box = $("#" + boxId, filterPanel);
            const tip = $("#" + tipId, filterPanel);
            if (!inp || !box || !tip) return;
            inp.value = st.fSearch[foldKey];
            const apply = () => {
                st.fSearch[foldKey] = inp.value;
                const words = inp.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
                let shown = 0;
                $$(".chip", box).forEach(c => {
                    const name = (c.textContent || "").toLowerCase();
                    const hit = !words.length || words.every(w => name.includes(w));
                    c.style.display = hit ? "" : "none";
                    if (hit) shown++;
                });
                tip.style.display = shown ? "none" : "";
                if (words.length) {   // 搜索态：临时展开折叠（按钮隐藏），超长走内部滚动
                    box.classList.remove("chips-folded");
                    box.classList.toggle("chips-scroll", $$(".chip", box).length > 120);
                    const fb = box.nextElementSibling;
                    if (fb && fb.classList && fb.classList.contains("chips-fold-btn")) fb.style.display = "none";
                } else {
                    applyChipFold(foldKey, box);   // 清空：完整恢复折叠态与按钮
                }
            };
            inp.addEventListener("input", apply);
            if (inp.value) apply();   // 重渲染回填词非空：立即恢复过滤态
        };
        bindPanelChipSearch("flt-tag-search", "f-tags-row", "flt-tag-empty", "tags");
        bindPanelChipSearch("flt-grp-search", "f-groups-row", "flt-grp-empty", "groups");
        $("#filter-reset", filterPanel).onclick = clearFilters;
        // 世界观下拉（单选）
        const fltWorld = $("#flt-world", filterPanel);
        fltWorld.value = curWorld;
        fltWorld.onchange = (e) => {
            st.filters.worlds = new Set(e.target.value ? [+e.target.value] : []);
            renderFilterPanel(); loadCharacters();
        };
        // 故事合集下拉（单选）
        const fltCol = $("#flt-col", filterPanel);
        fltCol.value = curCol;
        fltCol.onchange = (e) => {
            st.filters.collections = new Set(e.target.value ? [+e.target.value] : []);
            renderFilterPanel(); loadCharacters();
        };
        // 标签 chips 点击切换
        $$(".chip[data-tid]", filterPanel).forEach(c => c.onclick = () => {
            const id = +c.dataset.tid;
            st.filters.tags.has(id) ? st.filters.tags.delete(id) : st.filters.tags.add(id);
            renderFilterPanel(); loadCharacters();
        });
        // 分组 chips 点击切换
        $$(".chip[data-gid]", filterPanel).forEach(c => c.onclick = () => {
            const id = +c.dataset.gid;
            if (st.view === "storygroups" && st.groupStack.active) {
                // 分组堆叠视图二级：点其他组 → 替换进入；点当前组 → 退出回一级
                if (st.groupStack.gid === id) exitGroupStack();
                else enterGroupStack(id, (c.textContent || "").trim(), false);
                return;
            }
            st.filters.groups.has(id) ? st.filters.groups.delete(id) : st.filters.groups.add(id);
            renderFilterPanel(); loadCharacters();
        });
        // 状态单选
        $$(".chip[data-st]", filterPanel).forEach(c => c.onclick = () => {
            st.filters.status = st.filters.status === c.dataset.st ? "" : c.dataset.st;
            saveFilters(); renderFilterPanel(); loadCharacters();
        });
        // 🎭 状态分布：点击状态名 → 筛选拥有该名称状态的角色（再点取消）
        $$(".chip[data-sname]", filterPanel).forEach(c => c.onclick = () => {
            st.filters.stateName = st.filters.stateName === c.dataset.sname ? "" : c.dataset.sname;
            saveFilters(); renderFilterPanel(); loadCharacters();
        });
        // 🎭 多角色状态筛选（状态数 > 2）
        const msChip = $(".chip[data-ms]", filterPanel);
        if (msChip) msChip.onclick = () => {
            st.filters.multistate = !st.filters.multistate;
            saveFilters(); renderFilterPanel(); loadCharacters();
        };
        // 星标筛选切换（与其他条件叠加）
        const starChip = $(".chip[data-star]", filterPanel);
        if (starChip) starChip.onclick = () => {
            st.filters.starred = !st.filters.starred;
            renderFilterPanel(); loadCharacters();
        };
        saveFilters();          // 筛选条件统一持久化（刷新后保留）
        updateFilterUI();
    }

    /** 顶部工具栏下展示当前生效筛选（可单个移除） */
    function updateFilterUI() {
        filterCount.textContent = filterActiveCount() ? "（" + filterActiveCount() + "）" : "";
        let chips = "";
        st.filters.tags.forEach(id => {
            const t = st.tags.find(x => x.id === id);
            if (t) chips += `<span class="chip" data-rmtag="${id}">🏷 ${esc(t.name)} ✕</span>`;
        });
        st.filters.groups.forEach(id => {
            const g = st.groups.find(x => x.id === id);
            if (g) chips += `<span class="chip" data-rmgroup="${id}">📚 ${esc(g.name)} ✕</span>`;
        });
        st.filters.collections.forEach(id => {
            const c = st.collections.find(x => x.id === id);
            if (c) chips += `<span class="chip" data-rmcol="${id}">📚 ${esc(c.name)} ✕</span>`;
        });
        st.filters.worlds.forEach(id => {
            const w = st.worlds.find(x => x.id === id);
            if (w) chips += `<span class="chip" data-rmworld="${id}">🌐 ${esc(w.title)} ✕</span>`;
        });
        if (st.filters.status) {
            chips += `<span class="chip" data-rmstatus>🟢 ${STATUS_MAP[st.filters.status]} ✕</span>`;
        }
        if (st.filters.q) chips += `<span class="chip" data-rmq>🔍 “${esc(st.filters.q)}” ✕</span>`;
        if (st.filters.starred) chips += '<span class="chip" data-rmstar>⭐ 星标 ✕</span>';
        activeFiltersBox.innerHTML = chips;
        $$("[data-rmtag]", activeFiltersBox).forEach(c => c.onclick = () => {
            st.filters.tags.delete(+c.dataset.rmtag); renderFilterPanel(); loadCharacters();
        });
        $$("[data-rmgroup]", activeFiltersBox).forEach(c => c.onclick = () => {
            st.filters.groups.delete(+c.dataset.rmgroup);
            if (st.view === "storygroups" && st.groupStack.active) st.groupStack.active = false;   // 移除分组筛选 → 退出二级回总览
            renderFilterPanel(); loadCharacters();
        });
        $$("[data-rmcol]", activeFiltersBox).forEach(c => c.onclick = () => {
            st.filters.collections.delete(+c.dataset.rmcol); renderFilterPanel(); loadCharacters();
        });
        $$("[data-rmworld]", activeFiltersBox).forEach(c => c.onclick = () => {
            st.filters.worlds.delete(+c.dataset.rmworld); renderFilterPanel(); loadCharacters();
        });
        const rs = $("[data-rmstatus]", activeFiltersBox);
        if (rs) rs.onclick = () => { st.filters.status = ""; renderFilterPanel(); loadCharacters(); };
        const rq = $("[data-rmq]", activeFiltersBox);
        if (rq) rq.onclick = () => { st.filters.q = ""; searchInp.value = ""; loadCharacters(); };
        const rstar = $("[data-rmstar]", activeFiltersBox);
        if (rstar) rstar.onclick = () => { st.filters.starred = false; renderFilterPanel(); loadCharacters(); };
    }

    function clearFilters() {
        st.filters.q = ""; searchInp.value = "";
        st.filters.tags.clear(); st.filters.groups.clear(); st.filters.status = "";
        st.filters.collections.clear(); st.filters.worlds.clear();
        st.filters.starred = false;
        st.filters.multistate = false; st.filters.stateName = "";
        st.fSearch.tags = ""; st.fSearch.groups = "";   // 搜索词属显示层过滤，随「清空筛选」一并重置
        st.groupStack.active = false;   // 清空筛选兜底退出分组二级页
        saveFilters(); renderFilterPanel(); loadCharacters();
    }

    /* 筛选浮层开关 + 外点关闭。
       小屏适配：打开时按面板真实视口位置钳制 max-height（CSS 的 100vh-110px 在
       导航换行 / 工具栏折行时失准，底部「角色状态」区会被推出视口外）；
       面板开着时窗口尺寸变化（含旋转屏 / 调试坞收展）实时重算 */
    const clampFilterPanelH = () => {
        if (filterPanel.classList.contains("hidden")) return;
        const top = filterPanel.getBoundingClientRect().top;   // 视口相对坐标（与页面滚动无关）
        // top<0（页面滚动过头）按 0 处理：底边仍贴视口，顶部离屏部分随页面滚动天然可达
        filterPanel.style.maxHeight = Math.max(200, window.innerHeight - Math.max(top, 0) - 10) + "px";
    };
    filterBtn.onclick = (e) => {
        e.stopPropagation();
        filterPanel.classList.toggle("hidden");
        clampFilterPanelH();   // 读 rect 强制同步重排，无需等渲染帧
    };
    window.addEventListener("resize", clampFilterPanelH);
    document.addEventListener("mousedown", (e) => {
        if (!filterPanel.classList.contains("hidden") && !e.target.closest(".pop-rel")) {
            filterPanel.classList.add("hidden");
        }
    });


    /* ================= 六、标签 / 分组维护（编辑模式）→ 已拆分至 app.edit.js ================= */
    /* ================= 八、角色详情抽屉 ================= */

    /* —— 今日角色共享模块（today.js）宿主接入 ——
       · 翻开卡片「查看档案」→ 打开档案抽屉；
       · 「设为今日角色」成功 → 刷新画廊徽标（徽标数据依赖 localStorage oc_today_char 不变） */
    window.__todayOpenChar = (id) => openChar(id);
    document.addEventListener("oc-today-changed", () => render());

    /* —— 角色名跳转（document 级事件委托，全站统一入口） ——
       覆盖：抽屉人际关系区三处（TA 对别人 / 谁对 TA / 双向对比）的 .aff-link，
             以及同分组浮层的 .group-pop-name。
       为什么用委托：此前在 renderAffDetail 内逐元素绑定 onclick，innerHTML 与绑定
       循环之间一旦发生异常或 DOM 被后续重建，处理器会静默丢失——而 .aff-link 的
       cursor:pointer / hover 样式仍在，表现为「名字看得到可点、点了毫无反应」。
       委托绑定挂一次即全站生效，重渲染不再影响。 */
    document.addEventListener("click", (e) => {
        const pop = e.target.closest(".group-pop-name[data-cid]");
        if (pop) {
            e.stopPropagation();
            hideGroupPop();
            // 沉浸阅读态：抽屉会被沉浸层遮挡（全屏 fixed），先退出沉浸再打开档案
            // （与沉浸层 .aff-link 的处理一致，避免「点击后看似无反应」）
            if (immersiveEl) closeImmersive();
            openChar(+pop.dataset.cid);
            return;
        }
        const n = e.target.closest(".aff-link[data-goto]");
        if (!n) return;
        const cid = +n.dataset.goto;
        if (cid) { e.preventDefault(); openChar(cid); }
    });

    /** 抽屉子图集列表：优先 char.albums，旧扁平 images（旧快照/旧备份导入）归入「默认图集」 */
    function buildGalAlbums(char) {
        const src = (char.albums && char.albums.length)
            ? char.albums
            : ((char.images || []).length ? [{ id: null, name: "默认图集", note: "", images: char.images }] : []);
        return src.map(a => ({
            id: a.id || null,
            name: a.name || "图集",
            note: a.note || "",
            images: (a.images || []).filter(i => i.path).map(i => ({ path: i.path, caption: i.caption || "" })),
        }));
    }

    /** 打开角色详情抽屉（右侧滑入）；sid 指定打开的角色状态（缺省默认状态） */
    async function openChar(cid, animate, sid) {
        closeDrawer();
        // 先展示加载骨架
        const mask = document.createElement("div");
        mask.className = "drawer-mask";
        mask.innerHTML = '<div class="drawer"><div class="drawer-body"><div class="loading-tip" style="margin-top:80px">正在调阅档案卷宗…</div></div><div class="drawer-foot"></div></div>';
        document.body.appendChild(mask);
        mask.addEventListener("mousedown", e => { if (e.target === mask) closeDrawer(); });
        drawerMask = mask;
        let char;
        try { char = await api(API_CHARS + "/" + cid + (sid ? "?state=" + sid : "")); }
        catch (e) { toast(e.message, "error"); closeDrawer(); return; }
        if (mask !== drawerMask) return;   // 期间已打开其它档案
        mountCharDrawer(char, mask, animate);
    }

    /** 角色属性表 HTML（详情抽屉 / 沉浸阅读共用）；empty=true 时返回占位提示，否则返回空串 */
    function buildAttrsHtml(char, empty) {
        if (!(char.attrs || []).length) {
            return empty
                ? '<div class="text-sm text-muted">暂无属性，可在编辑中补充年龄、身高、职业等设定</div>'
                : "";
        }
        return '<table class="attr-table"><tbody>' +
            char.attrs.map(a =>
                `<tr><th>${a.attr_key ? esc(a.attr_key) : '<span class="empty-cell">（未命名属性）</span>'}</th>` +
                `<td>${a.attr_value != null && a.attr_value !== "" ? esc(a.attr_value) : '<span class="empty-cell">—</span>'}</td></tr>`).join("") +
            "</tbody></table>";
    }

    /** 标签/分组/世界观 chips HTML（详情抽屉 / 沉浸阅读共用） */
    function buildMetaHtml(char) {
        return (char.groups && char.groups.length
            ? '<div class="meta-row"><span class="meta-label">故事分组</span>' +
              char.groups.map(g => `<span class="grp-chip grp-static" data-gid="${g.id}" title="悬浮查看同分组角色">📁${esc(g.name)}</span>`).join("") + "</div>"
            : "") +
            (char.tags && char.tags.length
                ? '<div class="meta-row"><span class="meta-label">标签</span>' +
                  char.tags.map(t => `<span class="tag-pill tag-static" style="${tagStyle(t.color)}">${esc(t.name)}</span>`).join("") + "</div>"
                : "") +
            (char.worlds && char.worlds.length
                ? '<div class="meta-row"><span class="meta-label">关联世界观</span>' +
                  char.worlds.map(w => `<a class="world-chip" href="/world#w${w.id}" title="跳转世界观资料详情页查看「${esc(w.title)}」">🌐${esc(w.title)}</a>`).join("") + "</div>"
                : "");
    }

    /** 渲染角色详情抽屉内容（状态切换时整体重渲染并淡入过渡） */
    function mountCharDrawer(char, mask, animate) {
        galAlbums = buildGalAlbums(char);
        galAlbumIdx = 0;
        galList = galAlbums.length ? galAlbums[0].images : [];
        galIdx = 0;
        const drawer = $(".drawer", mask);
        drawer.style.animation = animate === false ? "none" : "";
        drawerSwitchBusy = false;
        const drawerBodyEl = $(".drawer-body", drawer);
        // 状态切换重渲染时强制重启淡入动画；必须同时移除 st-leave（淡出残留的 opacity:0，
        // 否则淡入动画播完后透明度跌回 0，表现为「信息闪现后全部消失」）
        drawerBodyEl.classList.remove("st-fadein", "st-leave");
        void drawerBodyEl.offsetWidth;
        drawerBodyEl.classList.add("st-fadein");

        /* -- 属性表 HTML / 标签分组 chips：与沉浸阅读共用（见 buildAttrsHtml / buildMetaHtml） -- */
        const attrsHtml = buildAttrsHtml(char, true);
        const metaHtml = buildMetaHtml(char);
        const coverImg = char.cover || (galAlbums[0] && galAlbums[0].images[0] && galAlbums[0].images[0].path);

        // 多状态切换条：每套角色状态一个 chip，点击整体切换到该状态专属配置（标签/分组/图集/故事/关系/好感/合集归属全量切换）
        const stHtml = (char.states && char.states.length)
            ? '<div class="drawer-st-row">' + char.states.map(s =>
                '<span class="st-chip' + (s.id === char.state_id ? " st-on" : "") + '" data-sid="' + s.id +
                '" title="切换为状态「' + esc(s.name) + '」（本状态全部数据独立，不与其他状态同步）">' +
                esc(s.name) + (s.is_default ? '<i class="st-def">默认</i>' : "") + '</span>').join("") +
              '</div>'
            : "";

        $(".drawer-body", drawer).innerHTML =
            '<button class="modal-close" id="drawer-close" style="position:absolute;top:12px;right:14px;z-index:5" title="关闭">✕</button>' +
            '<div class="flex items-center gap-2" style="flex-wrap:wrap;padding-right:40px">' +
            `<h2 style="font-size:24px;font-weight:800;color:var(--brown-d);letter-spacing:1px">${esc(char.name)}</h2>` +
            `${stBadge(char.status)}${char.pinned ? '<span class="pin-badge">📌 置顶</span>' : ""}` +
            `<button type="button" class="btn btn-outline btn-xs" id="d-radar" title="档案完成度雷达（七维口径）" style="margin-left:6px">📊 完成度</button></div>` +
            stHtml +
            (metaHtml ? `<div class="drawer-meta">${metaHtml}</div>` : "") +
            (coverImg
                ? `<img class="drawer-cover" src="${imgUrl(coverImg)}" alt="封面立绘" onerror="imgErr(this)" style="width:100%;max-height:360px;object-fit:cover;border-radius:10px;border:1px solid var(--line-d);margin-top:14px;cursor:zoom-in" title="点击全屏查看大图">`
                : '<div class="text-center text-muted" style="padding:26px;border:1px dashed var(--line-d);border-radius:10px;margin-top:14px">尚未收录立绘图片</div>') +
            '<div class="sec-title">档案属性</div>' + attrsHtml +
            (char.intro ? '<div class="sec-title">简介</div><div class="rich-text">' + esc(char.intro) + "</div>" : "") +
            (branchList(char).length ? '<div class="sec-title">角色故事</div><div id="story-box" class="drawer-lazy"></div>' : "") +
            '<div class="sec-title">相关故事<span class="help-q" title="展示绑定了该角色的故事合集">?</span></div><div id="col-box"></div>' +
            '<div class="sec-title">📖 登场章节<span class="help-q" title="显式登记优先，回退正文自动提及；点击章节直达阅读">?</span></div><div id="appear-box" class="drawer-lazy"></div>' +
            (((char.affections && char.affections.length) || (char.aff_in && char.aff_in.length))
                ? '<div class="sec-title">人际关系' +
                  ((char.states && char.states.length >= 2)
                      ? '<button type="button" class="btn btn-outline btn-xs" id="d-aff-evolve" style="margin-left:8px" ' +
                        'title="对比该角色在不同状态下人际关系的变化（新增/消失/好感值升降）">⇄ 演变对比</button>' : "") +
                  '</div><div id="aff-view" class="drawer-lazy"></div>' : "") +
            (galAlbums.length
                ? '<div class="sec-title">图集<span class="sec-sub">共 ' + galAlbums.length + ' 个分组</span><span class="help-q" title="点击图片可全屏预览">?</span></div>' +
                  '<div id="gal-wrap" class="drawer-lazy">' +
                  '<div class="drawer-skel"><div class="skel-line" style="width:88%"></div>' +
                  '<div class="skel-line" style="width:72%"></div></div>' +
                  '<div class="album-tabs hidden" id="gal-tabs"></div>' +
                  '<div id="gal-stage"></div>' +
                  '<div id="gal-note" class="album-note"></div></div>'
                : "");

        $("#drawer-close", drawer).onclick = closeDrawer;

        /* 顶部封面立绘：点击全屏查看大图（封面在某个图集内时直接定位到该图集，可 ←/→ 连续浏览） */
        const coverEl = $(".drawer-cover", drawer);
        if (coverEl && coverImg) {
            coverEl.onclick = () => {
                let list = [{ path: coverImg, caption: "封面立绘" }], idx = 0;
                for (const a of galAlbums) {
                    const i = a.images.findIndex(g => g.path === coverImg);
                    if (i >= 0) { list = a.images; idx = i; break; }
                }
                openViewer(idx, list);
            };
        }

        /* 状态切换 chip：淡出 → 拉取目标状态全量数据 → 整体重渲染（淡入） */
        $$(".st-chip", drawer).forEach(chip => {
            chip.addEventListener("click", async (e) => {
                e.stopPropagation();
                const sid = +chip.dataset.sid;
                if (sid === char.state_id || drawerSwitchBusy) return;
                drawerSwitchBusy = true;
                const bodyEl = $(".drawer-body", drawer);
                bodyEl.classList.add("st-leave");     // 淡出
                let nc;
                try { nc = await api(API_CHARS + "/" + char.id + "?state=" + sid); }
                catch (err) { bodyEl.classList.remove("st-leave"); drawerSwitchBusy = false; toast(err.message, "error"); return; }
                if (mask !== drawerMask) return;      // 抽屉已关闭或期间打开了其它档案
                mountCharDrawer(nc, mask, false);     // 重新挂载（含淡入）
            });
        });

        /* 故事分组封条：悬浮显示同组角色姓名（与首页卡片浮层呈现一致）；抽屉滚动时浮层跟随 */
        $$(".drawer-meta .grp-chip", drawer).forEach(chip => {
            const gid = +chip.dataset.gid;
            chip.addEventListener("mouseenter", () => showGroupPopOnHover(chip, gid, char.id));
            chip.addEventListener("mouseleave", () => scheduleHideGroupPop(220));
        });
        drawer.addEventListener("scroll", repositionGroupPop, true);

        /* -- 分区懒加载（C-O1）：重数据分区（故事/人际关系/图集）进入视口再渲染。
              数据已随 char_full 全量到位，此处仅优化渲染时机；
              状态切换时抽屉整体重建，懒加载状态随之自动重置。 -- */
        const lazySecs = [];
        const appearBox = $("#appear-box", drawer);
        if (appearBox) {
            appearBox.innerHTML = '<div class="drawer-skel"><div class="skel-line" style="width:72%"></div></div>';
            lazySecs.push([appearBox, async () => {
                try {
                    const r = await api(API_CHARS + "/" + char.id + "/appearances");
                    if (!r.groups.length) {
                        appearBox.innerHTML = '<div class="text-sm text-muted">尚未在任何合集章节中出场</div>';
                        return;
                    }
                    // 每个合集分组默认整体收起（仅显示标题行：合集名 + 身份 + 章数 + 折叠箭头），
                    // 点击标题展开该合集的全部章节行——用户主动展开即全量显示，无需二级「展开全部」
                    const roleTag = t => ({ main: "主角", support: "配角", cameo: "路过" }[t] || "");
                    appearBox.innerHTML = r.groups.map(g => {
                        const row = en =>
                            '<div class="ap-ch-row" data-cid="' + g.collection_id + '" data-chid="' + en.chapter_id + '" title="点击跳转合集阅读页定位到该章">' +
                            '📄 ' + esc(en.title) +
                            (en.source === "manual"
                                ? '<span class="text-xs text-muted">（' + esc((en.states || []).join("、")) + ' · 登记）</span>'
                                : '<span class="text-xs text-muted">（自动统计）</span>') +
                            '</div>';
                        return '<div class="ap-group">' +
                            '<div class="ap-group-head text-sm folded" style="font-weight:700;" title="点击展开 / 收起该合集章节">📚 ' +
                            esc(g.name) + (g.role_tag ? '<span class="rtag rtag-' + g.role_tag + '" style="margin-left:6px">' +
                            roleTag(g.role_tag) + '</span>' : "") +
                            '<span class="ap-count text-xs text-muted">' + g.entries.length + ' 章</span>' +
                            '<i class="ap-caret" aria-hidden="true">▾</i></div>' +
                            '<div class="ap-group-body hidden">' +
                            g.entries.map(row).join("") +
                            "</div></div>";
                    }).join("");
                    $$(".ap-ch-row", appearBox).forEach(el => {
                        el.onclick = () => {
                            location.href = "/collections/" + el.dataset.cid + "#ch" + el.dataset.chid;
                        };
                    });
                    // 合集标题行：展开 / 收起整组（章节行不触发）
                    $$(".ap-group-head", appearBox).forEach(head => {
                        head.onclick = () => {
                            head.classList.toggle("folded");
                            $(".ap-group-body", head.parentNode).classList.toggle("hidden");
                        };
                    });
                } catch (e) {
                    appearBox.innerHTML = '<div class="text-sm text-muted">加载失败：' + esc(e.message) + '</div>';
                }
            }]);
        }
        const storyBox = $("#story-box", drawer);
        if (storyBox) {
            storyBox.innerHTML = '<div class="drawer-skel"><div class="skel-line" style="width:88%"></div>' +
                '<div class="skel-line" style="width:72%"></div><div class="skel-line" style="width:80%"></div></div>';
            lazySecs.push([storyBox, () => renderStoryBranches(storyBox, char)]);
        }
        const affView = $("#aff-view", drawer);
        if (affView) {
            affView.innerHTML = '<div class="drawer-skel"><div class="skel-line" style="width:88%"></div>' +
                '<div class="skel-line" style="width:72%"></div><div class="skel-line" style="width:80%"></div></div>';
            lazySecs.push([affView, () => renderAffDetail(affView, char)]);
        }
        const galWrap = $("#gal-wrap", drawer);
        if (galWrap) {
            // 骨架作为覆盖子元素（不清空 gal-tabs/gal-stage），渲染时移除骨架再初始化
            lazySecs.push([galWrap, () => {
                const sk = $(".drawer-skel", galWrap);
                if (sk) sk.remove();
                const t = $("#gal-tabs", drawer);
                if (t) t.classList.remove("hidden");
                switchAlbum();
            }]);
        }
        if (lazySecs.length && "IntersectionObserver" in window) {
            const io = new IntersectionObserver((ents) => {
                ents.forEach(en => {
                    if (!en.isIntersecting) return;
                    const hit = lazySecs.find(([el]) => el === en.target);
                    if (!hit || hit[0].__lazyDone) return;
                    hit[0].__lazyDone = true;
                    io.unobserve(hit[0]);
                    try { hit[1](); } catch (e) { console.error("懒加载分区渲染失败", e); }
                });
            }, { root: drawerBodyEl, rootMargin: "160px" });
            lazySecs.forEach(([el]) => io.observe(el));
        } else {
            lazySecs.forEach(([, fn]) => fn());   // 旧浏览器降级：直接渲染
        }

        /* -- 相关故事：绑定该角色的故事合集（懒加载，超 5 条可展开） -- */
        const colBox = $("#col-box", drawer);
        if (colBox) renderColBox(colBox, char);

        /* -- R-O2 状态演变对比入口（多状态角色可见） -- */
        const evBtn = $("#d-aff-evolve", drawer);
        if (evBtn) evBtn.onclick = () => openAffEvolve(char);
        /* -- A-N2 档案完成度雷达 -- */
        const radarBtn = $("#d-radar", drawer);
        if (radarBtn) radarBtn.onclick = () => openCompletenessRadar(char);

        /* -- 底部操作区 -- */
        $(".drawer-foot", drawer).innerHTML =
            '<button class="btn btn-outline btn-sm" id="d-print">🖨 导出 / 打印…</button>' +
            '<button class="btn btn-outline btn-sm" id="d-share">🎴 分享图</button>' +
            '<button class="btn btn-outline btn-sm" id="d-pack" title="导出包含档案、图集、标签、属性、分组与关系的独立角色包，可分享给其他人导入">⬇ 导出角色包</button>' +
            '<button class="btn btn-gold btn-sm" id="d-immersive">📖 沉浸阅读</button>' +
            '<span style="flex:1"></span>' +
            '<button class="btn btn-outline btn-sm" id="d-edit" data-edit-only>✎ 编辑档案</button>' +
            '<button class="btn btn-danger btn-sm" id="d-del" data-edit-only>删除</button>' +
            '<button class="btn btn-sm" id="d-close">关闭</button>';
        $("#d-print", drawer).onclick = () => openExportPanel(char);
        $("#d-share", drawer).onclick = () => buildShareCard(char);
        $("#d-pack", drawer).onclick = () => { window.location.href = API_CHARS + "/" + char.id + "/export"; };
        $("#d-immersive", drawer).onclick = () => openImmersive(char);
        $("#d-edit", drawer).onclick = () => { if (window.EDIT_MODE) openEdit(char); };
        $("#d-del", drawer).onclick = () => confirmDeleteChar(char);
        $("#d-close", drawer).onclick = closeDrawer;
    }

    function closeDrawer() {
        hideGroupPop();   // 关闭抽屉时收起可能悬浮的分组成员浮层
        if (drawerMask) {
            drawerMask.style.pointerEvents = "none";   // 退场动画期间立即释放点击，避免遮挡后续弹窗
            drawerMask.remove(); drawerMask = null;
            if (window.TodayDraw && window.TodayDraw.restore) window.TodayDraw.restore();   // 从抽取弹窗打开的档案抽屉关闭后，恢复抽取弹窗（进度保留）
        }
    }

    /* ================= R-O2 状态演变对比（纯前端 diff，零表变更） ================= */
    async function openAffEvolve(char) {
        const states = char.states || [];
        const defState = states.find(s => s.is_default) || states[0];
        const lastState = states[states.length - 1];
        qmodal({
            title: "⇄ 状态演变对比 · " + (char.name || "未命名角色"),
            wide: true,
            buttons: [],   // 对比由「对比」按钮驱动，无需默认确定按钮
            html:
                '<div class="flex items-center gap-2 mb-3" style="flex-wrap:wrap">' +
                    '<span class="text-sm">状态 A</span>' +
                    '<select id="ev-a" class="inp inp-sm" style="max-width:180px">' +
                        states.map(s => '<option value="' + s.id + '"' + (s.id === defState.id ? " selected" : "") + ">" +
                            esc(s.name) + "</option>").join("") + "</select>" +
                    '<span class="text-muted">vs</span>' +
                    '<span class="text-sm">状态 B</span>' +
                    '<select id="ev-b" class="inp inp-sm" style="max-width:180px">' +
                        states.map(s => '<option value="' + s.id + '"' + (s.id === lastState.id ? " selected" : "") + ">" +
                            esc(s.name) + "</option>").join("") + "</select>" +
                    '<button type="button" class="btn btn-outline btn-sm" id="ev-go">对比</button>' +
                    '<label class="text-xs text-muted" style="margin-left:auto;cursor:pointer">' +
                        '<input type="checkbox" id="ev-common" checked> 仅比对共有关系</label>' +
                '</div>' +
                '<div id="ev-body"><div class="text-sm text-muted">选择两个状态后点击「对比」。</div></div>',
            onMount: (panel) => {
                const body = $("#ev-body", panel);
                const run = async () => {
                    const a = $("#ev-a", panel).value, b = $("#ev-b", panel).value;
                    if (a === b) { body.innerHTML = '<div class="text-sm text-muted">请选择两个不同的状态</div>'; return; }
                    body.innerHTML = '<div class="loading-tip">加载中…</div>';
                    try {
                        const [ra, rb] = await Promise.all([
                            api(API_CHARS + "/" + char.id + "/affections?state=" + a),
                            api(API_CHARS + "/" + char.id + "/affections?state=" + b),
                        ]);
                        const key = (r) => r.to_id + "|" + (r.to_state_id || 0);
                        const mapA = new Map((ra.affections || []).map(r => [key(r), r]));
                        const mapB = new Map((rb.affections || []).map(r => [key(r), r]));
                        const onlyCommon = $("#ev-common", panel).checked;
                        const ids = [...new Set([...mapA.keys(), ...mapB.keys()])];
                        const rows = [];
                        ids.forEach(k => {
                            const A = mapA.get(k), B = mapB.get(k);
                            if (onlyCommon && (!A || !B)) return;
                            rows.push({ A, B });
                        });
                        rows.sort((x, y) => ((x.A || x.B).to_name || "").localeCompare((y.A || y.B).to_name || "", "zh"));
                        if (!rows.length) {
                            body.innerHTML = '<div class="text-sm text-muted">这两个状态下没有可比的关系对象</div>';
                            return;
                        }
                        body.innerHTML =
                            '<table class="attr-table"><thead><tr><th>关系对象</th><th>状态 A</th><th>状态 B</th><th>变化</th></tr></thead><tbody>' +
                            rows.map(({ A, B }) => {
                                const r = A || B;
                                let badge;
                                if (!A) badge = '<span style="color:#3d8b5e;">＋ B 新增</span>';
                                else if (!B) badge = '<span style="color:#a89a86;text-decoration:line-through;">－ A 独有</span>';
                                else if (A.value !== B.value) {
                                    const d = B.value - A.value;   // A → B 的变化量：正=涨（绿），负=跌（红）
                                    badge = d > 0 ? '<span style="color:#3d8b5e;">↑ +' + d + "</span>"
                                        : '<span style="color:#b3563c;">↓ ' + d + "</span>";
                                } else if (A.note !== B.note) badge = '<span class="text-xs text-muted">备注变化（悬浮查看）</span>';
                                else badge = '<span class="text-xs text-muted">—</span>';
                                const cell = (r2) => r2
                                    ? (r2.value + (r2.note ? ' <span class="text-xs text-muted" title="' + esc(r2.note) + '">📝</span>' : ""))
                                    : '<span class="empty-cell">—</span>';
                                const nameCell = !B
                                    ? '<span style="text-decoration:line-through;color:#a89a86;">' + esc(r.to_name || "?") + "</span>"
                                    : esc(r.to_name || "?") +
                                      (r.to_state_name ? '<span class="text-xs text-muted">（' + esc(r.to_state_name) + "）</span>" : "");
                                return "<tr><td>" + nameCell + "</td><td>" + cell(A) + "</td><td>" + cell(B) + "</td><td>" + badge + "</td></tr>";
                            }).join("") + "</tbody></table>";
                    } catch (e) {
                        body.innerHTML = '<div class="text-sm text-muted">加载失败：' + esc(e.message) + "</div>";
                    }
                };
                $("#ev-go", panel).onclick = run;
            },
        });
    }

    /* ================= 故事分支渲染辅助（详情 / 沉浸阅读 / 分享图共用） ================= */

    /** 角色故事分支列表（按保存顺序）；旧角色无分支时回退整段 stories 文本 */
    function branchList(char) {
        if (char && char.story_branches && char.story_branches.length) {
            return char.story_branches.map(b => ({ id: b.id, title: b.title, content: b.content }));
        }
        if (char && char.story) return [{ id: null, title: "", content: char.story }];
        return [];
    }

    /** 详情页/沉浸阅读：按顺序渲染各故事分支（标题+富文本正文，单分支长文可折叠收起） */
    function renderStoryBranches(container, char) {
        const branches = branchList(char);
        if (!branches.length) return;
        let html = "";
        branches.forEach((b, i) => {
            html += '<div class="branch-item" data-branch="' + i + '">' +
                (b.title ? '<div class="branch-title">' + esc(b.title) + "</div>" : "") +
                '<div class="rich-text branch-content" data-branch-content="' + i + '">' +
                renderRich(b.content || "") + "</div></div>";
        });
        container.innerHTML = html;
        $$(".branch-content", container).forEach(el => {
            applySpoilerState(el);
            foldLong(el, 300);
        });
    }

    /** 相关故事栏目：自动检索绑定该角色的故事合集（名称+章节数+出场身份，超 5 条可展开/收起） */
    async function renderColBox(container, char) {
        const ROLE_NAMES = { main: "主角", support: "配角", cameo: "路过" };
        const item = c => {
            const tag = c.role_tag && ROLE_NAMES[c.role_tag]
                ? '<span class="rtag rtag-' + c.role_tag + '">' + ROLE_NAMES[c.role_tag] + "</span>"
                : "";
            return '<div class="col-link-item" data-col="' + c.id + '" title="点击打开该合集">📖 ' +
                esc(c.name || "未命名合集") + tag +
                '<span class="col-link-count">' + (c.chapter_count || 0) + " 章</span></div>";
        };

        container.innerHTML = '<div class="loading-tip">正在检索关联合集…</div>';
        let list = [];
        try {
            // 跨该角色全部状态绑定汇总（后端已按合集去重、优先当前状态的绑定身份）
            list = await api(API_CHARS + "/" + char.id + "/collections?state=" + (char.state_id || ""));
        } catch (e) {
            container.innerHTML = '<div class="text-sm text-muted">关联合集加载失败</div>';
            return;
        }
        if (!list || !list.length) {
            container.innerHTML =
                '<div class="text-sm text-muted" style="padding:6px 0 2px">暂无关联的故事合集</div>';
            return;
        }
        container.innerHTML =
            // 登场合集 chips（复用世界标签样式；点击直达合集阅读页）
            '<div class="col-chips-row">' + list.slice(0, 6).map(c =>
                '<a class="col-world-tag" href="/collections/' + c.id + '" title="打开合集「' +
                esc(c.name || "未命名合集") + '">📖 ' + esc(c.name || "未命名合集") + "</a>").join("") +
            (list.length > 6 ? '<span class="text-xs text-muted">等 ' + list.length + " 个</span>" : "") +
            "</div>" +
            list.slice(0, 5).map(item).join("") +
            (list.length > 5
                ? '<div class="col-link-more hidden">' + list.slice(5).map(item).join("") + "</div>" +
                  '<button type="button" class="btn btn-outline btn-xs col-link-toggle" style="margin-top:8px">展开全部（' +
                  list.length + "）</button>"
                : "");
        $$("[data-col]", container).forEach(el => {
            el.onclick = () => { location.href = "/collections/" + encodeURIComponent(el.dataset.col); };
        });
        const tg = $(".col-link-toggle", container);
        if (tg) tg.onclick = () => {
            const more = $(".col-link-more", container);
            const open = more.classList.toggle("hidden");
            tg.textContent = open ? "收起" : "展开全部（" + list.length + "）";
        };
    }

    /* ================= 单角色导出配置面板（PDF / 长图共用一套内容勾选） ================= */

    const EXPORT_MODULES = [
        ["base", "角色基础信息"],
        ["gallery", "立绘图集"],
        ["story", "全部故事分支"],
        ["tags", "标签分类"],
        ["collections", "参与的故事合集"],
        ["world", "关联世界观"],
        ["aff", "人际关系&好感度"],
    ];

    /** 导出前配置面板：勾选模块 + 状态版本 + 选择格式（记住上次配置，本地保存） */
    function openExportPanel(char) {
        let cfg = null;
        try { cfg = JSON.parse(localStorage.getItem(KEY_exportCfg) || "null"); } catch (_) { /* ignore */ }
        cfg = cfg && Array.isArray(cfg.modules) ? cfg : { fmt: "pdf", state: "cur", modules: EXPORT_MODULES.map(m => m[0]) };
        const curState = char.states && char.states.length
            ? (char.states.find(s => s.id === char.state_id) || char.states[0])
            : null;
        const curName = curState ? (curState.name || "默认状态") : "默认状态";
        openModal({
            title: "导出角色档案 · 内容配置",
            html: '<p class="text-sm text-muted mb-2">勾选需要包含在导出文件中的内容模块，不需要的模块不会渲染输出：</p>' +
                  `<div id="exp-modules">${EXPORT_MODULES.map(([k, label]) =>
                      `<label class="exp-mod"><input type="checkbox" data-mod="${k}"${cfg.modules.includes(k) ? " checked" : ""}> ${label}</label>`).join("")}</div>` +
                  '<label class="lbl mt-3">导出状态版本</label>' +
                  '<div class="flex gap-2 mt-1" style="flex-wrap:wrap">' +
                  `<label class="exp-fmt"><input type="radio" name="exp-state" value="cur"${cfg.state !== "all" ? " checked" : ""}> 当前状态（${esc(curName)}）</label>` +
                  '<label class="exp-fmt"><input type="radio" name="exp-state" value="all"' +
                  `${cfg.state === "all" ? " checked" : ""}> 全部状态（完整资料，含每套状态的全部独立数据）</label></div>` +
                  '<label class="lbl mt-3">导出格式</label>' +
                  '<div class="flex gap-2 mt-1" style="flex-wrap:wrap">' +
                  `<label class="exp-fmt"><input type="radio" name="exp-fmt" value="pdf"${cfg.fmt !== "img" ? " checked" : ""}> 🖨 PDF / 打印排版</label>` +
                  `<label class="exp-fmt"><input type="radio" name="exp-fmt" value="img"${cfg.fmt === "img" ? " checked" : ""}> 🖼 长图 PNG（档案袋风格长条图）</label></div>` +
                  '<div class="text-xs text-muted mt-2">「确认导出」：长图直接开始下载（不弹新标签页），PDF 打开打印预览并自动唤起打印；「打开预览」仅查看不下载。</div>',
            onMount(panel) {
                const radios = $$('input[name="exp-fmt"]', panel);
                const stateRadios = $$('input[name="exp-state"]', panel);
                const collect = () => {
                    const checked = $$("#exp-modules input:checked", panel).map(i => i.dataset.mod);
                    const fmt = (radios.find(r => r.checked) || { value: "pdf" }).value;
                    const state = (stateRadios.find(r => r.checked) || { value: "cur" }).value;
                    return { fmt, state, modules: checked };
                };
                const go = (dl) => {
                    const c = collect();
                    if (!c.modules.length) { toast("请至少勾选一个内容模块", "warn"); return; }
                    localStorage.setItem(KEY_exportCfg, JSON.stringify(c));
                    const stateQ = c.state === "all"
                        ? "all=1"
                        : "state=" + (curState ? curState.id : (char.state_id || ""));
                    const url = `/print/${char.id}?${stateQ}&modules=${c.modules.join(",")}&fmt=${c.fmt}${dl ? "&dl=1" : ""}`;
                    if (!dl) { window.open(url, "_blank"); return; }   // 打开预览：仅查看
                    if (c.fmt === "img") {
                        // 长图直接下载：隐藏 iframe 内自动触发保存，省去「新标签页 → 自动下载」两步
                        toast("正在生成长图，完成后将自动保存…", "info");
                        const fr = document.createElement("iframe");
                        fr.style.cssText = "position:fixed;left:-99999px;top:0;width:1024px;height:768px;visibility:hidden;";
                        fr.src = url;
                        document.body.appendChild(fr);
                        setTimeout(() => fr.remove(), 120000);   // 兜底回收（大档案生成慢，留足时长）
                    } else {
                        window.open(url, "_blank");   // PDF：打开打印预览并自动唤起打印
                    }
                };
                $(".modal-foot", panel.parentNode).innerHTML =
                    '<button class="btn btn-outline btn-sm" id="exp-preview">🔍 打开预览</button>' +
                    '<button class="btn btn-gold btn-sm" id="exp-go">⬇ 确认导出</button>';
                $("#exp-preview", panel.parentNode).onclick = () => go(false);
                $("#exp-go", panel.parentNode).onclick = () => go(true);
            },
        });
    }

    /**
     * 渲染详情页【人际关系】板块：
     *   · TA 对别人的好感（头像＋名字＋数值＋区间标签＋进度条＋备注，按分组折叠，>5 条默认折叠）
     *   · 「谁对TA有好感」反向视图（折叠面板）
     *   · 「双向好感对比」（双向箭头 + 两数值展示不对称关系）
     */
    function renderAffDetail(el, char) {
        const out = char.affections || [];
        const inn = char.aff_in || [];
        // 计数按「唯一角色」统计：同一角色的不同状态多条好感只算一个人（条目上仍保留状态徽标区分）
        const uniqOut = new Set(out.map(a => a.to_id)).size;
        const uniqInn = new Set(inn.map(a => a.from_id)).size;
        const numEq = (x, y) => Number(x || 0) === Number(y || 0);
        const curSt = (char.states || []).find(s => s.id === char.state_id);
        const curBadge = (curSt && !curSt.is_default)
            ? `<span class="aff-state-badge" title="当前查看的角色状态（好感归属该状态）">${esc(curSt.name)}</span>` : "";
        const binOf = v => window.affBinOf(v);
        const hexA = c => /^#[0-9a-fA-F]{6}$/.test(c || "");
        const badge = b =>
            `<span class="aff-badge" style="background:${b.color}${hexA(b.color) ? "26" : ""};color:${hexA(b.color) ? b.color : "#fff"};border-color:${b.color}${hexA(b.color) ? "55" : ""}">${esc(b.label)}</span>`;
        const bar = (v, b) =>
            `<span class="aff-mini-bar"><span style="width:${Math.max(2, Math.min(100, v || 0))}%;background:${b.color}"></span></span>`;
        const thumb = (p) => `<img class="aff-thumb" src="${p ? imgUrl(p) : DEFAULT_IMG}" onerror="imgErr(this)">`;
        const outRow = (a) => {
            const gone = a.to_name == null;                 // 已彻底删除 → 名称为空
            const dead = !!a.to_deleted || gone;            // 回收站中或已删除
            const v = a.value == null ? 50 : a.value;
            const b = binOf(v);
            const nm = a.to_name || ("角色 #" + a.to_id);
            const stn = a.to_state_name ? `<span class="aff-state-badge">${esc(a.to_state_name)}</span>` : "";
            return `<div class="aff-row aff-ro${dead ? " aff-dead" : ""}">` +
                thumb(a.to_cover) +
                `<span class="aff-name${dead ? "" : " aff-link"}"${dead ? "" : ` data-goto="${a.to_id}"`}>${esc(nm)}</span>${stn}` +
                (dead ? '<span class="aff-dead-badge">对方已删除</span>' : "") +
                `<span class="aff-num-big" style="color:${b.color}">${v}</span>` +
                badge(b) + bar(v, b) +
                (a.note ? `<span class="aff-note-view">${esc(a.note)}</span>` : "") +
                "</div>";
        };
        let html = "";
        if (out.length) {
            // 分组顺序与编辑区一致：已保存自定义序 → 预设序 → 其余出现序
            const present = [...new Set(out.map(a => a.rel_group || "其他"))];
            const groupNames = affMergeOrder(char.aff_group_order, present);
            html += '<div class="aff-heading">TA 对别人的好感度<small>单向 · 共 ' + uniqOut + ' 人</small></div>' +
                '<div id="aff-out-groups">' +
                groupNames.map(g => {
                    const rows = out.filter(a => (a.rel_group || "其他") === g);
                    if (!rows.length) return "";
                    const u = new Set(rows.map(a => a.to_id)).size;
                    return `<div class="aff-group aff-grp-detail"><div class="aff-group-head"><span class="aff-g-arrow">▾</span>` +
                        `${esc(g)}<small>${u} 人</small></div>` +
                        `<div class="aff-group-body">${rows.map(outRow).join("")}</div></div>`;
                }).join("") + "</div>";
            if (out.length > 5) {
                html += '<div class="text-center mt-2"><button type="button" class="btn btn-outline btn-xs" id="aff-d-expand">展开全部（共' + uniqOut + '人）</button></div>';
            }
        }
        if (inn.length) {
            // 行外包容器（#aff-in-rows）+ 同款折叠/展开按钮（>5 条显示，交互与上方「TA 对别人的好感度」完全一致）
            html += '<details class="aff-panel" open><summary>谁对 TA 有好感<span class="text-xs text-muted">共 ' + uniqInn + ' 人（反向视角）</span></summary>' +
                '<div id="aff-in-rows">' +
                inn.map(a => {
                    const gone = a.from_name == null;
                    const v = a.value == null ? 50 : a.value;
                    const b = binOf(v);
                    const nm = a.from_name || ("角色 #" + a.from_id);
                    const fsn = a.from_state_name ? `<span class="aff-state-badge">${esc(a.from_state_name)}</span>` : "";
                    return `<div class="aff-row aff-ro${gone ? " aff-dead" : ""}">` +
                        thumb(a.from_cover) +
                        `<span class="aff-name${gone ? "" : " aff-link"}"${gone ? "" : ` data-goto="${a.from_id}"`}>${esc(nm)}</span>${fsn}` +
                        (gone ? '<span class="aff-dead-badge">对方已删除</span>' : "") +
                        `<span class="aff-num-big" style="color:${b.color}">${v}</span>` +
                        badge(b) + bar(v, b) +
                        (a.note ? `<span class="aff-note-view">${esc(a.note)}</span>` : "") +
                        "</div>";
                }).join("") + "</div>" +
                (inn.length > 5 ? '<div class="text-center mt-2"><button type="button" class="btn btn-outline btn-xs" id="aff-i-expand">折叠多余条目</button></div>' : "") +
                "</details>";
        }
        // 双向配对按「双方状态完全一致」匹配：我方(sid)→对方(t) 与 对方(t)→我方(sid) 才算同一对
        // （须同时校验两侧：对方的发起状态 = 我方记录的指向状态，且对方的指向状态 = 我方记录的发起状态，
        //   否则会把同一对象不同状态下的两条记录错配成一对）
        const revMatch = (a) => inn.find(x => x.from_id === a.to_id &&
            numEq(x.from_state_id, a.to_state_id) && numEq(x.to_state_id, a.from_state_id));
        const both = out.filter(a => a.to_name != null && revMatch(a));
        if (both.length) {
            html += '<details class="aff-panel" open><summary>双向好感对比<span class="text-xs text-muted">适合查看「单恋」「貌合神离」等不对称关系</span></summary>' +
                both.map(a => {
                    const rev = revMatch(a);
                    const mine = a.value == null ? 50 : a.value;
                    const his = rev.value == null ? 50 : rev.value;
                    const diff = Math.abs(mine - his);
                    const tag = mine === his ? "持平" : (mine > his ? "TA 更热情" : "对方更热情");
                    const cb = binOf(mine), rb = binOf(his);
                    const tBadge = a.to_state_name
                        ? `<span class="aff-state-badge" title="对方该状态下与本角色互有好感">${esc(a.to_state_name)}</span>` : "";
                    return `<div class="aff-cmp">` +
                        `<span class="aff-name aff-link" data-goto="${a.to_id}">${esc(a.to_name)}</span>${tBadge}` +
                        `<div class="aff-cmp-line">` +
                        `<span class="aff-cmp-v"><span class="text-xs text-muted">${esc(char.name)}${curBadge} →</span> <b style="color:${cb.color}">${mine}</b></span>` +
                        `<span class="aff-cmp-mid">⇄ ${tag} · 差值 ${diff}</span>` +
                        `<span class="aff-cmp-v"><span class="text-xs text-muted">→ ${esc(char.name)}${curBadge}</span> <b style="color:${rb.color}">${his}</b></span>` +
                        "</div></div>";
                }).join("") + "</details>";
        }
        el.innerHTML = html;
        // 分组折叠交互
        $$(".aff-grp-detail .aff-group-head", el).forEach(h => {
            h.onclick = () => {
                const body = h.parentNode.querySelector(".aff-group-body");
                if (body) body.classList.toggle("hidden");
                const arrow = h.querySelector(".aff-g-arrow");
                if (arrow) arrow.textContent = body && body.classList.contains("hidden") ? "▸" : "▾";
            };
        });
        // >5 条默认折叠：仅展开第一组，按钮切换展开/收起
        const eb = $("#aff-d-expand", el);
        if (eb) {
            const groups = $$("#aff-out-groups .aff-grp-detail", el);
            const applyFold = (expanded) => {
                // 折叠 = 全部分组一并收起（含首组）：用户预期「折叠多余条目」隐藏全部明细行，
                // 旧实现 hide = i > 0 保留首组展开（旧「默认仅展开第一组」设计的残留），与按钮语义相悖；
                // 收起后各组标题仍可点击单独展开（.aff-group-head 点击 toggle 见下），浏览路径完整
                groups.forEach((g) => {
                    const body = g.querySelector(".aff-group-body");
                    const arrow = g.querySelector(".aff-g-arrow");
                    if (body) body.classList.toggle("hidden", !expanded);
                    if (arrow) arrow.textContent = expanded ? "▾" : "▸";
                });
                eb.textContent = expanded ? "折叠多余条目" : "展开全部（共" + uniqOut + "人）";
            };
            // 默认完整展开所有分组（含全部好感行）；按钮可一键折叠多余条目
            applyFold(true);
            eb.onclick = () => applyFold(eb.textContent.indexOf("展开") === 0);
        }
        // 「谁对 TA 有好感」反向视图：>5 条时同款折叠/展开按钮（样式与切换逻辑复刻上方 #aff-d-expand）
        const ebIn = $("#aff-i-expand", el);
        if (ebIn) {
            const rowsBox = $("#aff-in-rows", el);
            const applyFoldIn = (expanded) => {
                if (rowsBox) rowsBox.classList.toggle("hidden", !expanded);
                ebIn.textContent = expanded ? "折叠多余条目" : "展开全部（共" + uniqInn + "人）";
            };
            applyFoldIn(true);   // 默认完整展开；按钮一键折叠 / 再展开
            ebIn.onclick = () => applyFoldIn(ebIn.textContent.indexOf("展开") === 0);
        }
        // 角色名点击跳转由 document 级委托统一处理（见 IIFE 顶部的 .aff-link 委托监听），
        // 此处不再逐元素绑定——避免 innerHTML 后任何异常/重渲染导致处理器静默丢失
    }

    /** 渲染抽屉内图集（大图 + 左右翻页 + 计数器 + 图注 + 缩略图） */
    function renderGal(stage) {
        if (!galList.length) return;
        const cur = galList[galIdx];
        stage.innerHTML =
            '<div class="gallery-stage">' +
            '<div class="gallery-main">' +
            `<img id="gal-main" src="${imgUrl(cur.path)}" alt="图集大图" onerror="imgErr(this)" style="cursor:zoom-in" title="点击全屏预览">` +
            (galList.length > 1 ? '<button class="gallery-arrow left" id="gal-prev">‹</button><button class="gallery-arrow right" id="gal-next">›</button>' : "") +
            `<div class="gallery-counter">${galIdx + 1} / ${galList.length}</div></div>` +
            `<div class="gallery-caption">${cur.caption ? esc(cur.caption) : "（无图注）"}</div>` +
            '<div class="gallery-thumbs">' +
            galList.map((g, i) =>
                `<img class="gallery-thumb${i === galIdx ? " on" : ""}" src="${imgUrl(g.path)}" alt="图集缩略图${i + 1}" onerror="imgErr(this)" data-i="${i}" title="${g.caption ? esc(g.caption) : ""}">`).join("") +
            "</div></div>";
        $("#gal-main", stage).onclick = () => openViewer(galIdx);
        const prev = $("#gal-prev", stage), next = $("#gal-next", stage);
        if (prev) prev.onclick = () => { galIdx = (galIdx - 1 + galList.length) % galList.length; renderGal(stage); };
        if (next) next.onclick = () => { galIdx = (galIdx + 1) % galList.length; renderGal(stage); };
        $$(".gallery-thumb", stage).forEach(t => t.onclick = () => {
            galIdx = +t.dataset.i; renderGal(stage);
        });
        // 图片淡入切换动画（重新触发）
        const img = $("#gal-main", stage);
        img.classList.remove("img-fade");
        void img.offsetWidth;
        img.classList.add("img-fade");
    }

    /** 渲染抽屉内子图集标签栏（横向滚动，点击切换选中图集） */
    function renderGalTabs() {
        const tabsEl = $("#gal-tabs", drawerMask);
        if (!tabsEl) return;
        tabsEl.innerHTML = galAlbums.map((a, i) =>
            `<span class="album-tab${i === galAlbumIdx ? " on" : ""}" data-i="${i}" title="${esc(a.note || a.name)}">${esc(a.name)}${a.images.length ? `<i class="album-tab-cnt">${a.images.length}</i>` : ""}</span>`).join("");
        $$(".album-tab", tabsEl).forEach(t => t.onclick = () => {
            galAlbumIdx = +t.dataset.i;
            switchAlbum();
        });
    }

    /** 切换子图集：更新轮播图片 + 图集备注 + 空态提示 + 淡入动画 */
    function switchAlbum() {
        const a = galAlbums[galAlbumIdx];
        if (!a) return;
        galList = a.images;
        galIdx = 0;
        renderGalTabs();
        const note = $("#gal-note", drawerMask);
        if (note) {
            note.innerHTML = a.note ? esc(a.note) : "";
            note.classList.toggle("hidden", !a.note);   // 无备注时不渲染空底色条，避免抽屉底部多余留白
        }
        const stage = $("#gal-stage", drawerMask);
        if (!stage) return;
        if (galList.length) {
            renderGal(stage);
            stage.classList.remove("gallery-fade");
            void stage.offsetWidth;
            stage.classList.add("gallery-fade");
        } else {
            stage.innerHTML = '<div class="text-sm text-muted text-center" style="padding:20px;border:1px dashed var(--line);border-radius:8px">该图集尚未上传图片</div>';
        }
    }

    /* ================= 九、全屏图片预览 ================= */

    function openViewer(idx, list) {
        closeViewer();
        viewerList = list || galList;
        viewerIdx = idx;
        if (!viewerList.length) return;
        const el = document.createElement("div");
        el.className = "viewer-mask";
        document.body.appendChild(el);
        viewerEl = el;
        renderViewer();
        el.addEventListener("click", e => { if (e.target === el) closeViewer(); });
    }
    function renderViewer() {
        const it = viewerList[viewerIdx];
        viewerEl.innerHTML = '<button class="viewer-close" title="关闭 (Esc)">✕</button>' +
            `<img src="${imgUrl(it.path)}" onerror="imgErr(this)">` +
            `<div class="viewer-caption">${viewerIdx + 1} / ${viewerList.length}${it.caption ? " · " + esc(it.caption) : ""}<br><span style="font-size:12px;opacity:.75">点击空白处或按 Esc 关闭 · ←/→ 切换</span></div>`;
        $(".viewer-close", viewerEl).onclick = closeViewer;
    }
    function closeViewer() {
        if (viewerEl) { viewerEl.remove(); viewerEl = null; }
    }
    function viewerNav(d) {
        if (!viewerEl || viewerList.length < 2) return;
        viewerIdx = (viewerIdx + d + viewerList.length) % viewerList.length;
        renderViewer();
    }

    /* ================= 十、沉浸阅读模式 ================= */

    function openImmersive(char) {
        closeImmersive();
        immersiveIdx = 0;
        // 翻页图片覆盖全部图集：封面立绘置顶 + 各子图集图片（含图集名前缀），按 path 去重
        const albums = buildGalAlbums(char);
        const cover = char.cover ? [{ path: char.cover, caption: "封面立绘" }] : [];
        const albumImgs = albums.flatMap(a => a.images.map(i => ({
            path: i.path,
            caption: (albums.length > 1 ? "【" + a.name + "】" : "") + (i.caption || ""),
        })));
        const seen = new Set();
        immersiveList = [...cover, ...albumImgs].filter(i => i.path && !seen.has(i.path) && seen.add(i.path));

        const metaHtml = buildMetaHtml(char);
        const attrsHtml = buildAttrsHtml(char, false);
        const hasBranch = branchList(char).length > 0;
        const hasAff = (char.affections && char.affections.length) || (char.aff_in && char.aff_in.length);
        const el = document.createElement("div");
        el.className = "immersive";
        el.innerHTML =
            '<div class="immersive-top">' +
            '<span class="text-sm text-muted" style="margin-right:auto">📖 沉浸阅读 · ←/→ 切换图片 · Esc 退出</span>' +
            '<button class="btn btn-outline btn-sm" id="im-exit">✕ 退出阅读</button></div>' +
            '<div class="immersive-inner">' +
            `<div class="immersive-title">${esc(char.name)}</div>` +
            `<div class="text-center">${stBadge(char.status)}</div>` +
            (metaHtml ? `<div class="drawer-meta immersive-meta">${metaHtml}</div>` : "") +
            '<div id="im-img-wrap"></div>' +
            '<div class="immersive-nav"></div>' +
            (attrsHtml
                ? '<div class="immersive-sec"><div class="sec-title">档案属性</div>' + attrsHtml + "</div>"
                : "") +
            (char.intro
                ? '<div class="immersive-sec"><div class="sec-title">简介</div><div class="rich-text immersive-rich">' + esc(char.intro) + "</div></div>"
                : "") +
            (hasBranch
                ? '<div class="immersive-sec"><div class="sec-title">角色故事</div><div class="immersive-story" id="im-story"></div></div>'
                : "") +
            (hasAff
                ? '<div class="immersive-sec"><div class="sec-title">人际关系</div><div id="im-aff"></div></div>'
                : "") +
            "</div>";
        document.body.appendChild(el);
        document.body.style.overflow = "hidden";
        immersiveEl = el;
        $("#im-exit", el).onclick = closeImmersive;
        // 故事分组封条：悬浮显示同组角色姓名（与详情抽屉同款浮层；title 承诺的行为在此真实生效）。
        // 浮层挂 body 且 z-index 高于沉浸层，可直接展示；沉浸层滚动时浮层跟随锚点
        $$(".immersive-meta .grp-chip", el).forEach(chip => {
            const gid = +chip.dataset.gid;
            chip.addEventListener("mouseenter", () => showGroupPopOnHover(chip, gid, char.id));
            chip.addEventListener("mouseleave", () => scheduleHideGroupPop(220));
        });
        el.addEventListener("scroll", repositionGroupPop, true);
        const storyEl = $("#im-story", el);
        if (storyEl) {
            renderStoryBranches(storyEl, char);
            $$(".spoiler-blur", storyEl).forEach(s => s.classList.add("revealed"));  // 阅读模式全部展开
        }
        const affEl = $("#im-aff", el);
        if (affEl) {
            renderAffDetail(affEl, char);
            // 沉浸层内点击好感角色链接：退出沉浸阅读并跳转对应角色档案（阻断文档级委托，避免抽屉在沉浸层后面静默切换）
            $$(".aff-link[data-goto]", affEl).forEach(n => {
                n.addEventListener("click", (e) => {
                    e.stopPropagation();
                    closeImmersive();
                    openChar(+n.dataset.goto);
                });
            });
        }
        renderImmersive();
    }
    function renderImmersive() {
        const el = immersiveEl;
        if (!el) return;
        const list = immersiveList;
        const it = list[immersiveIdx];
        $("#im-img-wrap", el).innerHTML = it
            ? `<img class="immersive-img" src="${imgUrl(it.path)}" onerror="imgErr(this)">` +
              (it.caption ? `<div class="text-center text-muted text-sm" style="font-style:italic">${esc(it.caption)}</div>` : "")
            : '<div class="text-center text-muted" style="padding:30px">暂无图片</div>';
        $(".immersive-nav", el).innerHTML = list.length > 1
            ? '<button class="btn btn-outline btn-sm" id="im-prev">← 上一张</button>' +
              `<span class="text-sm">${immersiveIdx + 1} / ${list.length}</span>` +
              '<button class="btn btn-outline btn-sm" id="im-next">下一张 →</button>'
            : "";
        const p = $("#im-prev", el), n = $("#im-next", el);
        if (p) p.onclick = () => { immersiveIdx = (immersiveIdx - 1 + list.length) % list.length; renderImmersive(); };
        if (n) n.onclick = () => { immersiveIdx = (immersiveIdx + 1) % list.length; renderImmersive(); };
    }
    function closeImmersive() {
        if (immersiveEl) { immersiveEl.remove(); immersiveEl = null; document.body.style.overflow = ""; hideGroupPop(); }
    }
    function immersiveNav(d) {
        if (!immersiveEl || immersiveList.length < 2) return;
        immersiveIdx = (immersiveIdx + d + immersiveList.length) % immersiveList.length;
        renderImmersive();
    }

    /* ================= 十一、角色卡分享图 ================= */

    /** 组装分享图（3:4 档案卡）并用 html2canvas 导出 PNG */
    async function buildShareCard(char) {
        if (typeof html2canvas === "undefined") {
            toast("分享图组件（html2canvas）加载失败，请按 Ctrl+F5 强制刷新后重试", "error");
            return;
        }
        const sys = window.SETTINGS.system_name || "角色档案展柜系统";
        $("#share-head").textContent = sys + " · 档案馆藏";
        $("#share-name").textContent = char.name || "未命名角色";
        $("#share-status").innerHTML = stBadge(char.status);
        $("#share-intro").textContent = char.intro || "——";
        $("#share-tags").innerHTML = (char.tags || []).slice(0, 5).map(t =>
            `<span class="chip chip-static">${esc(t.name)}</span>`).join("");
        $("#share-foot").textContent = sys + " · 本地档案馆";
        const img = $("#share-cover-img");
        img.src = imgUrl(char.cover);
        // 等封面加载完成再截图，避免合图空白
        await new Promise(res => { if (img.complete) return res(); img.onload = res; img.onerror = res; });
        // ---- 状态徽章 / 标签胶囊 → fxExport canvas 位图（截图前替换） ----
        // html2canvas 对 CJK 文字基线有 1-2px 系统性度量偏差（「死亡」等徽章文字与圆点、
        // 「决策者」等标签在胶囊内轻微错位）；位图被 1:1 复制 + 墨迹自校准居中，彻底根治
        const fx = window.fxExport;
        const ST_CV = {
            "st-alive":   { bg: "#e4f3e9", color: "#2c6f49", border: "#b9ddc7", dot: "#3d8b5e" },
            "st-dead":    { bg: "#eeeeee", color: "#6d6d6d", border: "#d6d6d6", dot: "#8a8a8a" },
            "st-missing": { bg: "#fbefe0", color: "#b06a24", border: "#eccaa2", dot: "#d98a3d" },
            "st-unknown": { bg: "#f1f1f1", color: "#979797", border: "#e0e0e0", dot: "#b9b9b9" },
        };
        $$("#share-card .st-badge").forEach((el) => {
            const cls = Array.from(el.classList).find((c) => c !== "st-badge" && c.indexOf("st-") === 0) || "st-unknown";
            const st = ST_CV[cls] || ST_CV["st-unknown"];
            const txt = (el.textContent || "").trim();
            const font = "600 " + 24 + "px " + fx.fontStack();          // 2x 的 12px 字号
            const probe = document.createElement("canvas").getContext("2d");
            probe.font = font;
            const tw = probe.measureText(txt).width;
            const cv = document.createElement("canvas");
            cv.width = Math.ceil(20 * 2 + 16 + 12 + tw) + 2;            // 左右内距 10px + 圆点 8px + 间距 6px（@2x）
            cv.height = 52;                                             // 高 26px：12px × 1.7 行高 + 上下 2px 内距 + 1px 边框（@2x）
            const ctx = cv.getContext("2d");
            fx.roundRectPath(ctx, 1, 1, cv.width - 2, 50, 25);
            ctx.fillStyle = st.bg; ctx.fill();
            ctx.lineWidth = 2; ctx.strokeStyle = st.border; ctx.stroke();
            ctx.beginPath(); ctx.arc(21 + 8, 26, 8, 0, Math.PI * 2);    // 圆点：1px 边框 + 10px 内距 + 4px 半径（@2x）
            ctx.fillStyle = st.dot; ctx.fill();
            ctx.font = font; ctx.fillStyle = st.color;
            fx.inkCenterFill(ctx, txt, 21 + 16 + 12 + tw / 2, 26);
            cv.style.cssText = "display:inline-block;vertical-align:middle;width:" + (cv.width / 2) + "px;height:26px;";
            el.replaceWith(cv);
        });
        $$("#share-card .chip").forEach((el) => {
            const cv = fx.pill((el.textContent || "").trim(), {
                fs: 12, weight: 400, padX: 10, h: 26,
                color: "#7a5c3a", bg: "#f5eeda", border: "#dccdab",
            });
            cv.style.cssText += "margin:2px 3px;vertical-align:middle;";
            el.replaceWith(cv);
        });
        try {
            const canvas = await html2canvas($("#share-card"), { scale: 2, backgroundColor: null, logging: false, useCORS: true });
            const dataURL = canvas.toDataURL("image/png");
            openModal({
                title: "角色卡分享图预览",
                html: `<div class="text-center"><img src="${dataURL}" style="max-width:340px;margin:0 auto;box-shadow:var(--shadow-md);border-radius:8px"></div>` +
                      '<div class="text-xs text-muted text-center mt-3">比例 3:4 · 适合社交平台展示，点击下方按钮保存 PNG</div>',
                onMount(panel) {
                    $(".modal-foot", panel.parentNode).innerHTML =
                        `<a class="btn btn-gold btn-sm" download="${esc(window.safeFileName((char.name || "角色") + "_分享卡", "角色_分享卡"))}.png" href="${dataURL}">⬇ 下载 PNG</a>`;
                },
            });
        } catch (e) {
            toast("分享图生成失败：" + e.message, "error");
        }
    }


    /* ============ 十二、编辑弹窗（核心编辑器）· 十三、删除档案 · 十四、批量操作 → 已拆分至 app.edit.js ============ */
    /* ================= 十五、独立工具模块（static/js/home-tools.js 委托） =================
       集合书 / 批量拼接图 / 完成度仪表盘 / 完成度雷达 / 角色对比 已按功能拆分至
       home-tools.js（window.HomeTools）；宿主能力在「启动」段经 HomeTools.init 注入，
       此处保留同名委托函数，调用点零改动。 */
    async function generateCollage(ids) { return window.HomeTools.generateCollage(ids); }
    function openCompletenessRadar(char) { return window.HomeTools.openCompletenessRadar(char); }
    async function openCompletenessDashboard() { return window.HomeTools.openCompletenessDashboard(); }
    async function openCompareModal() { return window.HomeTools.openCompareModal(); }
    async function exportCollectionBook(ids) { return window.HomeTools.exportCollectionBook(ids); }


    /* ================= 十六、拖拽排序（编辑模式，非批量）→ 已拆分至 app.edit.js ================= */
    /* ================= 十六B、卡片分组 / 标签交互（分组成员浮层 / 标签筛选） ================= */

    /** 分组成员姓名浮层（单例：点分组封条展开，再点收起，点其他区域关闭） */
    let groupPopEl = null;
    let groupPopAnchor = null;   // 详情抽屉悬浮浮层的锚点封条
    let groupPopTimer = null;
    function hideGroupPop() {
        groupPopAnchor = null;
        clearTimeout(groupPopTimer);
        if (groupPopEl) { groupPopEl.remove(); groupPopEl = null; }
    }
    function positionGroupPop(anchor, el) {
        if (!anchor || !document.contains(anchor)) return;   // 锚点失效时跳过（等待 reposition 兜底）
        const r = anchor.getBoundingClientRect();
        el.style.left = Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8)) + "px";
        let top = r.top - el.offsetHeight - 8;          // 优先浮在封条上方
        if (top < 8) top = r.bottom + 8;                // 空间不足则改到下方
        el.style.top = top + "px";
    }
    /** 同分组角色浮层成员渲染（首页卡片点击与详情抽屉悬浮共用）：
        · 超过 GROUP_POP_FOLD_N 人时默认折叠为前 N 个，提供「展开全部 / 收起」切换；
        · 展开后成员区限高约 210px 内部垂直滚动（边界清晰、滚动不影响抽屉）；
        · 折叠/展开状态在浮层存续期间保持，重新悬浮/点击则回到折叠默认 */
    const GROUP_POP_FOLD_N = 12;
    function fillGroupPopMembers(others) {
        if (!groupPopEl) return;
        const render = (open) => {
            const shown = open ? others : others.slice(0, GROUP_POP_FOLD_N);
            groupPopEl.innerHTML =
                '<div class="group-pop-head">📁 同分组角色 · 共 ' + others.length + ' 人</div>' +
                (others.length
                  ? '<div class="group-pop-names' + (open ? " open" : "") + '">' +
                    shown.map(m => `<span class="group-pop-name" data-cid="${m.id}" style="cursor:pointer" title="点击查看「${esc(m.name)}」的档案">${esc(m.name)}</span>`).join("") +
                    '</div>' +
                    (others.length > GROUP_POP_FOLD_N
                      ? '<button type="button" class="group-pop-more">' +
                        (open ? "▲ 收起列表" : "▼ 展开全部（共 " + others.length + " 人）") + '</button>'
                      : "")
                  : '<div class="group-pop-empty">暂无其他同组角色</div>');
            // 点击成员姓名 → 打开该角色档案抽屉（由 document 级 .group-pop-name 委托统一处理）
            const btn = groupPopEl.querySelector(".group-pop-more");
            if (btn) btn.onclick = (e) => {
                e.stopPropagation();
                render(!open);
                positionGroupPop(groupPopAnchor, groupPopEl);   // 高度变化后重新定位，防止溢出视口
            };
        };
        render(false);
        positionGroupPop(groupPopAnchor, groupPopEl);
    }
    function toggleGroupPop(chip) {
        const gid = +chip.dataset.gid;
        const cid = +chip.closest(".char-card").dataset.id;
        if (groupPopEl && groupPopEl.dataset.gid === String(gid)) { hideGroupPop(); return; }
        hideGroupPop();
        groupPopAnchor = chip;   // 记录锚点：折叠/展开切换后按锚点重新定位
        groupPopEl = document.createElement("div");
        groupPopEl.className = "group-pop";
        groupPopEl.dataset.gid = String(gid);
        groupPopEl.innerHTML = '<div class="group-pop-head">📁 同分组角色</div><div class="group-pop-load">加载中…</div>';
        document.body.appendChild(groupPopEl);
        positionGroupPop(chip, groupPopEl);
        api("/api/groups/" + gid + "/members").then(members => {
            if (!groupPopEl || groupPopEl.dataset.gid !== String(gid)) return;
            const others = (members || []).filter(m => m.id !== cid);   // 不含当前角色自身
            fillGroupPopMembers(others);
        }).catch((e) => {
            console.error("分组成员加载失败：", e);
            if (groupPopEl && groupPopEl.dataset.gid === String(gid))
                groupPopEl.innerHTML = '<div class="group-pop-head">📁 同分组角色</div><div class="group-pop-empty">加载失败</div>';
        });
    }
    /** 标签便签：切换「按该标签筛选」状态（再次点击取消筛选） */
    function toggleTagFilter(tid) {
        hideGroupPop();
        st.filters.tags.has(tid) ? st.filters.tags.delete(tid) : st.filters.tags.add(tid);
        renderFilterPanel();
        loadCharacters();
    }
    /** 详情抽屉故事分组：悬浮显示同组角色姓名（与首页卡片点击浮层同款呈现） */
    function showGroupPopOnHover(chip, gid, cid) {
        hideGroupPop();
        groupPopAnchor = chip;   // 注意：hideGroupPop 会清空锚点，须在其后设置
        groupPopEl = document.createElement("div");
        groupPopEl.className = "group-pop";
        groupPopEl.dataset.gid = String(gid);
        groupPopEl.innerHTML = '<div class="group-pop-head">📁 同分组角色</div><div class="group-pop-load">加载中…</div>';
        document.body.appendChild(groupPopEl);
        // 鼠标移入浮层则取消隐藏，可从容查看成员姓名
        groupPopEl.addEventListener("mouseenter", () => clearTimeout(groupPopTimer));
        groupPopEl.addEventListener("mouseleave", () => scheduleHideGroupPop(200));
        positionGroupPop(chip, groupPopEl);
        api("/api/groups/" + gid + "/members").then(members => {
            if (!groupPopEl || groupPopEl.dataset.gid !== String(gid)) return;
            const others = (members || []).filter(m => m.id !== cid);
            fillGroupPopMembers(others);
        }).catch((e) => {
            console.error("分组成员加载失败：", e);
            if (groupPopEl && groupPopEl.dataset.gid === String(gid))
                groupPopEl.innerHTML = '<div class="group-pop-head">📁 同分组角色</div><div class="group-pop-empty">加载失败</div>';
        });
    }
    /** 延迟收起悬浮浮层（留出鼠标移入浮层的时间） */
    function scheduleHideGroupPop(delay) {
        clearTimeout(groupPopTimer);
        groupPopTimer = setTimeout(hideGroupPop, delay || 200);
    }
    /** 抽屉滚动时跟随锚点重新定位悬浮浮层，锚点失效则收起 */
    function repositionGroupPop() {
        if (!groupPopEl) return;
        if (groupPopAnchor && document.contains(groupPopAnchor)) {
            positionGroupPop(groupPopAnchor, groupPopEl);
        } else {
            hideGroupPop();
        }
    }
    // 点击浮层 / 封条以外区域时关闭分组成员浮层（封条点击由画廊处理器先行处理）
    document.addEventListener("click", (e) => {
        if (groupPopEl && !e.target.closest(".group-pop") && !e.target.closest(".grp-chip")) hideGroupPop();
    });

    /* ================= 十七、画廊点击（开盖动画 / 批量勾选） ================= */

    galleryEl.addEventListener("click", (e) => {
        // 分组二级页操作区：新建角色并入组 / 封面设置（阻止冒泡避免触发返回总览）
        const gaddBtn = e.target.closest("[data-gaddchar]");
        if (gaddBtn) {
            e.stopPropagation();
            openGroupAddChar(st.groupStack.gid, st.groupStack.gname);
            return;
        }
        const gcover2Btn = e.target.closest("[data-gcover2]");
        if (gcover2Btn) {
            e.stopPropagation();
            openGroupCoverModal(st.groupStack.gid);
            return;
        }
        if (e.target.closest(".gstack-back")) { exitGroupStack(); return; }   // 分组堆叠视图返回总览
        const coverBtn = e.target.closest("[data-coverbtn]");                 // 分组封面设置按钮
        if (coverBtn) { openGroupCoverModal(+coverBtn.dataset.coverbtn); return; }
        const gstackCard = e.target.closest(".gstack-card");                  // 分组堆叠封面 → 进入该分组
        if (gstackCard) {
            if (st.suppressClick) { st.suppressClick = false; return; }       // 拖拽排序后的残余点击抑制
            const nm = gstackCard.querySelector(".gstack-name");
            enterGroupStack(+gstackCard.dataset.gid, nm ? nm.textContent : "未分配故事分组", gstackCard.dataset.virtual === "1");
            return;
        }
        if (e.target.closest(".char-card-check")) {   // 批量模式勾选框
            e.preventDefault();
            const id = +e.target.closest(".char-card-check").dataset.id;
            st.sel.has(id) ? st.sel.delete(id) : st.sel.add(id);
            updateBatchUI();
            return;
        }
        const grpChip = e.target.closest(".grp-chip[data-gid]");   // 分组封条：展开/收起同组角色，不打开档案
        if (grpChip) { toggleGroupPop(grpChip); return; }
        const tagPill = e.target.closest(".tag-pill[data-tid]");    // 标签便签：按标签筛选首页，不打开档案
        if (tagPill) { toggleTagFilter(+tagPill.dataset.tid); return; }
        const card = e.target.closest(".char-card");
        if (!card) return;
        const id = +card.dataset.id;
        if (st.batch) {   // 批量模式下点击卡片=切换选中
            st.sel.has(id) ? st.sel.delete(id) : st.sel.add(id);
            updateBatchUI();
            return;
        }
        if (st.suppressClick) { st.suppressClick = false; return; }
        // 播放档案袋开盖动画（约 450ms）后打开详情抽屉
        card.classList.remove("animate-open");
        void card.offsetWidth;
        card.classList.add("animate-open");
        setTimeout(() => openChar(id), 450);
    });

    /* ================= 十八、事件绑定 ================= */

    $$("[data-view]").forEach(b => b.onclick = () => {
        const v = b.dataset.view;
        if (st.groupStack.active && v !== "storygroups") { setGroupSubView(v); return; }  // 二级页内切子视图（不写 view_mode）
        if (st.groupStack.active) { exitGroupStack(); return; }                            // 二级页内点「故事分组」= 返回总览
        setView(v);
    });
    $("#hscroll-btn").onclick = toggleHscroll;
    $("#new-char-btn").onclick = () => { if (window.EDIT_MODE) openEdit(null); };
    $("#order-char-btn").onclick = openCharOrderManager;
    $("#batch-btn").onclick = enterBatch;
    $("#batch-exit").onclick = exitBatch;
    $("#batch-selall").onclick = () => { st.sel = new Set(st.chars.map(c => c.id)); updateBatchUI(); };
    $("#batch-invert").onclick = () => {
        st.chars.forEach(c => st.sel.has(c.id) ? st.sel.delete(c.id) : st.sel.add(c.id));
        updateBatchUI();
    };
    $("#batch-clear").onclick = () => { st.sel.clear(); updateBatchUI(); };
    $("#batch-tags").onclick = batchTagsFlow;
    $("#batch-groups").onclick = batchGroupsFlow;
    $("#batch-status").onclick = batchStatusFlow;
    $("#batch-pin").onclick = () => runBatch("pin");
    $("#batch-unpin").onclick = () => runBatch("unpin");
    $("#batch-del").onclick = batchDeleteFlow;
    /** 批量模式「按条件筛选」：按标签 / 故事分组 / 世界观 / 故事合集四维筛选角色，
        命中者批量加入勾选（同维度并集 · 跨维度同时满足，口径与后端 /api/characters 过滤参数一致） */
    async function openBatchDimFilter() {
        const [tags, groups, worlds, collections] = await Promise.all([
            api("/api/tags").catch(() => []),
            api("/api/groups").catch(() => []),
            api("/api/world").catch(() => []),
            api("/api/collections").catch(() => []),
        ]);
        const DIMS = [
            ["tags", "🏷 标签", "name", tags], ["groups", "📚 故事分组", "name", groups],
            ["worlds", "🌍 世界观", "title", worlds], ["collections", "📖 故事合集", "name", collections],
        ];
        const chipsHtml = DIMS.map(([k, label, nameField, arr]) => {
            if (!arr || !arr.length) return "";
            const chips = arr.slice(0, 14).map(x =>
                '<button type="button" class="dim-chip" data-dim="' + k + '" data-id="' + x.id + '">' +
                esc(x[nameField] || x.name || "") + "</button>").join("") +
                (arr.length > 14 ? '<button type="button" class="dim-chip dim-more" data-dim="' + k + '">…共 ' + arr.length + ' 个</button>' : "");
            return '<div style="margin-bottom:8px"><span class="text-xs text-muted" style="display:inline-block;width:86px">' + label + '</span>' +
                '<span data-dim-box="' + k + '" style="display:inline-flex;flex-wrap:wrap;gap:6px;vertical-align:top;max-width:calc(100% - 90px)">' + chips + "</span></div>";
        }).join("");
        await qmodal({
            title: "🔍 按条件筛选角色（批量勾选）",
            wide: true,
            html: '<div class="text-sm text-muted mb-2">同一维度内为「或」关系，同时选多个维度则为「且」关系；确认后命中的角色将<b>批量加入勾选</b>。</div>' +
                '<label class="dim-ms" style="display:inline-flex;align-items:center;gap:6px;margin-bottom:8px;cursor:pointer;font-size:13px">' +
                '<input type="checkbox" id="batch-ms-cb">🎭 仅看多角色状态（状态数 ≥ 2，与其他条件叠加）</label>' + chipsHtml,
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                { text: "勾选命中角色", value: 1, type: "primary", validate: applyBatchDimFilter },
            ],
            onMount: (panel) => {
                panel.addEventListener("click", (e) => {
                    const more = e.target.closest(".dim-more");
                    if (more) {   // 展开该维度全部 chips
                        const k = more.dataset.dim;
                        const def = DIMS.find(d => d[0] === k);
                        more.outerHTML = def[3].map(x =>
                            '<button type="button" class="dim-chip" data-dim="' + k + '" data-id="' + x.id + '">' +
                            esc(x[def[2]] || x.name || "") + "</button>").join("");
                        return;
                    }
                    const chip = e.target.closest(".dim-chip");
                    if (chip) chip.classList.toggle("on");
                });
            },
        });
    }

    /** 读取面板四维选择并批量勾选命中角色（qmodal 按钮 validate 回调） */
    async function applyBatchDimFilter(panel) {
        const dims = { tags: [], groups: [], worlds: [], collections: [] };
        $$(".dim-chip.on", panel).forEach(ch => { if (dims[ch.dataset.dim]) dims[ch.dataset.dim].push(+ch.dataset.id); });
        const msCb = $("#batch-ms-cb", panel);
        const msOn = !!(msCb && msCb.checked);
        if (!Object.values(dims).some(a => a.length) && !msOn) {
            toast("请至少选择一个筛选条件", "warn");
            return false;
        }
        const p = new URLSearchParams();
        if (dims.tags.length) p.set("tags", dims.tags.join(","));
        if (dims.groups.length) p.set("groups", dims.groups.join(","));
        if (dims.worlds.length) p.set("worlds", dims.worlds.join(","));
        if (dims.collections.length) p.set("collections", dims.collections.join(","));
        let list = await api("/api/characters?" + p.toString()).catch(() => []);
        // 🎭 多角色状态（≥2 套）：服务端结果上做客户端谓词过滤（states 随角色摘要返回）
        if (msOn) list = (list || []).filter(x => (x.states || []).length > 1);
        const ids = (list || []).map(x => Number(x.id));
        if (!ids.length) { toast("没有符合条件的角色", "warn"); return false; }
        ids.forEach(id => st.sel.add(id));
        updateBatchUI();
        toast("已按条件勾选 " + ids.length + " 名角色（累计已选 " + st.sel.size + " 名）", "ok");
        return true;
    }

    $("#batch-collage").onclick = () => generateCollage(batchSelIds());
    $("#batch-pack").onclick = batchExportPacks;
    const batchDimBtn = $("#batch-dimfilter");
    if (batchDimBtn) batchDimBtn.onclick = openBatchDimFilter;
    $("#import-pack-btn").onclick = () => {
        if (!window.EDIT_MODE) return;
        $("#import-pack-file").click();
    };
    $("#import-pack-file").addEventListener("change", importPackFlow);

    /* ---------------- 单角色数据包：批量逐个导出 ---------------- */
    async function batchExportPacks() {
        const ids = batchSelIds();
        if (!ids.length) { toast("请先勾选要导出的角色", "warn"); return; }
        const nameOf = (id) => ((st.chars || []).find(c => c.id === id) || {}).name || ("角色#" + id);
        const go = await qmodal({
            title: "导出 " + ids.length + " 个角色包？",
            html: '<p class="text-sm">将为每名勾选角色分别下载一个独立 <b>.zip 角色包</b>'
                + '（含档案、图集图片、标签、属性、分组、人物关系、好感度与合集出场身份）。</p>'
                + '<p class="text-xs text-muted mt-2">文件将依次下载并显示进度；导出结束时如有失败会汇总提示。</p>',
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                { text: "开始下载", value: 1, type: "primary" },
            ],
        });
        if (go !== 1) return;
        const failed = [];
        for (let i = 0; i < ids.length; i++) {
            toast("正在导出角色包 " + (i + 1) + " / " + ids.length + "：" + nameOf(ids[i]), "info");
            try {
                // fetch + blob：可感知 404/500 失败（<a>.click 会静默丢包），并携带真实文件名
                const res = await fetch(API_CHARS + "/" + ids[i] + "/export");
                if (!res.ok) throw new Error("HTTP " + res.status);
                const blob = await res.blob();
                const dispo = res.headers.get("Content-Disposition") || "";
                const m = dispo.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
                const fname = m ? decodeURIComponent(m[1]) : "角色包_" + ids[i] + ".zip";
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = fname;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 30000);
            } catch (e) {
                failed.push(nameOf(ids[i]) + "（" + (e && e.message ? e.message : "未知错误") + "）");
            }
            await new Promise(r => setTimeout(r, 800));   // 错开下载，避免浏览器拦截
        }
        if (failed.length) {
            toast("导出完成，" + failed.length + " 个失败：" + failed.slice(0, 3).join("、") +
                  (failed.length > 3 ? " 等 " + failed.length + " 个" : ""), "error");
        } else {
            toast("已导出 " + ids.length + " 个角色包", "ok");
        }
    }

    /* ------- 单角色数据包：导入（冲突三选一 / 多选批量 + 跨包关系补全） ------- */
    function postPack(file, mode, probe) {
        const fd = new FormData();
        fd.append("file", file);
        if (mode) fd.append("mode", mode);
        if (probe) fd.append("probe", "1");
        return fetch("/api/characters/import", { method: "POST", body: fd })
            .then(async (res) => {
                const d = await res.json().catch(() => null);
                if (!res.ok || !d || d.ok === false) throw new Error((d && d.error) || ("导入失败（HTTP " + res.status + "）"));
                return d.data;
            });
    }

    /* 方案C：缺失对端引用提示块（probe 预检返回 missing_refs 时拼入弹窗） */
    function missingRefsHtml(refs) {
        const shown = refs.slice(0, 5).map(escapeHtml).join("、") + (refs.length > 5 ? " 等" : "");
        return '<div class="warn-line mt-2">该包的人际关系引用了 <b>' + refs.length
            + '</b> 个当前档案库中不存在的角色（' + shown
            + '），相关关系导入后将<b>暂不建立</b>；可先导入其关联角色的数据包，批量导入时会自动补全。</div>';
    }

    /* 入口：单文件走单包流程，多文件走批量流程（方案B） */
    async function importPackFlow() {
        const inp = $("#import-pack-file");
        const files = Array.from(inp.files || []);
        if (!files.length) return;
        const zips = files.filter(f => /\.zip$/i.test(f.name));
        if (!zips.length) { toast("角色包应为 .zip 文件", "error"); inp.value = ""; return; }
        try {
            if (zips.length < files.length) toast("已忽略 " + (files.length - zips.length) + " 个非 .zip 文件", "info");
            if (zips.length > 1) await importPacksBatch(zips);
            else await importPackSingle(zips[0]);
        } catch (e) {
            toast(e.message, "error");
        } finally {
            inp.value = "";   // 允许再次选择同一文件
        }
    }

    /* 单包导入：冲突三选一 + 缺失引用前置确认（方案C） */
    async function importPackSingle(file) {
        // ① 探测：同名冲突 + 缺失对端引用预检
        const probe = await postPack(file, null, true);
        let mode = "rename";
        if (probe.exists) {
            const v = await qmodal({
                title: "发现同名角色「" + probe.name + "」",
                html: '<p class="text-sm">角色包中的角色与现有角色<b>同名</b>，请选择处理方式：</p>'
                    + '<div class="text-sm mt-3" style="line-height:2;">'
                    + '· <b>重命名导入</b>：保留现有角色，导入的角色自动改名为「' + escapeHtml(probe.name) + '（导入2）」<br>'
                    + '· <b>覆盖现有角色</b>：用角色包内容替换同名角色的档案（其旧图集引用会被替换）<br>'
                    + '· <b>跳过</b>：不导入这个角色包</div>'
                    + '<div class="warn-line mt-2">标签与分组按名称自动复用，缺失的会自动创建；关系按对端角色名匹配。</div>'
                    + (probe.missing_refs && probe.missing_refs.length ? missingRefsHtml(probe.missing_refs) : ""),
                buttons: [
                    { text: "跳过", value: "skip", type: "ghost" },
                    { text: "覆盖现有角色", value: "overwrite", type: "danger" },
                    { text: "重命名导入", value: "rename", type: "primary" },
                ],
            });
            if (!v) return;
            mode = v;
        } else if (probe.missing_refs && probe.missing_refs.length) {
            // 方案C：无同名冲突但存在缺失引用——前置告知，可取消改为先导入关联角色
            const go = await qmodal({
                title: "部分关系引用的角色不在档案库",
                html: '<p class="text-sm">导入前请确认：</p>' + missingRefsHtml(probe.missing_refs),
                buttons: [
                    { text: "取消", value: 0, type: "ghost" },
                    { text: "仍要导入", value: 1, type: "primary" },
                ],
            });
            if (go !== 1) return;
        }
        const r = await postPack(file, mode, false);
        if (r.skipped) { toast("已跳过同名角色「" + probe.name + "」", "info"); }
        else {
            toast(r.msg || "导入成功");
            await loadData();
            // 覆盖导入可能产生无引用的旧图片：询问是否一并清理磁盘文件
            if (r.orphan_files && r.orphan_files.length) {
                const go2 = await qmodal({
                    title: "是否删除被替换下来的旧图片文件？",
                    html: '<div class="warn-box">覆盖后有 <b>' + r.orphan_files.length
                        + '</b> 个图片文件已无任何档案引用。为防止误删，系统不会自动删除磁盘文件。</div>'
                        + '<div class="text-xs text-muted mt-2">选择保留也不会影响数据，文件继续留在 uploads 文件夹。</div>',
                    buttons: [
                        { text: "保留", value: 0, type: "ghost" },
                        { text: "删除无引用图片", value: 1, type: "danger" },
                    ],
                });
                if (go2 === 1) {
                    try {
                        await api("/api/recycle/delete-files", {
                            method: "POST", body: { paths: r.orphan_files },
                        });
                    } catch (e) { toast(e.message, "error"); }
                }
            }
        }
    }

    /* 方案B：批量导入——统一同名策略逐包导入，完成后自动补全跨包人际关系 */
    async function importPacksBatch(files) {
        const v = await qmodal({
            title: "批量导入 " + files.length + " 个角色包",
            html: '<div class="text-sm" style="line-height:2;">将按顺序逐包导入；全部完成后自动执行一轮'
                + '<b>跨包关系补全</b>——为互相引用的角色补建人际关系与好感度（幂等，不会重复建边）。</div>'
                + '<div class="text-sm mt-2">若包内角色与现有角色<b>同名</b>，统一按所选方式处理：</div>',
            buttons: [
                { text: "跳过所有同名", value: "skip", type: "ghost" },
                { text: "覆盖所有同名", value: "overwrite", type: "danger" },
                { text: "重命名所有同名", value: "rename", type: "primary" },
            ],
        });
        if (!v) return;
        const imported = {};        // 包内角色原名 → 导入后角色 id（仅成功导入者，供补全定位）
        const orphans = [];         // 覆盖导入产生的无引用旧图片（批量结束后统一询问清理）
        const warns = [];           // 各包非致命提示（状态名截断 / 关系跳过明细）
        let skipped = 0;
        const failed = [];
        for (let i = 0; i < files.length; i++) {
            toast("正在导入角色包 " + (i + 1) + " / " + files.length + "：" + files[i].name, "info");
            try {
                const r = await postPack(files[i], v, false);
                if (r.skipped) { skipped++; continue; }
                if (r.src_name) imported[r.src_name] = r.id;
                (r.warnings || []).forEach(w => warns.push(w));
                (r.orphan_files || []).forEach(p => orphans.push(p));
            } catch (e) {
                failed.push(files[i].name + "（" + (e && e.message ? e.message : "未知错误") + "）");
            }
        }
        // 跨包关系补全：仅对本次成功导入的角色，找回首阶段因对端缺失被跳过的关系/好感
        let bf = null;
        const importedCnt = Object.keys(imported).length;
        if (importedCnt > 0) {
            toast("正在补全跨包人际关系…", "info");
            try {
                const fd = new FormData();
                files.forEach(f => fd.append("files", f));
                fd.append("names", JSON.stringify(imported));
                const res = await fetch("/api/characters/import_backfill", { method: "POST", body: fd });
                const d = await res.json().catch(() => null);
                if (!res.ok || !d || d.ok === false) throw new Error((d && d.error) || ("HTTP " + res.status));
                bf = d.data;
            } catch (e) {
                toast("跨包关系补全失败：" + e.message, "error");
            }
        }
        await loadData();
        const parts = ["成功导入 " + importedCnt + " 个角色包"];
        if (skipped) parts.push("跳过 " + skipped + " 个同名");
        if (failed.length) parts.push("失败 " + failed.length + " 个");
        toast(parts.join("，"), failed.length ? "error" : "ok");
        if (bf && (bf.relations || bf.affections)) {
            toast("跨包关系补全：新增人际关系 " + bf.relations + " 条、好感度 " + bf.affections + " 条", "ok");
        }
        if (warns.length) {
            const list = warns.slice(0, 6).map(w => "· " + escapeHtml(w)).join("<br>")
                + (warns.length > 6 ? "<br>· 等 " + warns.length + " 条提示" : "");
            qmodal({
                title: "导入完成，部分内容已自动调整",
                html: '<div class="text-sm" style="line-height:1.9;">' + list + '</div>',
                buttons: [{ text: "知道了", value: 1, type: "primary" }],
            });
        }
        if (orphans.length) {
            const go2 = await qmodal({
                title: "是否删除被替换下来的旧图片文件？",
                html: '<div class="warn-box">覆盖导入后有 <b>' + orphans.length
                    + '</b> 个图片文件已无任何档案引用。为防止误删，系统不会自动删除磁盘文件。</div>'
                    + '<div class="text-xs text-muted mt-2">选择保留也不会影响数据，文件继续留在 uploads 文件夹。</div>',
                buttons: [
                    { text: "保留", value: 0, type: "ghost" },
                    { text: "删除无引用图片", value: 1, type: "danger" },
                ],
            });
            if (go2 === 1) {
                try {
                    await api("/api/recycle/delete-files", { method: "POST", body: { paths: orphans } });
                } catch (e) { toast(e.message, "error"); }
            }
        }
    }

    /* 横廊模式：滚轮左右滑动 */
    galleryEl.addEventListener("wheel", (e) => {
        if (!st.hscroll) return;
        e.preventDefault();
        galleryEl.scrollLeft += e.deltaY + e.deltaX;
    }, { passive: false });

    /* 全局键盘：Esc 按层级关闭 / ←→ 切换预览与沉浸阅读（输入框内不劫持） */
    document.addEventListener("keydown", (e) => {
        const tag = (e.target.tagName || "").toUpperCase();
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (e.key === "Escape") {
            if (viewerEl) closeViewer();
            else if (immersiveEl) closeImmersive();
            else if (drawerMask) closeDrawer();
        } else if (e.key === "ArrowLeft") {
            if (viewerEl) viewerNav(-1);
            else if (immersiveEl) immersiveNav(-1);
        } else if (e.key === "ArrowRight") {
            if (viewerEl) viewerNav(1);
            else if (immersiveEl) immersiveNav(1);
        }
    });

    /* 页面关闭前尽力保存一次草稿（keepalive 不阻塞关闭） */
    window.addEventListener("beforeunload", () => {
        if (editCtx && editCtx.dirty) {
            try {
                fetch("/api/drafts/" + editCtx.draftKey, {
                    method: "POST", keepalive: true,
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(collectDraft()),
                });
            } catch (_) { /* 忽略 */ }
        }
    });

    /* 其它页面跳转来的打开请求：/?open=<id> */
    /* —— 独立工具模块宿主能力注入（home-tools.js）—— */
    window.HomeTools.init({
        getChars: () => st.chars,
        apiChars: API_CHARS,
        openEdit: (c) => openEdit(c),
        openChar: (id) => openChar(id),
    });
    /* 首页横幅「资料完成度」速览卡：绑定点击打开完成度仪表盘（数据刷新在 loadData 内触发） */
    window.HomeTools.initCompletenessWidget();

    window.JUMP.openChar = (cid, sid) => openChar(cid, undefined, sid);

    /* 编辑模式：edit chunk（index.html 中位于本文件之前的同步 <script>）已注册工厂，此处实例化。
       时序关键：实例化必须先于 loadData() 首屏渲染 —— 渲染时 dragOK 依赖 OC.edit.dragBlockReason()，
       若 OC.edit 缺失，卡片将全部无拖拽手柄、拖拽/批量等编辑增强监听也不存在（修复前即此缺陷） */
    if (window.EDIT_MODE && OC.editFactory) OC.edit = OC.editFactory(OC.host);

    /* ================= 十九、启动 ================= */
    syncViewButtons();
    await loadData();

    // URL 带 open 参数时自动打开对应档案（?state= 指定初始状态：合集页多状态头像跳转）
    const m = location.search.match(/[?&]open=(\d+)/);
    const ms = location.search.match(/[?&]state=(\d+)/);
    if (m) openChar(+m[1], undefined, ms ? +ms[1] : undefined);

    // URL 带 new=1 时自动打开新建角色档案（关系图页「前往角色档案创建新角色」跳转入口；
    // openEdit 内部自带编辑模式校验，浏览模式仅落到首页）
    if (/[?&]new=1/.test(location.search)) openEdit(null);

    /* 编辑模式变化时（如模式切换后刷新页面）确保控制条状态正确 */
    console.log("%c" + (window.SETTINGS.system_name || "角色档案展柜系统") + " 首页已就绪", "color:#7a5c3a");

    /* ================= 五模块升级 P3 入口绑定（首页工具区 / 批量条） ================= */
    /* 「角色对比」：并排对比两个角色或两套状态（原「⋯ 更多」下拉已移除，改为按钮直达） */
    const compareBtn = $("#compare-btn");
    if (compareBtn) compareBtn.onclick = () => openCompareModal();
    const bookBtn = $("#batch-book");
    if (bookBtn) bookBtn.onclick = () => {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        const ids = [...st.sel];
        if (!ids.length) { toast("请先在批量选择中勾选要合订的角色", "warn"); return; }
        exportCollectionBook(ids);
    };
})();