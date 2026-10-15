/* ====================================================================
   world.js —— 世界观补充资料库页面脚本
   --------------------------------------------------------------------
   功能：
     · 加载角色映射（@提及）与资料列表，渲染 .world-card
     · 搜索（300ms 防抖）、全屏图片预览（左右键切换 / Esc 关闭）
     · 新建/编辑弹窗：富文本工具条、@自动完成、配图上传管理、置顶
   依赖：common.js 提供的 $ / $$ / api / toast / qmodal / openModal /
        closeModal / escapeHtml / imgUrl / imgErr / renderRich /
        applySpoilerState / foldLong / uploadFile，以及 window.commonReady
   ==================================================================== */

"use strict";

(async () => {
    // 等待公共初始化完成（系统设置、编辑模式、基础控件绑定）
    await window.commonReady;

    const listEl = $("#world-list");     // 条目容器
    const searchEl = $("#world-search"); // 搜索输入框
    const sortEl = $("#world-sort");     // 排序选择器
    const countEl = $("#world-count");   // 条数显示
    const newBtn = $("#world-new");      // 新建按钮

    /* ---------------- 角色映射加载（@提及渲染与自动完成） ---------------- */
    function setupCharMap(chars) {
        (chars || []).forEach(c => {
            if (c.name) window.CHARACTER_MAP[c.name] = c.id;
        });
    }

    /* ---------------- 数据加载 ---------------- */
    let refsOverview = {};   // 「被引用于」反向索引（W-O1），随每次列表加载刷新，避免增删改后 chip 陈旧

    /** 拉取双向引用总览并重建反向索引（失败时保留旧缓存，不阻塞列表渲染） */
    async function refreshRefsOverview() {
        try {
            const refs = await api("/api/world/refs-overview");
            refsOverview = {};
            (refs.overview || []).forEach(o => { refsOverview[o.id] = o; });
        } catch (_) { /* 保持旧缓存 */ }
    }

    async function loadWorld(search) {
        listEl.innerHTML = '<div class="loading-tip">正在加载资料…</div>';
        try {
            const p = new URLSearchParams();
            if (search) p.set("search", search);
            // 未分类（__none__）无法用后端等值匹配，走前端过滤；具名分类直接下发后端
            if (curCategory && curCategory !== "__none__") p.set("category", curCategory);
            const qs = p.toString();
            // 条目与引用总览并行拉取：删除/编辑条目后「被引用于」chip 同步更新
            const [list] = await Promise.all([
                api("/api/world" + (qs ? "?" + qs : "")),
                refreshRefsOverview(),
            ]);
            if (!search) { allEntries = list; rebuildWikiTitleSet(); }   // 全量加载时更新缓存与断链判定集（搜索态保留旧缓存）
            let finalList = list;
            if (curCategory === "__none__") finalList = list.filter(e => !(e.category || "").trim());
            curList = finalList;   // 记录当前数据全集（排序切换时即时重渲染，无需重新请求）
            renderList(sortList(finalList), !!search || !!curCategory);
        } catch (e) {
            listEl.innerHTML = '<div class="loading-tip">加载失败，请稍后重试</div>';
            toast(e.message, "error");
        }
    }

    /* ================= 多图集 / 分类 / 统计 / 双链 / 打印（模块扩展） ================= */

    let allEntries = [];      // 最近一次全量条目缓存（双链/被引用/统计计算用）
    let curCategory = "";     // 当前分类筛选（空=全部）
    let curSort = "";         // 排序方式（""=默认手动序 / title=按标题 / updated=按最近更新）
    let curList = [];         // 最近一次渲染的数据全集（分类+搜索过滤后、排序前；排序切换即时重渲染）
    const CHARS_COLLAPSE_N = 5;  // 关联角色折叠阈值：超过 5 个折叠
    const expandedChars = new Set();  // 页面内保持展开态的条目 id（重渲染不丢失）
    /* 正文折叠期望态（data-wid → true=展开 / false 或未记录=收起 3 行）。
       持久化到 localStorage：跨页面导航/刷新后保持用户上次选择的展开状态
       （仅记录显式展开的条目，未记录一律视为收起，防止无限增长） */
    const WFOLD_STORE_KEY = "oc_world_fold";
    const foldState = (() => {
        const m = new Map();
        try {
            const saved = JSON.parse(localStorage.getItem(WFOLD_STORE_KEY) || "{}");
            if (saved && typeof saved === "object") {
                Object.entries(saved).forEach(([k, v]) => {
                    const wid = +k;
                    if (Number.isFinite(wid) && v === true) m.set(wid, true);
                });
            }
        } catch (_) { /* 存储损坏则从默认状态开始 */ }
        return m;
    })();

    function saveFoldState() {
        try {
            const out = {};
            const ids = new Set((allEntries || []).map(e => e.id));
            foldState.forEach((v, k) => { if (v === true && ids.has(k)) out[k] = true; });
            localStorage.setItem(WFOLD_STORE_KEY, JSON.stringify(out));
        } catch (_) { /* 存储失败不阻塞交互 */ }
    }

    /* 整卡主体收起状态（world-toggle 按钮，wid → true=主体已收起），同样持久化 */
    const WBODY_STORE_KEY = "oc_world_bodyfold";
    const bodyFold = (() => {
        const m = new Map();
        try {
            const saved = JSON.parse(localStorage.getItem(WBODY_STORE_KEY) || "{}");
            if (saved && typeof saved === "object") {
                Object.entries(saved).forEach(([k, v]) => {
                    const wid = +k;
                    if (Number.isFinite(wid) && v === true) m.set(wid, true);
                });
            }
        } catch (_) { /* 存储损坏则从默认状态开始 */ }
        return m;
    })();

    function saveBodyFold() {
        try {
            const out = {};
            const ids = new Set((allEntries || []).map(e => e.id));
            bodyFold.forEach((v, k) => { if (v === true && ids.has(k)) out[k] = true; });
            localStorage.setItem(WBODY_STORE_KEY, JSON.stringify(out));
        } catch (_) { /* 存储失败不阻塞交互 */ }
    }

    /** 页面顶部统计条 + 最近编辑 */
    async function loadStats() {
        const box = $("#world-stats");
        if (!box) return;
        try {
            const s = await api("/api/world/stats");
            const item = (label, v) => '<span class="ws-item">' + label + ' <b>' + v + "</b></span>";
            // 最近编辑按条目聚合：同目标同动作合并计数（如「修改资料条目「X」」×5 → 「「X」· 5 次修改」）
            const agg = new Map();
            (s.recent || []).forEach(r => {
                const key = r.target_id + "|" + (r.detail || "");
                if (agg.has(key)) agg.get(key).n++;
                else agg.set(key, { r, n: 1 });
            });
            const recent = [...agg.values()].map(({ r, n }) => {
                const detail = r.detail || "";
                const m = detail.match(/^修改[^「]*「([^」]+)」$/);
                const label = (m && n > 1)
                    ? "「" + escapeHtml(m[1]) + "」"
                    : escapeHtml(detail.slice(0, 18) || ("#" + r.target_id));
                const cnt = n > 1 ? (m ? " · " + n + " 次修改" : " × " + n) : "";
                return '<a href="#w' + r.target_id + '" data-wid="' + r.target_id + '" class="ws-recent-link" title="' +
                    escapeHtml(detail) + (n > 1 ? "（" + n + " 次）" : "") + '">' + label + cnt + "</a>";
            }).join("、");
            box.innerHTML =
                '<span class="ws-item">📚 条目 <b>' + s.entries + "</b></span>" +
                '<span class="ws-item">✍ 总字数 <b>' + s.chars_total + "</b></span>" +
                '<span class="ws-item">🖼 图集 <b>' + s.albums + "</b> · 图片 <b>" + s.images + "</b></span>" +
                '<span class="ws-item">🔗 关联角色 <b>' + s.linked_chars + "</b></span>" +
                (recent ? '<span class="ws-recent">最近编辑：' + recent + "</span>" : "");
            box.classList.remove("hidden");
            // 最近编辑点击 → 定位条目
            $$(".ws-recent-link", box).forEach(a => a.onclick = (e) => {
                e.preventDefault();
                const card = $('.world-card[data-wid="' + a.dataset.wid + '"]', listEl);
                if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
                else location.hash = "#w" + a.dataset.wid;
            });
        } catch (_) { /* 统计失败不阻塞主流程 */ }
    }

    /** 分类导航（chips：全部 / 各分类 / 未分类），点击过滤 renderList */
    function renderCatBar(list) {
        const bar = $("#world-catbar");
        if (!bar) return;
        const cats = [...new Set((list || []).map(e => (e.category || "").trim()).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, "zh-CN"));
        const hasUncat = (list || []).some(e => !(e.category || "").trim());
        const btn = (val, label) =>
            '<button type="button" class="wc-grpchip' + (curCategory === val ? " on" : "") + '" data-c="' + escapeHtml(val) + '">' + escapeHtml(label) + "</button>";
        bar.innerHTML = '<span class="wc-grp-label">🗂 分类</span>' +
            btn("", "全部") +
            cats.map(c => btn(c, c)).join("") +
            (hasUncat ? btn("__none__", "未分类") : "");
        $$(".wc-grpchip", bar).forEach(chip => chip.onclick = () => {
            curCategory = chip.dataset.c;
            renderCatBar(list);
            // 走 loadWorld 统一入口：后端同时按 search+category 过滤，
            // 修复原先 applyFilters 忽略搜索关键词导致「搜索 + 分类」无法组合的缺陷
            loadWorld(searchEl.value.trim());
        });
    }

    /** 排序（前端完成；默认保持后端手动序：置顶优先 → sort_order → id） */
    function sortList(list) {
        if (!curSort) return list;
        const pinned = (e) => (e.pinned ? 0 : 1);   // 置顶条目始终靠前
        const copy = [...list];
        if (curSort === "title") {
            copy.sort((a, b) => pinned(a) - pinned(b) ||
                (a.title || "").localeCompare(b.title || "", "zh-CN"));
        } else if (curSort === "updated") {
            copy.sort((a, b) => pinned(a) - pinned(b) ||
                (b.updated_at || "").localeCompare(a.updated_at || ""));
        }
        return copy;
    }

    /** 编辑模式条目拖拽排序：保存到 /api/world/reorder
        （顺序未变化——原位放下/拖拽取消——不发请求也不提示成功） */
    function bindEntryDrag(container) {
        if (!window.EDIT_MODE) return;
        let src = null;
        let beforeIds = [];
        container.addEventListener("dragstart", (e) => {
            const card = e.target.closest(".world-card");
            if (!card) return;
            src = card;
            beforeIds = $$(".world-card", container).map(c => +c.dataset.wid);
            card.classList.add("dragging");
            e.dataTransfer.effectAllowed = "move";
        });
        container.addEventListener("dragover", (e) => {
            e.preventDefault();
            if (!src) return;
            const over = e.target.closest(".world-card");
            if (!over || over === src) return;
            const rect = over.getBoundingClientRect();
            container.insertBefore(src, (e.clientY - rect.top) < rect.height / 2 ? over : over.nextSibling);
        });
        container.addEventListener("dragend", async () => {
            if (!src) return;
            src.classList.remove("dragging");
            src = null;
            const ids = $$(".world-card", container).map(c => +c.dataset.wid);
            const unchanged = beforeIds.length === ids.length && beforeIds.every((v, i) => v === ids[i]);
            beforeIds = [];
            if (unchanged) return;   // 未发生有效排序：不保存、不提示
            try {
                await api("/api/world/reorder", { method: "PUT", body: { ids } });
                toast("条目顺序已保存", "ok");
            } catch (e) { toast(e.message, "error"); }
        });
    }

    /** [[ ]] 双链点击委托：跳转到同页条目；未收录条目 → 明确提示后按名称搜索 */
    function bindWikiLinks(root) {
        root.addEventListener("click", (e) => {
            const link = e.target.closest(".wiki-link");
            if (!link) return;
            const t = decodeTipText(link.dataset.wtitle);
            const hit = allEntries.find(x => (x.title || "").trim() === t.trim());
            if (hit) {
                const card = $('.world-card[data-wid="' + hit.id + '"]', listEl);
                if (card) { card.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
            }
            toast("「" + t + "」未收录——已按名称搜索；如为笔误请编辑正文修改该引用", "warn");
            searchEl.value = t;
            loadWorld(t);
        });
    }

    /** 还原 renderRich 写入 dataset 时经过 escapeHtml 的文本（比较需原始字符） */
    function decodeTipText(s) {
        const d = document.createElement("textarea");
        d.innerHTML = s == null ? "" : String(s);
        return d.value;
    }

    /** 已收录条目标题集合（O(1) 断链判定；随全量加载重建，搜索态保留全量缓存不受影响） */
    let wikiTitleSet = new Set();
    function rebuildWikiTitleSet() {
        wikiTitleSet = new Set(allEntries.map(x => (x.title || "").trim()));
    }

    /** 给容器内的 [[双链]] 标记未收录断链：红色点线 + 悬浮说明（性能：O(链接数)，集合查询 O(1)） */
    function markWikiBroken(root) {
        if (!root) return;
        $$(".wiki-link", root).forEach(el => {
            const t = decodeTipText(el.dataset.wtitle).trim();
            const hit = wikiTitleSet.has(t);
            el.classList.toggle("wiki-broken", !hit);
            el.title = hit ? "跳转到世界观条目「" + t + "」"
                           : "「" + t + "」未收录——点击按名称搜索；如为笔误，请编辑正文修改该引用";
        });
    }

    /** 汇总正文中未收录的 [[引用]] 名称（去重、保序；extraTitles 视为已收录，如刚保存的自身标题） */
    function brokenWikiTitles(content, extraTitles) {
        const matches = (content || "").match(/\[\[([^\[\]\n]{1,60})\]\]/g) || [];
        const names = [...new Set(matches.map(m => m.slice(2, -2).trim()))].filter(Boolean);
        const known = new Set(wikiTitleSet);
        (extraTitles || []).forEach(t => { if (t) known.add(String(t).trim()); });
        return names.filter(n => !known.has(n));
    }

    /* ---------------- 列表渲染 ---------------- */
    function renderList(list, searching) {
        countEl.textContent = "共 " + (list ? list.length : 0) + " 条";
        listEl.innerHTML = "";
        listEl.classList.toggle("edit-draggable", !!window.EDIT_MODE);

        // 空状态：区分「搜索无结果」与「完全为空」
        if (!list || !list.length) {
            lastListIds = [];   // 空态清空导航序
            const tip = document.createElement("div");
            tip.className = "empty-tip";
            if (searching) {
                tip.innerHTML = '<div class="empty-icon">🔍</div>' +
                    '<div class="empty-main">未找到匹配的资料</div>' +
                    '<div class="empty-sub">换个关键词试试吧</div>';
            } else {
                tip.innerHTML = '<div class="empty-icon">📚</div>' +
                    '<div class="empty-main">暂无世界观资料</div>' +
                    '<div class="empty-sub">' +
                    (window.EDIT_MODE ? '点击右上角「＋ 新建资料条目」开始编写设定集' : '切换编辑模式后可在此添加资料') +
                    "</div>";
            }
            listEl.appendChild(tip);
            return;
        }

        lastListIds = list.map(e => e.id);   // 记录当前可见顺序（阅读态 ←/→ 导航口径）
        // fail-soft 防御：单卡渲染异常只跳过该条（控制台留痕），不吞掉整个列表尾部
        list.forEach(entry => {
            try {
                listEl.appendChild(buildCard(entry));
            } catch (err) {
                console.error("世界观卡片渲染失败 (id=" + entry.id + "):", err);
            }
        });

        // 正文折叠初始化必须在挂载后统一执行：未入文档的元素没有布局盒（scrollHeight 恒 0），
        // buildCard 内调用会永不折叠。折叠态按条目记忆恢复（用户展开过的条目重渲染后保持展开）
        $$(".world-content", listEl).forEach(el => {
            const card = el.closest(".world-card");
            const expanded = !!(card && foldState.get(+card.dataset.wid) === true);
            initWorldFold(el, expanded);
        });

        // 批量模式：重渲染后恢复勾选态（列表重建不丢失已选）
        listEl.classList.toggle("batch-mode", batch.on);
        if (batch.on) {
            $$(".world-card", listEl).forEach(cd => {
                const on = batch.sel.has(+cd.dataset.wid);
                cd.classList.toggle("selected-card", on);
                const cb = $(".wb-check", cd);
                if (cb) cb.checked = on;
            });
        }
    }

    /* ---------------- 正文折叠（world 卡片专用） ----------------
       初始收起为 3 行（按行高实测换算），底部「展开 / 折叠」按钮带平滑 max-height 过渡。
       与 common.js foldLong（430px 阈值、无动画、6 页共用的签名不可动）刻意分离；
       折叠态按条目 id 记入 foldState（搜索/切分类/保存刷新重渲染后不丢）；
       打印时强制展开防止丢内容（见 style.css @media print）。 */
    const WFOLD_LINES = 3;   // 收起态可见行数

    /** 应用折叠/展开状态；animate=true 时走 max-height 过渡（固定起点高度保证动画平滑） */
    function wfoldApply(contentEl, btn, collapsedH, folded, animate) {
        contentEl.classList.toggle("wfold-folded", folded);
        btn.textContent = folded ? "展开" : "折叠";
        if (!animate) {
            contentEl.style.transition = "none";
            contentEl.style.maxHeight = folded ? collapsedH + "px" : "";
            void contentEl.offsetHeight;   // 强制 reflow，恢复 transition 后不影响后续动画
            contentEl.style.transition = "";
            return;
        }
        if (folded) {
            contentEl.style.maxHeight = contentEl.offsetHeight + "px";   // 收起：从当前实际高度过渡
            void contentEl.offsetHeight;
            contentEl.style.maxHeight = collapsedH + "px";
        } else {
            contentEl.style.maxHeight = collapsedH + "px";               // 展开：从 3 行过渡到完整高度
            void contentEl.offsetHeight;
            contentEl.style.maxHeight = contentEl.scrollHeight + "px";
        }
    }

    /** 为正文启用折叠控件（短文不调用，按钮保持隐藏不占位） */
    function wfoldEnable(contentEl, btn, collapsedH, folded) {
        contentEl.classList.add("wfold-collapsible");
        btn.style.display = "";
        wfoldApply(contentEl, btn, collapsedH, folded, false);
    }

    /** 正文折叠初始化（仅挂载后调用）：超过 3 行的正文收起为 3 行并显示「展开」按钮 */
    function initWorldFold(contentEl, expanded) {
        if (!contentEl || contentEl.dataset.wfoldInit) return;
        contentEl.dataset.wfoldInit = "1";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-outline btn-xs wfold-toggle";
        btn.style.display = "none";
        contentEl.insertAdjacentElement("afterend", btn);
        const cs = getComputedStyle(contentEl);
        const lineH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.9 || 24;
        const collapsedH = Math.round(lineH * WFOLD_LINES);
        const needFold = () => contentEl.scrollHeight > collapsedH + 4;
        const wid = contentEl.closest(".world-card")?.dataset.wid || "";

        btn.onclick = () => {
            const toFolded = !contentEl.classList.contains("wfold-folded");
            wfoldApply(contentEl, btn, collapsedH, toFolded, true);
            if (wid) {
                foldState.set(+wid, !toFolded);   // 记录期望态：true=展开
                saveFoldState();
            }
        };
        // 展开动画结束即解除高度限制：防图片懒加载增高被截 / 阴影等溢出装饰被裁
        contentEl.addEventListener("transitionend", (e) => {
            if (e.propertyName === "max-height" && !contentEl.classList.contains("wfold-folded")) {
                contentEl.style.maxHeight = "";
            }
        });
        // 正文插图懒加载完成后高度会增长：折叠态不受影响；未启用折叠的短文需重检一次
        contentEl.addEventListener("load", () => {
            if (contentEl.classList.contains("wfold-folded") ||
                contentEl.classList.contains("wfold-collapsible")) return;
            if (needFold()) wfoldEnable(contentEl, btn, collapsedH, !expanded);
        }, true);

        if (needFold()) wfoldEnable(contentEl, btn, collapsedH, !expanded);
    }

    /* ---------------- 单条卡片渲染 ---------------- */
    /** 条目图集视图：多图集表优先；无图集但旧版平铺 images 有值时降级合成只读图集
        （P1-3：仅供展示，任何路径都不会回写数据库；images 语义见 routes/world.py PUT） */
    function entryAlbums(entry) {
        if (entry.albums && entry.albums.length) return entry.albums;
        const legacy = Array.isArray(entry.images) ? entry.images.filter(Boolean) : [];
        if (!legacy.length) return [];
        return [{ id: -1, name: "旧版配图", note: "", cover: legacy[0],
                  images: legacy.map(p => ({ path: p, caption: "" })) }];
    }

    function buildCard(entry) {
        const card = document.createElement("div");
        card.className = "world-card paper";

        const titleText = entry.title || "未命名资料";
        const metaText = "创建于 " + (entry.created_at || "—") +
            " · 更新于 " + (entry.updated_at || "—");
        const pinHtml = entry.pinned ? '<span class="st-badge st-unknown">置顶</span>' : "";

        const hasContent = !!(entry.content && String(entry.content).trim());
        const hasImgs = entryAlbums(entry).some(a => (a.images || []).length);
        const hasChars = !!(entry.chars && entry.chars.length);
        const cat = (entry.category || "").trim();

        // 分类徽标
        const catHtml = cat ? '<span class="world-cat-badge">🗂 ' + escapeHtml(cat) + "</span>" : "";

        // 正文区 / 图集区占位（内容为空时不渲染，避免多余空隙）
        const contentHtml = hasContent ? '<div class="rich-text world-content"></div>' : "";
        const imgsHtml = hasImgs ? '<div class="world-albums"></div>' : "";

        // 本条提及的角色（从正文 @名字 解析，与绑定关系互补）
        const mentioned = [...new Set((entry.content || "").match(/@([^\s@\[\]<>,，。；;！!？?、\n]+)/g) || [])]
            .map(m => m.slice(1)).filter(n => window.CHARACTER_MAP && window.CHARACTER_MAP[n] != null);
        const mentionHtml = mentioned.length
            ? '<div class="world-mention-row"><span class="world-chars-label">💬 正文提及</span>' +
              mentioned.map(n => '<a class="wchar-chip" href="/?open=' + window.CHARACTER_MAP[n] + '">' +
                  '<span class="wchar-ph">@</span><span class="wchar-name">' + escapeHtml(n) + "</span></a>").join("") + "</div>"
            : "";

        // 被引用于（W-O1：由 /api/world/refs-overview 端点驱动，取代客户端 O(n²) 扫描）
        const backlinks = ((refsOverview[entry.id] || {}).backrefs || []);
        const backlinkHtml = backlinks.length
            ? '<div class="world-mention-row"><span class="world-chars-label">↩ 被引用于</span>' +
              backlinks.map(x => '<button type="button" class="wchar-chip" data-goto="' + x.id + '">' +
                  '<span class="wchar-ph">📖</span><span class="wchar-name">' + escapeHtml(x.title || "未命名资料") + "</span></button>").join("") + "</div>"
            : "";
        // 关联角色行：头像缩略图 + 姓名徽标，点击跳转首页打开对应档案抽屉。
        // 超过 CHARS_COLLAPSE_N 个时默认折叠（限高 + 底部渐隐），点「展开全部」查看完整列表；
        // 页面内展开态记录于 expandedChars，重渲染不丢失；chips 跳转链接不受影响
        const nChars = (entry.chars || []).length;
        const charsFolded = nChars > CHARS_COLLAPSE_N && !expandedChars.has(entry.id);
        const chipsInner = (entry.chars || []).map(c =>
                  '<a class="wchar-chip" href="/?open=' + c.id + '" title="打开「' + escapeHtml(c.name || "") + '」的角色档案">' +
                  (c.cover
                      ? '<img src="' + imgUrl(c.cover) + '" loading="lazy" decoding="async" onerror="imgErr(this)" alt="">'
                      : '<span class="wchar-ph">' + escapeHtml((c.name || "?")[0]) + "</span>") +
                  '<span class="wchar-name">' + escapeHtml(c.name || "未命名") + "</span></a>"
              ).join("");
        const charsToggleHtml = nChars > CHARS_COLLAPSE_N
            ? '<button type="button" class="w-chars-toggle" data-folded="' + (charsFolded ? 1 : 0) + '">' +
              (charsFolded ? '展开全部 ' + nChars + ' 个 ▾' : '收起 ▴') + '</button>'
            : '';
        const charsHtml = hasChars
            ? '<div class="world-chars-row"><span class="world-chars-label">🔗 关联角色<span class="text-xs text-muted">' + nChars + '</span></span>' +
              '<div class="world-chips-wrap' + (charsFolded ? ' folded' : '') + '">' + chipsInner + '</div>' +
              charsToggleHtml + '</div>'
            : "";
        // 标题行：阅读全文（P1-1 完整阅读态入口）+ 展开/收起按钮
        const toggleHtml = (hasContent || hasImgs)
            ? '<button type="button" class="btn btn-gold btn-xs reader-btn" title="进入单条目完整阅读态：正文 100% 渲染、图集全展开、标注完整">📖 阅读全文</button>' +
              '<button type="button" class="btn btn-outline btn-xs world-toggle" style="margin-left:auto">收起</button>'
            : "";

        // 卡片内部分区分隔（--line 虚线）：摘要区 / 图集区 / 关联区（正文提及·被引用于·关联角色·故事合集）。
        // 分区按存在与否条件插入，空区不产生孤立分割线；关联区整体包裹便于统一分隔
        const SEC_DIV = '<div class="world-sec-div"></div>';
        const assocHtml = SEC_DIV + '<div class="world-assoc">' +
            mentionHtml + backlinkHtml + charsHtml +
            '<div class="world-col-sec"></div></div>';

        card.innerHTML =
            '<input type="checkbox" class="wb-check" title="选中该条目（批量操作）">' +
            '<div class="world-title-row">' +
                '<span class="drag-handle" data-edit-only title="拖拽调整条目顺序（松手即自动保存）" aria-hidden="true">⠿</span>' +
                '<span class="world-title">' + escapeHtml(titleText) + "</span>" +
                catHtml +
                '<span class="world-meta">' + escapeHtml(metaText) + "</span>" +
                pinHtml +
                toggleHtml +
            "</div>" +
            '<div class="world-body">' +
                contentHtml +
                (imgsHtml ? SEC_DIV + imgsHtml : "") +
                assocHtml +
                '<div class="flex" style="gap:8px;justify-content:flex-end;margin-top:12px">' +
                    '<button type="button" class="btn btn-outline btn-xs card-btn inline-flex-item" title="生成世界观卡片预览图，可下载 PNG">🖼 卡片预览</button>' +
                    '<button type="button" class="btn btn-outline btn-xs exp-btn inline-flex-item" title="导出 PDF / 长图（与角色档案导出同构）">🖨 导出</button>' +
                    '<button type="button" class="btn btn-outline btn-xs edit-btn inline-flex-item" data-edit-only>编辑</button>' +
                    '<button type="button" class="btn btn-outline btn-xs del-btn inline-flex-item" data-edit-only>删除</button>' +
                "</div>" +
            "</div>";

        // 关联的故事合集栏目：默认折叠，点击懒加载（再次点击收起）
        card.dataset.wid = entry.id;
        card.draggable = !!window.EDIT_MODE;   // 编辑模式拖拽排序
        // 批量模式复选框：change 事件同步选择集（批量模式下的卡片点击选择由列表级捕获委托处理）
        const wbCb = $(".wb-check", card);
        if (wbCb) wbCb.addEventListener("change", () => {
            if (!batch.on) { wbCb.checked = false; return; }
            setBatchSel(entry.id, wbCb.checked, card);
        });
        bindWorldCollections($(".world-col-sec", card), entry);

        // 正文：富文本渲染（含 [[ ]] 双链）+ 全局剧透状态 + 未收录断链标记
        // （长文折叠统一在 renderList 挂载后执行——未入文档无布局盒，此处调用 scrollHeight 恒 0）
        const contentEl = $(".world-content", card);
        if (contentEl) {
            contentEl.innerHTML = renderRich(entry.content);
            applySpoilerState(contentEl);
            markWikiBroken(contentEl);
        }

        // 图集分组渲染：图集名 + 图集说明 + 缩略格（完整画面呈现）+ 完整标注，点击灯箱（跨图集连续导航）
        const albumsEl = $(".world-albums", card);
        if (albumsEl) {
            const albums = entryAlbums(entry);   // 多图集优先；无图集但旧 images 有值时降级合成只读图集
            const flat = [];
            albums.forEach(a => (a.images || []).forEach(im => flat.push({
                path: im.path, caption: im.caption || "", album: a.name,
            })));
            let flatIdx = 0;
            albums.forEach(a => {
                const sec = document.createElement("div");
                sec.className = "world-album-block";
                sec.innerHTML =
                    '<div class="world-album-name">🖼 ' + escapeHtml(a.name || "未命名图集") +
                    '<span class="text-xs text-muted">' + (a.images || []).length + ' 张</span></div>' +
                    (a.note ? '<div class="world-album-note"></div>' : "") +
                    '<div class="world-album-thumbs"></div>';
                // 图集说明：完整渲染（≤500 字），空则不渲染节点避免空行
                if (a.note) {
                    const noteEl = $(".world-album-note", sec);
                    noteEl.innerHTML = renderRich(a.note);
                    applySpoilerState(noteEl);
                }
                const thumbs = $(".world-album-thumbs", sec);
                (a.images || []).forEach(im => {
                    const idx = flatIdx++;
                    const itemEl = document.createElement("figure");
                    itemEl.className = "w-alb-item";
                    const img = document.createElement("img");
                    img.src = imgUrl(im.path);
                    img.loading = "lazy";
                    img.decoding = "async";
                    img.onerror = () => imgErr(img);
                    img.title = a.name || "查看大图";
                    img.addEventListener("click", () =>
                        openViewer(flat.map(x => x.path), idx, flat.map(x => x.caption || "")));
                    // 失败叠加「图片缺失」角标（不改 imgErr 全局行为，仅在本卡片作用域标记）
                    img.addEventListener("error", () => itemEl.classList.add("img-missing"));
                    itemEl.appendChild(img);
                    // 图片标注：完整富文本渲染（不截断）；过长时收起为 3 行，点击展开/收起
                    if (im.caption) {
                        const capEl = document.createElement("figcaption");
                        capEl.className = "w-alb-cap" + (im.caption.length > 60 ? " clamped" : "");
                        capEl.innerHTML = renderRich(im.caption);
                        applySpoilerState(capEl);
                        if (im.caption.length > 60) {
                            capEl.title = "点击展开 / 收起标注";
                            capEl.addEventListener("click", () => capEl.classList.toggle("clamped"));
                        }
                        itemEl.appendChild(capEl);
                    }
                    thumbs.appendChild(itemEl);
                });
                albumsEl.appendChild(sec);
            });
        }

        // 提及 / 被引用 chips：点击跳转
        $$(".world-mention-row [data-goto]", card).forEach(b => b.onclick = () => {
            const t = $('.world-card[data-wid="' + b.dataset.goto + '"]', listEl);
            if (t) t.scrollIntoView({ behavior: "smooth", block: "center" });
        });



        // 标题行展开 / 收起整个卡片主体（收起状态持久化：跨页面导航/刷新后保持）
        const toggleBtn = $(".world-toggle", card);
        const bodyEl = $(".world-body", card);
        if (toggleBtn && bodyEl) {
            const applyBodyFold = (collapsed) => {
                bodyEl.classList.toggle("hidden", collapsed);
                toggleBtn.textContent = collapsed ? "展开" : "收起";
            };
            applyBodyFold(bodyFold.get(entry.id) === true);   // 恢复持久化状态
            toggleBtn.onclick = () => {
                const collapsed = bodyEl.classList.toggle("hidden");
                toggleBtn.textContent = collapsed ? "展开" : "收起";
                bodyFold.set(entry.id, collapsed);
                saveBodyFold();
                // 主体收起期间挂载的正文拿不到布局盒（scrollHeight=0），折叠初始化被跳过：
                // 展开时清除初始化标记并补跑一次（initWorldFold 自身幂等，需先移除旧按钮）
                if (!collapsed) {
                    const cEl = $(".world-content", bodyEl);
                    if (cEl) {
                        delete cEl.dataset.wfoldInit;
                        const oldBtn = $(".wfold-toggle", bodyEl);
                        if (oldBtn) oldBtn.remove();
                        initWorldFold(cEl, foldState.get(entry.id) === true);
                    }
                }
            };
        }

        // 关联角色折叠/展开切换（纯 DOM 切换，不整卡重渲染；chips 跳转不受影响）
        const charsToggleBtn = $(".w-chars-toggle", card);
        if (charsToggleBtn) {
            charsToggleBtn.onclick = () => {
                const wrap = $(".world-chips-wrap", card);
                const folded = wrap.classList.toggle("folded");
                charsToggleBtn.dataset.folded = folded ? 1 : 0;
                charsToggleBtn.textContent = folded ? "展开全部 " + nChars + " 个 ▾" : "收起 ▴";
                if (folded) expandedChars.delete(entry.id);
                else expandedChars.add(entry.id);
            };
        }

        // 阅读全文：进入单条目完整阅读态（P1-1）
        // 空条目（无正文且无图）不渲染该按钮（见上方 toggleHtml 条件），必须做空值保护，
        // 否则 TypeError 会中断 buildCard → renderList 的 forEach 循环，后续条目全部消失
        const readerBtn = $(".reader-btn", card);
        if (readerBtn) readerBtn.onclick = () => openReader(entry.id);

        // 编辑 / 删除 / 卡片预览
        $(".edit-btn", card).onclick = () => handleEdit(entry);
        $(".del-btn", card).onclick = () => handleDelete(entry);
        $(".card-btn", card).onclick = () => openWorldCardPreview(entry);
        $(".exp-btn", card).onclick = () => openWorldExport(entry);

        return card;
    }

    /* ---------------- 关联的故事合集（默认折叠，点击懒加载） ---------------- */
    function bindWorldCollections(sec, entry) {
        if (!sec) return;
        let open = false;
        let list = [];
        const MAX = 5;
        const item = c =>
            '<div class="col-link-item" data-col="' + c.id + '" title="点击打开该合集">📖 ' +
            escapeHtml(c.name || "未命名合集") +
            '<span class="col-link-count">' + (c.chapter_count || 0) + " 章</span></div>";

        sec.innerHTML =
            '<button type="button" class="btn btn-outline btn-xs world-col-tg">📖 关联的故事合集 ▾</button>' +
            '<div class="world-col-body hidden"></div>';
        const tg = $(".world-col-tg", sec);
        const body = $(".world-col-body", sec);

        function renderBody() {
            if (!list.length) {
                body.innerHTML = '<div class="text-xs text-muted" style="padding:6px 0">暂无关联的故事合集</div>';
                return;
            }
            body.innerHTML = list.slice(0, MAX).map(item).join("") +
                (list.length > MAX
                    ? '<div class="col-link-more hidden">' + list.slice(MAX).map(item).join("") + "</div>" +
                      '<button type="button" class="btn btn-outline btn-xs col-link-toggle" style="margin-top:6px">还剩 ' +
                      (list.length - MAX) + " 个 ▾（共 " + list.length + "）</button>"
                    : "");
            $$("[data-col]", body).forEach(el => {
                el.onclick = () => { location.href = "/collections/" + encodeURIComponent(el.dataset.col); };
            });
            const t = $(".col-link-toggle", body);
            if (t) t.onclick = () => {
                const more = $(".col-link-more", body);
                const moreOpen = more.classList.toggle("hidden");
                t.textContent = moreOpen ? "收起 ▴" : "还剩 " + (list.length - MAX) + " 个 ▾（共 " + list.length + "）";
            };
        }

        tg.onclick = async () => {
            if (open) {
                open = false;
                body.classList.add("hidden");
            } else {
                // 每次展开都重新拉取：绑定关系可能在编辑弹窗/合集页随时变化，保证展示实时一致
                open = true;
                body.classList.remove("hidden");
                body.innerHTML = '<div class="loading-tip" style="padding:12px">正在检索关联合集…</div>';
                try {
                    list = await api("/api/world/" + entry.id + "/collections");
                } catch (e) {
                    list = [];
                    body.innerHTML = '<div class="text-xs text-muted" style="padding:6px 0">关联合集加载失败</div>';
                }
                renderBody();
            }
            tg.textContent = "📖 关联的故事合集 " + (open ? "▴" : "▾");
        };
    }

    /* ---------------- 全屏图片预览（viewer，P1-2 增强：关闭/1:1/下载原图） ---------------- */
    function openViewer(images, idx, captions) {
        if (!images || !images.length) return;
        let cur = idx;

        const mask = document.createElement("div");
        mask.className = "viewer-mask";
        const img = document.createElement("img");
        const cap = document.createElement("div");
        cap.className = "viewer-caption";
        // 右上角关闭按钮（P1-2：补齐显式关闭入口，Esc 与点遮罩关闭保留）
        const closeBtn = document.createElement("button");
        closeBtn.className = "viewer-close";
        closeBtn.textContent = "✕";
        closeBtn.title = "关闭（Esc）";
        closeBtn.addEventListener("click", close);
        mask.appendChild(img);
        mask.appendChild(cap);
        mask.appendChild(closeBtn);
        document.body.appendChild(mask);
        // 灯箱挂 body，不在 listEl 的 [[双链]] 委托范围内 → 标注容器单独绑定一次（@提及
        // 由 common.js document 级委托覆盖，不重复绑定）
        bindWikiLinks(cap);

        function show(i) {
            cur = (i + images.length) % images.length;
            img.src = imgUrl(images[cur]);
            img.onerror = () => imgErr(img);
            // 页码 + 富文本标注（renderRich 内部已 escapeHtml；剧透随全局开关遮挡；
            // [[双链]] 由上方一次性委托处理，切页无需重绑）
            const c = (captions && captions[cur]) || "";
            cap.innerHTML = (cur + 1) + " / " + images.length +
                (c ? '<span class="viewer-cap-text">' + renderRich(c) + "</span>" : "");
            applySpoilerState(cap);
            dlBtn.href = imgUrl(images[cur]);
            dlBtn.setAttribute("download", (images[cur] || "").split("/").pop() || "image.png");
            // 重启淡入动画
            img.classList.remove("img-fade");
            void img.offsetWidth;
            img.classList.add("img-fade");
        }

        function close() {
            document.removeEventListener("keydown", onKey);
            mask.remove();
        }

        function onKey(e) {
            // keydown 优先级：modal > 灯箱 —— modal 打开时按键归 common.js 的 modal 处理，
            // 灯箱不响应，避免一次 Esc 连关两层
            if ($(".modal-mask")) return;
            if (e.key === "Escape") close();
            else if (e.key === "ArrowRight") show(cur + 1);
            else if (e.key === "ArrowLeft") show(cur - 1);
        }

        // 适应窗口 / 1:1 切换 + 原图下载（左下角功能条，触控区 ≥40px）
        const funcs = document.createElement("div");
        funcs.className = "viewer-funcs";
        const fitBtn = document.createElement("button");
        fitBtn.type = "button";
        fitBtn.className = "viewer-func";
        fitBtn.textContent = "1:1";
        fitBtn.title = "切换原始尺寸 / 适应窗口";
        fitBtn.addEventListener("click", () => {
            const one = mask.classList.toggle("one-to-one");
            fitBtn.textContent = one ? "适应窗口" : "1:1";
        });
        const dlBtn = document.createElement("a");
        dlBtn.className = "viewer-func";
        dlBtn.textContent = "⬇ 原图";
        dlBtn.title = "下载原图";
        funcs.appendChild(fitBtn);
        funcs.appendChild(dlBtn);
        mask.appendChild(funcs);

        // 点击遮罩（非图片/标注/功能条）关闭
        mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
        document.addEventListener("keydown", onKey);
        show(idx);
    }

    /* ---------------- P1-1 单条目完整阅读态（UI 态，非新路由） ----------------
       正文 100% 渲染永不折叠 / 图集全展开标注完整 / 条目级剧透展开 / URL 同步 #w<id>。
       keydown 优先级：modal > 灯箱 > 阅读态（各层互斥守卫，禁止一次按键连关两层）。 */
    let readerEl = null;       // 阅读态根容器（body 直挂全屏层）
    let readerWid = null;      // 当前阅读条目 id
    let lastListIds = [];      // 最近一次列表渲染的条目顺序（阅读态 ←/→ 导航用）

    function readerActive() { return !!readerEl; }

    /** 打开单条目完整阅读态（wid 不存在时静默忽略） */
    function openReader(wid) {
        const entry = allEntries.find(x => String(x.id) === String(wid));
        if (!entry) return;
        closeReader(false);                       // 幂等：已在阅读态时切换目标
        readerWid = entry.id;
        const albums = entryAlbums(entry);
        // 条目级剧透开关状态（P1-4：localStorage 按 wid 记忆，刷新保持）
        const spoKey = "world_spoiler_open_" + entry.id;
        let spoOpen = localStorage.getItem(spoKey) === "1";
        const hasSpoiler = (entry.content || "").includes("[spoiler]") ||
            albums.some(a => (a.images || []).some(im => (im.caption || "").includes("[spoiler]")));

        const el = document.createElement("div");
        el.className = "world-reader";
        el.innerHTML =
            '<div class="world-reader-inner">' +
                '<div class="world-reader-top">' +
                    '<button type="button" class="btn btn-outline btn-sm wr-close">↩ 返回列表</button>' +
                    '<span class="text-xs text-muted wr-hint">Esc 返回列表 · ← / → 上一条 / 下一条</span>' +
                    (hasSpoiler ? '<button type="button" class="btn btn-outline btn-sm wr-spo-btn"></button>' : "") +
                "</div>" +
                '<div class="world-reader-head">' +
                    '<h1 class="world-reader-title">' + escapeHtml(entry.title || "未命名资料") + "</h1>" +
                    '<div class="world-reader-sub">' +
                        ((entry.category || "").trim()
                            ? '<span class="world-cat-badge">🗂 ' + escapeHtml((entry.category || "").trim()) + "</span>" : "") +
                        (entry.pinned ? '<span class="st-badge st-unknown">置顶</span>' : "") +
                        '<span class="text-xs text-muted">创建于 ' + escapeHtml(entry.created_at || "—") +
                        " · 更新于 " + escapeHtml(entry.updated_at || "—") + "</span>" +
                    "</div>" +
                "</div>" +
                '<div class="rich-text world-reader-content"></div>' +
                '<div class="world-reader-albums"></div>' +
                '<div class="world-reader-refs"></div>' +
                '<div class="world-col-sec"></div>' +
            "</div>";
        document.body.appendChild(el);
        document.body.classList.add("reader-open");
        readerEl = el;
        el.addEventListener("click", (e) => {
            if (e.target === el) closeReader();   // 点空白遮罩返回
        });
        $(".wr-close", el).onclick = () => closeReader();

        // 条目级剧透开关（纯 CSS 容器方案：容器加 .world-spoiler-open，不碰 spoiler 元素类名，
        // 与全局 applySpoilerState 的 classList.toggle 互不干扰）
        const spoBtn = $(".wr-spo-btn", el);
        if (spoBtn) {
            const syncSpo = () => {
                spoBtn.textContent = spoOpen ? "🙈 收起本条剧透" : "👁 展开本条全部剧透";
                el.classList.toggle("world-spoiler-open", spoOpen);
            };
            spoBtn.onclick = () => {
                spoOpen = !spoOpen;
                try { localStorage.setItem(spoKey, spoOpen ? "1" : "0"); } catch (_) { /* 隐私模式忽略 */ }
                syncSpo();
            };
            syncSpo();
        }

        // 正文：100% 渲染、永不折叠；[[双链]] 在阅读态容器内单独绑定（挂 body 不在 listEl 委托范围）
        const cEl = $(".world-reader-content", el);
        cEl.innerHTML = (entry.content && String(entry.content).trim())
            ? renderRich(entry.content)
            : '<span class="text-muted">（本条目暂无正文内容）</span>';
        applySpoilerState(cEl);
        markWikiBroken(cEl);
        bindWikiLinks(cEl);

        // 图集：全展开 + 完整标注（阅读态不截断），跨图集连续灯箱导航
        const albBox = $(".world-reader-albums", el);
        const flat = [];
        albums.forEach(a => (a.images || []).forEach(im => flat.push({ path: im.path, caption: im.caption || "" })));
        albums.forEach(a => {
            const sec = document.createElement("div");
            sec.className = "world-album-block reader-alb";
            sec.innerHTML =
                '<div class="world-album-name">🖼 ' + escapeHtml(a.name || "未命名图集") +
                '<span class="text-xs text-muted">' + (a.images || []).length + ' 张</span></div>' +
                (a.note ? '<div class="world-album-note"></div>' : "") +
                '<div class="w-reader-thumbs"></div>';
            if (a.note) {
                const noteEl = $(".world-album-note", sec);
                noteEl.innerHTML = renderRich(a.note);
                applySpoilerState(noteEl);
            }
            const thumbs = $(".w-reader-thumbs", sec);
            (a.images || []).forEach(im => {
                const gi = flat.findIndex(x => x.path === im.path && x.caption === (im.caption || ""));
                const fig = document.createElement("figure");
                fig.className = "w-alb-item";
                const img = document.createElement("img");
                img.src = imgUrl(im.path);
                img.loading = "lazy";
                img.onerror = () => imgErr(img);
                img.addEventListener("error", () => fig.classList.add("img-missing"));
                img.addEventListener("click", () =>
                    openViewer(flat.map(x => x.path), Math.max(0, gi), flat.map(x => x.caption || "")));
                fig.appendChild(img);
                if (im.caption) {
                    const capEl = document.createElement("figcaption");
                    capEl.className = "w-alb-cap";
                    capEl.innerHTML = renderRich(im.caption);
                    applySpoilerState(capEl);
                    fig.appendChild(capEl);
                }
                thumbs.appendChild(fig);
            });
            albBox.appendChild(sec);
        });

        // 关联信息（P1-5：与列表卡同款 chips 观感）：正文提及 / 被引用于 / 关联角色
        const mentioned = [...new Set((entry.content || "").match(/@([^\s@\[\]<>,，。；;！!？?、\n]+)/g) || [])]
            .map(m => m.slice(1)).filter(n => window.CHARACTER_MAP && window.CHARACTER_MAP[n] != null);
        const backlinks = ((refsOverview[entry.id] || {}).backrefs || []);
        const refsBox = $(".world-reader-refs", el);
        refsBox.innerHTML =
            (mentioned.length
                ? '<div class="world-mention-row"><span class="world-chars-label">💬 正文提及</span>' +
                  mentioned.map(n => '<a class="wchar-chip" href="/?open=' + window.CHARACTER_MAP[n] + '">' +
                      '<span class="wchar-ph">@</span><span class="wchar-name">' + escapeHtml(n) + "</span></a>").join("") + "</div>"
                : "") +
            (backlinks.length
                ? '<div class="world-mention-row"><span class="world-chars-label">↩ 被引用于</span>' +
                  backlinks.map(x => '<button type="button" class="wchar-chip" data-goto="' + x.id + '">' +
                      '<span class="wchar-ph">📖</span><span class="wchar-name">' + escapeHtml(x.title || "未命名资料") + "</span></button>").join("") + "</div>"
                : "") +
            ((entry.chars || []).length
                ? '<div class="world-chars-row"><span class="world-chars-label">🔗 关联角色<span class="text-xs text-muted">' +
                  entry.chars.length + '</span></span><div class="world-chips-wrap">' +
                  entry.chars.map(c =>
                      '<a class="wchar-chip" href="/?open=' + c.id + '" title="打开「' + escapeHtml(c.name || "") + '」的角色档案">' +
                      (c.cover ? '<img src="' + imgUrl(c.cover) + '" onerror="imgErr(this)" alt="">'
                               : '<span class="wchar-ph">' + escapeHtml((c.name || "?")[0]) + "</span>") +
                      '<span class="wchar-name">' + escapeHtml(c.name || "未命名") + "</span></a>").join("") +
                  "</div></div>"
                : "");
        // 阅读态内「被引用于」chip → 直接切换阅读目标（列表被覆盖，scrollIntoView 无意义）
        $$(".world-mention-row [data-goto]", el).forEach(b => {
            b.onclick = () => openReader(+b.dataset.goto);
        });
        // 关联合集懒加载（复用列表卡同一函数，绑定到阅读态容器）
        bindWorldCollections($(".world-col-sec", el), entry);

        // ←/→ 在当前列表顺序内导航（含搜索/分类过滤后的可见集合）
        const nav = (delta) => {
            const ids = lastListIds.length ? lastListIds : [entry.id];
            const i = ids.indexOf(entry.id);
            const next = ids[(i + delta + ids.length) % ids.length];
            if (next !== undefined && String(next) !== String(entry.id)) openReader(next);
        };

        function onKey(e) {
            // 优先级：modal > 灯箱 > 阅读态。上层存在时本层完全不响应，Esc 只关最上层
            if ($(".modal-mask") || $(".viewer-mask")) return;
            if (e.key === "Escape") closeReader();
            else if (e.key === "ArrowRight") nav(1);
            else if (e.key === "ArrowLeft") nav(-1);
        }
        el._onKey = onKey;   // 挂到容器上供 closeReader 精确移除
        document.addEventListener("keydown", onKey);

        // URL 同步：#w<id>（replaceState 不产生历史噪音；分享/刷新直达；?open 深链由 init 清理）
        history.replaceState(null, "", "#w" + entry.id);
    }

    /** 关闭阅读态（幂等；keepHash=false 时同步清掉 #w<id>） */
    function closeReader(updateHash = true) {
        if (!readerEl) return;
        if (readerEl._onKey) document.removeEventListener("keydown", readerEl._onKey);
        readerEl.remove();
        readerEl = null;
        readerWid = null;
        document.body.classList.remove("reader-open");
        if (updateHash && location.hash.indexOf("#w") === 0) {
            history.replaceState(null, "", location.pathname + location.search);
        }
    }

    /* ---------------- 新建 / 编辑弹窗 ----------------
       与「编辑角色档案」弹窗同构：折叠分组（展开态记忆于 localStorage）+ 分组语义标题。
       复用 .edit-grp / .rt-sep / .ch-statusbar 样式，保证两页视觉与交互一致 */
    const WEDIT_GRP_KEY = "oc_wedit_grp";
    function wGrpDet(key, title, summaryExtra, bodyHtml) {
        let s = {};
        try { s = JSON.parse(localStorage.getItem(WEDIT_GRP_KEY)) || {}; } catch (_) {}
        const openAttr = (s[key] === false) ? "" : " open";
        return '<details class="edit-grp" data-grp="' + key + '"' + openAttr + '>' +
            '<summary>' + escapeHtml(title) + (summaryExtra || "") + '<span class="chev">›</span></summary>' +
            '<div class="edit-grp-body">' + bodyHtml + '</div></details>';
    }

    function editorHtml(isEdit) {
        return '<div class="w-ed">' +
            (isEdit
                ? '<div class="flex items-center gap-2 mb-3" style="flex-wrap:wrap">' +
                  '<button type="button" class="btn btn-outline btn-sm" id="w-history" ' +
                  'title="查看每次保存自动留存的版本快照，可对比差异或一键回滚">🕘 历史版本</button>' +
                  '<span class="help-q" title="每次保存都会自动留存一份版本快照，可对比差异或一键回滚">?</span></div>'
                : "") +
            // ① 基本信息：标题 / 分类 / 置顶
            wGrpDet("base", "基本信息", "",
                '<div class="mb-3">' +
                    '<label class="lbl" for="w-title">标题</label>' +
                    '<input id="w-title" class="inp" placeholder="资料标题（可留空，默认「未命名资料」）">' +
                '</div>' +
                '<div class="mb-3">' +
                    '<label class="lbl">分类<span class="help-q" style="margin-left:6px" title="如：地理 / 种族 / 组织 / 事件 / 器物；可自由填写">?</span></label>' +
                    '<input id="w-category" class="inp" list="w-cat-list" maxlength="30" placeholder="未分类">' +
                    '<datalist id="w-cat-list"></datalist>' +
                '</div>' +
                '<div class="flex items-center gap-2">' +
                    '<input type="checkbox" id="w-pin">' +
                    '<label for="w-pin">置顶展示</label>' +
                '</div>') +
            // ② 正文内容（工具条语义分组 + 竖线分隔；底部微数据状态栏）
            wGrpDet("content", "正文内容", "",
                '<div class="rt-toolbar">' +
                    '<button type="button" data-hist="undo" title="撤销上一步输入 / 格式操作（等同 Ctrl+Z）">↶ 撤销</button>' +
                    '<button type="button" data-hist="redo" title="重做被撤销的操作（等同 Ctrl+Y）">↷ 重做</button>' +
                    '<span class="rt-sep" aria-hidden="true"></span>' +
                    '<button type="button" data-fmt="b" title="加粗：选中文字后点击，包裹为 [b]…[/b]"><b>B</b></button>' +
                    '<button type="button" data-fmt="i" title="斜体：选中文字后点击，包裹为 [i]…[/i]"><i>I</i></button>' +
                    '<span class="rt-sep" aria-hidden="true"></span>' +
                    '<button type="button" data-fmt="spoiler" title="剧透标记：包裹 [spoiler]…[/spoiler]，阅读时默认模糊遮挡、点击揭示">剧透</button>' +
                    '<button type="button" data-fmt="wiki" title="条目双链：包裹为 [[条目名]]，关联其他资料条目（保存后可点击跳转）">[[条目]]</button>' +
                    '<span class="rt-sep" aria-hidden="true"></span>' +
                    '<button type="button" data-fmt="color" title="字体颜色：弹出色板（含自定义与取消颜色），应用于选中文字（未选中则作用于光标处）">A</button>' +
                    '<button type="button" data-fmt="size" title="字号大小：弹出档位面板（含恢复默认字号），应用于选中文字（未选中则作用于光标处）">Aa</button>' +
                    '<span class="rt-sep" aria-hidden="true"></span>' +
                    '<button type="button" data-fmt="img" title="插入插图：jpg/png/webp，上传后插入 [img] 标记到光标位置">🖼 插图</button>' +
                    '<input type="file" id="w-img-file" class="hidden" accept=".jpg,.jpeg,.png,.webp" multiple>' +
                    '<span class="rt-sep" aria-hidden="true"></span>' +
                    '<button type="button" data-fmt="clear" title="清除格式：勾选要清除的类型（粗体/斜体/剧透/颜色/字号），可选仅选区或全文；不影响 [img] 插图与 [[条目]] 双链">清除格式…</button>' +
                '</div>' +
                '<textarea id="w-content" class="inp rt-area" rows="10" ' +
                    'placeholder="支持换行分段、[b] 加粗、[i] 斜体、[spoiler] 剧透标记；输入 @ 关联角色、[[ 关联其他条目"></textarea>' +
                '<div id="w-wiki-hint" class="w-wiki-hint hidden"></div>' +
                '<div id="w-preview" class="rt-preview rich-text hidden mt-2"></div>' +
                '<div class="ch-statusbar">' +
                    '<span class="ch-stat-count"><b class="w-word-count">0</b>字</span>' +
                    '<span class="ch-stat">约 <b class="w-read-min">0</b> 分钟读完</span>' +
                    '<span class="ch-stat ch-autosave"><i class="dot" aria-hidden="true"></i><span class="w-as-text">自动保存已开启</span></span>' +
                '</div>') +
            // ③ 图集（立即保存模式）
            wGrpDet("albums", "图集",
                '<span class="help-q" style="margin-left:2px" title="每图集独立管理，图片标注 ≤2000 字（支持加粗/剧透/@提及），立即生效">?</span>',
                '<div id="w-albums" class="world-album-editor"></div>' +
                '<div class="flex items-center gap-2 mt-2">' +
                    '<button type="button" id="w-alb-add" class="btn btn-outline btn-sm">＋ 新建图集</button>' +
                    '<button type="button" id="w-alb-upload" class="btn btn-outline btn-sm">⬆ 上传图片到选中图集</button>' +
                    '<input type="file" id="w-alb-file" accept="image/*" multiple class="hidden">' +
                '</div>') +
            // ④ 关联角色
            wGrpDet("chars", "关联角色",
                '<span class="help-q" style="margin-left:2px" title="勾选与该条世界观设定相关的角色（多选）；关联后角色档案详情页与首页卡片也会展示本资料。支持搜索与按故事分组筛选">?</span>',
                '<div class="wc-grpbar-wrap">' +
                    '<input id="w-chars-search" class="inp inp-sm" style="max-width:220px" placeholder="搜索角色名称…">' +
                    '<label class="dim-ms" style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-size:12.5px;white-space:nowrap">' +
                    '<input type="checkbox" id="w-chars-ms">🎭 多角色状态（≥2 套）</label>' +
                    '<div id="w-chars-grpbar" class="wc-grpbar"></div>' +
                    '<button type="button" class="btn btn-outline btn-xs" id="w-chars-selall" title="勾选当前筛选结果中的全部角色">☑ 全选当前结果</button>' +
                    '<button type="button" class="btn btn-outline btn-xs" id="w-chars-selnone" title="取消全部勾选（已选清零，可重新勾选）">☐ 全不选</button>' +
                '</div>' +
                '<div id="w-chars-box" class="wchars-pick"></div>') +
            // ⑤ 绑定合集故事（独立功能区：立即保存，不随主「保存」按钮提交）
            wGrpDet("cols", "绑定合集故事",
                '<span class="help-q" style="margin-left:2px" title="勾选需要展示本条资料的合集故事，点击「确认绑定」立即生效；解绑仅解除关联，不会删除合集或资料本身">?</span>',
                '<div id="w-cols-sec">' +
                    '<input id="w-col-search" class="inp inp-sm" style="width:240px;max-width:100%" ' +
                        'placeholder="搜索合集名称…" title="输入关键词实时筛选下方合集，支持多个关键词（空格分隔）">' +
                    '<div id="w-cols-box" class="wchars-pick" style="margin-top:8px"></div>' +
                    '<span id="w-col-empty" class="text-xs text-muted" style="display:none;padding:4px 2px">无匹配的故事合集，可调整关键词或到「📚 合集」页面新建</span>' +
                    '<div class="flex items-center gap-2" style="margin-top:8px;flex-wrap:wrap">' +
                        '<button type="button" id="w-col-save" class="btn btn-outline btn-sm">✔ 确认绑定</button>' +
                        '<button type="button" id="w-col-undo" class="btn btn-outline btn-sm hidden" ' +
                            'title="恢复到本次绑定保存前的勾选状态并立即保存">↩ 撤销</button>' +
                        '<span id="w-col-status" class="text-xs text-muted"></span>' +
                    '</div>' +
                '</div>') +
            '</div>';
    }

    function openEditor(entry) {
        const isEdit = !!entry;
        // 图集以服务端为准（立即保存模式）：编辑器内每个操作直接调用 API
        const albums = isEdit ? (entry.albums || []) : [];

        openModal({
            xwide: true,
            closable: false,   // G8/O5：关闭统一走「关闭」按钮（带未保存修改确认），✕/遮罩直关绕过守卫
            title: isEdit ? "编辑资料条目" : "新建资料条目",
            html: editorHtml(isEdit),
            onMount: (panel) => {
                initEditor(panel, isEdit, entry, albums);
            },
        });
    }

    function initEditor(panel, isEdit, entry, albums) {
        const mask = panel.parentNode; // openModal 中 panel 直接挂在 mask 下
        const titleInput = $("#w-title", panel);
        const catInput = $("#w-category", panel);
        const contentArea = $("#w-content", panel);
        const previewBox = $("#w-preview", panel);
        const albumsBox = $("#w-albums", panel);
        const albAddBtn = $("#w-alb-add", panel);
        const albUpBtn = $("#w-alb-upload", panel);
        const albFile = $("#w-alb-file", panel);
        const pinBox = $("#w-pin", panel);
        const foot = $(".modal-foot", mask);

        // 初始化表单值（并记录初始快照，供「关闭」时的未保存修改检查）
        titleInput.value = entry ? (entry.title || "") : "";
        catInput.value = entry ? (entry.category || "") : "";
        contentArea.value = entry ? (entry.content || "") : "";
        pinBox.checked = !!(entry && entry.pinned);
        const initialVals = {
            title: titleInput.value, category: catInput.value,
            content: contentArea.value, pinned: pinBox.checked,
        };
        // 分类历史候选（datalist）
        $("#w-cat-list", panel).innerHTML =
            [...new Set(allEntries.map(x => (x.category || "").trim()).filter(Boolean))]
                .sort((a, b) => a.localeCompare(b, "zh-CN"))
                .map(c => `<option value="${escapeHtml(c)}">`).join("");

        // 草稿（world_<id>；新建态用 world_new 暂存）：打开时提示恢复，输入 900ms 防抖保存
        const draftKey = isEdit ? "world_" + entry.id : "world_new";
        let draftTimer = null;
        const draftPayload = () => JSON.stringify({
            title: titleInput.value, category: catInput.value,
            content: contentArea.value, pinned: pinBox.checked,
        });
        /* ---- 底部状态栏：字数 / 阅读时长 / 自动保存反馈（复用章节编辑器状态栏样式） ----
           字数口径：剔除 [img]…[/img] 整段、[标记] 与 [[双链]]，去除空白后计数 */
        const cntEl = $(".w-word-count", panel), readEl = $(".w-read-min", panel);
        const asEl = $(".ch-autosave", panel), asText = $(".w-as-text", panel);
        const setAutosave = (cls, text) => {
            if (!asEl) return;
            asEl.className = "ch-stat ch-autosave " + cls;
            if (asText) asText.textContent = text;
        };
        const refreshStats = () => {
            const n = contentArea.value
                .replace(/\[img\][^\[\]\n]*\[\/img\]/g, "")
                .replace(/\[\[[^\[\]\n]*\]\]/g, "")
                .replace(/\[[^\[\]\n]*\]/g, "")
                .replace(/\s+/g, "").length;
            if (cntEl) cntEl.textContent = n;
            if (readEl) readEl.textContent = n > 0 ? Math.max(1, Math.ceil(n / 400)) : 0;   // 中文约 400 字/分钟
        };
        refreshStats();
        contentArea.addEventListener("input", refreshStats);
        function saveDraft() {
            clearTimeout(draftTimer);
            setAutosave("pending", "编辑中…");
            draftTimer = setTimeout(() => {
                api("/api/drafts/" + draftKey, { method: "POST", body: { payload: draftPayload() } })
                    .then(() => setAutosave("ok", "草稿已自动保存"))
                    .catch(() => setAutosave("err", "草稿保存失败，将在下次输入后重试"));
            }, 900);
        }
        [titleInput, catInput, contentArea, pinBox].forEach(el => el.addEventListener("input", saveDraft));
        (async () => {
            try {
                const d = await api("/api/drafts/" + draftKey);
                if (!d || !d.payload) return;
                const go = await qmodal({
                    title: "发现未保存草稿",
                    html: "<p>该条目存在上次未保存的编辑草稿，是否恢复？</p>",
                    buttons: [
                        { text: "丢弃草稿", value: 0, type: "ghost" },
                        { text: "恢复草稿", value: 1, type: "primary" },
                    ],
                });
                if (go === 1) {
                    const p = JSON.parse(d.payload);
                    titleInput.value = p.title || titleInput.value;
                    catInput.value = p.category || catInput.value;
                    contentArea.value = p.content || contentArea.value;
                    pinBox.checked = p.pinned != null ? p.pinned : pinBox.checked;
                    refreshStats();   // 草稿恢复后同步字数 / 阅读时长
                } else {
                    api("/api/drafts/" + draftKey, { method: "DELETE" }).catch(() => {});
                }
            } catch (_) { /* 无草稿或查询失败忽略 */ }
        })();

        // 历史版本入口（回滚后关闭编辑器并刷新列表）
        const histBtn = $("#w-history", panel);
        if (histBtn) histBtn.onclick = () => window.openVersionPanel(
            "world", entry.id, entry.title || "未命名资料",
            () => { try { hideMention(); } catch (_) { /* 无下拉时忽略 */ } closeModal(mask); loadWorld(searchEl.value.trim()); });

        /* ---- 图集管理器（立即保存：每个操作直接调 API，保存/删除/上传即时生效） ---- */
        let selectedAlbumId = albums.length ? albums[0].id : null;
        const selectedImg = {};   // 各图集内被点选的图片 id（供「设封面」使用）
        const CAP_MAX = 2000;

        function renderAlbumEditor() {
            if (!isEdit) {
                albumsBox.innerHTML = '<div class="text-sm text-muted">图集将在条目保存后开放：请先点击下方「保存」创建条目，再重新打开「编辑」管理图集。</div>';
                albAddBtn.disabled = true;
                albUpBtn.disabled = true;
                return;
            }
            albAddBtn.disabled = false;
            albUpBtn.disabled = !selectedAlbumId;
            if (!albums.length) {
                albumsBox.innerHTML = '<div class="text-sm text-muted">暂无图集，点「＋ 新建图集」创建。</div>';
                return;
            }
            albumsBox.innerHTML = albums.map(a => `
                <div class="w-alb-block${a.id === selectedAlbumId ? " sel" : ""}" data-aid="${a.id}">
                    <div class="w-alb-head">
                        <span class="w-alb-drag" draggable="true" title="拖拽调整图集顺序">⠿</span>
                        <input class="inp inp-sm w-alb-name" value="${escapeHtml(a.name || "")}" maxlength="30" title="图集名称">
                        <span class="text-xs text-muted">${(a.images || []).length} 张</span>
                        <button type="button" class="btn btn-outline btn-xs w-alb-cover" title="把选中的图片设为封面（未选中时取第一张）">🖼 设封面</button>
                        <button type="button" class="btn btn-outline btn-xs w-alb-del" title="删除图集（图内图片一并移入回收站）">🗑</button>
                    </div>
                    <input class="inp inp-sm w-alb-note" placeholder="图集说明（≤500 字，选填）" maxlength="500" value="${escapeHtml(a.note || "")}">
                    <div class="w-alb-thumbs"></div>
                </div>`).join("");
            albums.forEach((a, ai) => {
                const block = $(`.w-alb-block[data-aid="${a.id}"]`, albumsBox);
                block.onclick = (e) => {
                    // 排除输入控件与按钮：点击图注/说明等输入框不得触发重渲染（否则失去焦点无法输入）
                    if (e.target.closest("input,button,textarea")) return;
                    if (a.id === selectedAlbumId) return;   // 已选中块内点击不再整块重绘
                    selectedAlbumId = a.id;
                    renderAlbumEditor();
                };
                // 图集拖拽排序（把手 ⠿，编辑模式）
                const dragHandle = $(".w-alb-drag", block);
                if (dragHandle && isEdit) {
                    dragHandle.addEventListener("dragstart", (ev) => {
                        window.__wAlbDrag = a.id;
                        block.classList.add("dragging-row");
                        ev.dataTransfer.effectAllowed = "move";
                    });
                    dragHandle.addEventListener("dragend", () => {
                        block.classList.remove("dragging-row");
                        $$(".w-alb-block", albumsBox).forEach(x => x.classList.remove("drag-over"));
                        window.__wAlbDrag = null;
                    });
                    block.addEventListener("dragover", (ev) => {
                        if (!window.__wAlbDrag || window.__wAlbDrag === a.id) return;
                        ev.preventDefault();
                        block.classList.add("drag-over");
                    });
                    block.addEventListener("dragleave", () => block.classList.remove("drag-over"));
                    block.addEventListener("drop", async (ev) => {
                        ev.preventDefault();
                        block.classList.remove("drag-over");
                        const srcId = window.__wAlbDrag;
                        window.__wAlbDrag = null;
                        if (!srcId || srcId === a.id) return;
                        const from = albums.findIndex(x => x.id === srcId);
                        const beforeIds = albums.map(x => x.id);
                        const moved = albums.splice(from, 1)[0];
                        let to = albums.findIndex(x => x.id === a.id);
                        const rect = block.getBoundingClientRect();
                        const before = ev.clientY < rect.top + rect.height / 2;
                        if (!before) to += 1;
                        albums.splice(to, 0, moved);
                        renderAlbumEditor();
                        // 顺序未变化（拖回原紧邻落点）：不保存、不提示成功
                        if (beforeIds.length === albums.length && beforeIds.every((v, i) => v === albums[i].id)) return;
                        try {
                            await api("/api/world/albums/reorder",
                                { method: "PUT", body: { ids: albums.map(x => x.id) } }, "world-alb-ord");
                            toast("图集顺序已保存", "ok");
                        } catch (err) {
                            toast(err.message, "error");
                            loadWorld(searchEl.value.trim());   // 回落：按服务端真实顺序重载
                        }
                    });
                }
                $(".w-alb-name", block).onchange = async (e) => {
                    const v = e.target.value.trim() || "未命名图集";
                    try { await api("/api/world/albums/" + a.id, { method: "PUT", body: { name: v } }, "world-alb-" + a.id); a.name = v; toast("图集名称已更新", "ok"); }
                    catch (err) { toast(err.message, "error"); }
                };
                $(".w-alb-note", block).onchange = async (e) => {
                    try { await api("/api/world/albums/" + a.id, { method: "PUT", body: { note: e.target.value } }, "world-alb-" + a.id); a.note = e.target.value; toast("图集说明已更新", "ok"); }
                    catch (err) { toast(err.message, "error"); }
                };
                $(".w-alb-cover", block).onclick = async () => {
                    // 优先用用户点选的图片；未选中时回退第一张
                    const selId = selectedImg[a.id];
                    const hit = (a.images || []).find(x => x.id === selId);
                    const target = hit || (a.images || [])[0];
                    if (!target) { toast("图集内暂无图片，无法设置封面", "warn"); return; }
                    try {
                        await api("/api/world/albums/" + a.id, { method: "PUT", body: { cover: target.path } }, "world-alb-" + a.id);
                        a.cover = target.path;
                        // 同步卡片数据，卡片预览/导出立即使用新封面
                        const cardAlbum = (entry.albums || []).find(x => x.id === a.id);
                        if (cardAlbum) cardAlbum.cover = target.path;
                        renderAlbumEditor();
                        toast("封面已设置：" + (hit ? "选中的图片" : "第一张"), "ok");
                    } catch (err) { toast(err.message, "error"); }
                };
                $(".w-alb-del", block).onclick = async () => {
                    const go = await qmodal({
                        title: "删除图集",
                        html: `<p>确定删除图集「${escapeHtml(a.name)}」吗？图内 ${(a.images || []).length} 张图片（含标注）将一并移入回收站。</p>`,
                        buttons: [
                            { text: "取消", value: 0, type: "ghost" },
                            { text: "删除图集", value: 1, type: "danger" },
                        ],
                    });
                    if (go !== 1) return;
                    try {
                        await api("/api/world/albums/" + a.id, { method: "DELETE" }, "world-alb-del-" + a.id);
                        toast("图集已移入回收站", "ok");
                        if (selectedAlbumId === a.id) selectedAlbumId = (albums.find(x => x.id !== a.id) || {}).id || null;
                        albums.splice(ai, 1);
                        renderAlbumEditor();
                    } catch (err) { toast(err.message, "error"); }
                };
                const thumbs = $(".w-alb-thumbs", block);
                (a.images || []).forEach((im, ii) => {
                    const card = document.createElement("div");
                    const isCover = a.cover && im.path === a.cover;
                    const isSel = selectedImg[a.id] === im.id;
                    card.className = "w-alb-img" + (isSel ? " img-sel" : "") + (isCover ? " img-cover" : "");
                    card.innerHTML =
                        `<img src="${imgUrl(im.path)}" onerror="imgErr(this)" alt="">` +
                        (isCover ? '<span class="w-alb-cover-tag" title="当前封面">封面</span>' : "") +
                        '<textarea class="w-alb-cap" maxlength="2000" rows="2" placeholder="图片标注（≤2000 字，支持 [b] 加粗 / [spoiler] 剧透 / @提及）">' + escapeHtml(im.caption || "") + "</textarea>" +
                        '<div class="w-alb-cap-meta"><span class="cap-count">' + (im.caption || "").length + "/" + CAP_MAX + '</span>' +
                        '<button type="button" class="btn btn-outline btn-xs w-alb-im-del">✕ 移入回收站</button></div>';
                    // 编辑模式卡片可拖拽排序；按下位置在输入控件上时不启用（保证文字选择/输入）
                    card.addEventListener("mousedown", (ev) => {
                        card.draggable = !!isEdit && !ev.target.closest("textarea, input, button");
                    });
                    // 点击图片：选中（供「设封面」使用）；再次点击取消
                    card.querySelector("img").addEventListener("click", (ev) => {
                        ev.stopPropagation();
                        if (selectedImg[a.id] === im.id) delete selectedImg[a.id];
                        else selectedImg[a.id] = im.id;
                        renderAlbumEditor();
                    });
                    if (isEdit) {
                        card.addEventListener("dragstart", (ev) => {
                            if (!card.draggable) return;   // 仅在 mousedown 已启用拖拽（非输入控件）时生效
                            window.__wImgDrag = { aid: a.id, iid: im.id };
                            ev.dataTransfer.effectAllowed = "move";
                        });
                        card.addEventListener("dragover", (ev) => {
                            if (!window.__wImgDrag || window.__wImgDrag.aid !== a.id) return;
                            ev.preventDefault();
                            card.classList.add("drag-over");
                        });
                        card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
                        card.addEventListener("drop", async (ev) => {
                            ev.preventDefault();
                            card.classList.remove("drag-over");
                            const d = window.__wImgDrag;
                            window.__wImgDrag = null;
                            if (!d || d.aid !== a.id || d.iid === im.id) return;
                            const arr = a.images;
                            const from = arr.findIndex(x => x.id === d.iid);
                            const beforeIds = arr.map(x => x.id);
                            const moved = arr.splice(from, 1)[0];
                            let to = arr.findIndex(x => x.id === im.id);
                            // 落点前/后半区决定插入位置
                            const rect = card.getBoundingClientRect();
                            const before = ev.clientX < rect.left + rect.width / 2;
                            if (!before) to += 1;
                            arr.splice(to, 0, moved);
                            renderAlbumEditor();
                            // 顺序未变化（拖回原紧邻落点）：不保存、不提示成功
                            if (beforeIds.length === arr.length && beforeIds.every((v, i) => v === arr[i].id)) return;
                            try {
                                await api("/api/world/images/reorder",
                                    { method: "PUT", body: { ids: arr.map(x => x.id) } }, "world-im-ord");
                                toast("图片顺序已保存", "ok");
                            } catch (err) {
                                toast(err.message, "error");
                                const idx0 = arr.findIndex(x => x.id === d.iid);
                                arr.splice(idx0, 1);
                                arr.splice(from, 0, moved);
                                renderAlbumEditor();
                            }
                        });
                        card.addEventListener("dragend", () => {
                            $$(".w-alb-img", albumsBox).forEach(x => x.classList.remove("drag-over"));
                            window.__wImgDrag = null;
                        });
                    }
                    const ta = $(".w-alb-cap", card);
                    const counter = $(".cap-count", card);
                    ta.addEventListener("input", () => { counter.textContent = ta.value.length + "/" + CAP_MAX; });
                    ta.addEventListener("change", async () => {
                        try {
                            await api("/api/world/images/" + im.id, { method: "PUT", body: { caption: ta.value } }, "world-cap-" + im.id);
                            im.caption = ta.value;
                            toast("标注已保存", "ok");
                        } catch (err) { toast(err.message, "error"); }
                    });
                    $(".w-alb-im-del", card).onclick = async () => {
                        try {
                            await api("/api/world/images/" + im.id, { method: "DELETE" }, "world-im-del-" + im.id);
                            a.images.splice(ii, 1);
                            renderAlbumEditor();
                            toast("图片已移入回收站", "ok");
                        } catch (err) { toast(err.message, "error"); }
                    };
                    thumbs.appendChild(card);
                });
            });
        }
        renderAlbumEditor();

        albAddBtn.onclick = async () => {
            if (!isEdit) return;
            try {
                const r = await api("/api/world/" + entry.id + "/albums", { method: "POST", body: { name: "未命名图集" } }, "world-alb-add");
                albums.push({ id: r.id, name: "未命名图集", note: "", cover: null, images: [] });
                selectedAlbumId = r.id;
                renderAlbumEditor();
                toast("图集已创建（选中后点「上传图片」添加图片）", "ok");
            } catch (err) { toast(err.message, "error"); }
        };
        albUpBtn.onclick = () => {
            if (!selectedAlbumId) { toast("请先选中一个图集（点击图集块选中）", "warn"); return; }
            albFile.click();
        };
        albFile.onchange = async () => {
            const files = [...(albFile.files || [])];
            if (!files.length || !selectedAlbumId) return;
            albUpBtn.disabled = true;
            albUpBtn.textContent = "上传中…";
            try {
                const alb = albums.find(a => a.id === selectedAlbumId);
                const items = [];
                for (const f of files) {
                    const res = await uploadFile(f, { sub: "world" });
                    items.push({ path: res.path });
                }
                const r = await api("/api/world/albums/" + selectedAlbumId + "/images",
                    { method: "POST", body: { items } }, "world-alb-img");
                // 拉取最新图集结构（服务端为准）
                const fresh = await api("/api/world/" + entry.id + "/albums");
                albums.splice(0, albums.length, ...fresh);
                renderAlbumEditor();
                toast("已上传 " + r.added + " 张图片", "ok");
            } catch (e) {
                toast(e.message, "error");
            } finally {
                albUpBtn.disabled = false;
                albUpBtn.textContent = "⬆ 上传图片到选中图集";
                albFile.value = "";
            }
        };

        /* ---- 关联角色勾选（多选 chips；支持关键词搜索与故事分组筛选，条件 AND 组合） ---- */
        const charsBox = $("#w-chars-box", panel);
        const charsSearch = $("#w-chars-search", panel);
        const charsGrpBar = $("#w-chars-grpbar", panel);
        const charIds = new Set(isEdit ? (entry.chars || []).map(c => c.id) : []);
        let charKw = "";
        let charGrp = "__all__";   // __all__=全部 / __none__=未分组 / 分组名
        let charMs = false;        // 🎭 仅看多角色状态（状态数 > 2）

        /** 故事分组筛选 chips（全部角色所涉分组的并集）；点击切换，「全部」即清空筛选 */
        function renderCharGrpChips() {
            const names = [...new Set(chars.flatMap(c => (c.groups || []).map(g => g.name)))]
                .sort((a, b) => a.localeCompare(b, "zh-CN"));
            charsGrpBar.innerHTML = '<span class="wc-grp-label">📚 故事分组</span>' +
                '<button type="button" class="wc-grpchip' + (charGrp === "__all__" ? " on" : "") + '" data-g="__all__" title="清空分组筛选，显示全部角色">全部</button>' +
                names.map(g => '<button type="button" class="wc-grpchip' + (charGrp === g ? " on" : "") +
                    '" data-g="' + escapeHtml(g) + '" title="仅显示「' + escapeHtml(g) + '」分组下的角色">' + escapeHtml(g) + "</button>").join("") +
                '<button type="button" class="wc-grpchip' + (charGrp === "__none__" ? " on" : "") + '" data-g="__none__" title="仅显示未加入任何故事分组的角色">未分组</button>';
            charsGrpBar.querySelectorAll(".wc-grpchip").forEach(chip => chip.onclick = () => {
                charGrp = chip.dataset.g;
                renderCharGrpChips();
                renderCharPick();
            });
        }

        function renderCharPick() {
            if (!chars.length) {
                charsBox.innerHTML = '<div class="text-sm text-muted">档案库中还没有角色，可先去创建角色再回来关联。</div>';
                return;
            }
            const list = chars.filter(c => {
                if (charKw && !(c.name || "").toLowerCase().includes(charKw)) return false;
                if (charMs && (c.states || []).length <= 1) return false;
                if (charGrp === "__all__") return true;
                const gs = (c.groups || []).map(g => g.name);
                return charGrp === "__none__" ? gs.length === 0 : gs.includes(charGrp);
            });
            // 全选/全不选按钮：文字实时标注作用范围（当前筛选结果数量）与当前选择状态
            const selAllBtn = $("#w-chars-selall", panel);
            if (selAllBtn) selAllBtn.textContent = "☑ 全选当前结果（" + list.length + "）";
            const selNoneBtn = $("#w-chars-selnone", panel);
            if (selNoneBtn) selNoneBtn.textContent = "☐ 全不选（已选 " + charIds.size + "）";
            if (!list.length) {
                charsBox.innerHTML = '<div class="text-sm text-muted">无匹配的角色：可调整关键词、切换故事分组或点「全部」恢复显示' +
                    (charIds.size ? '（已勾选的 ' + charIds.size + ' 个角色保持不变）' : "") + '。</div>';
                return;
            }
            charsBox.innerHTML = list.map(c =>
                '<button type="button" class="wchar-pick' + (charIds.has(c.id) ? " on" : "") + '" data-cid="' + c.id + '" ' +
                'title="' + escapeHtml(c.name || "") + (charIds.has(c.id) ? "（已勾选）" : "") + '">' +
                (c.cover_eff || c.cover
                    ? '<img src="' + imgUrl(c.cover_eff || c.cover) + '" onerror="imgErr(this)" alt="">'
                    : '<span class="wchar-ph">' + escapeHtml((c.name || "?")[0]) + "</span>") +
                '<span>' + escapeHtml(c.name || "未命名") + "</span></button>"
            ).join("");
        }
        charsBox.addEventListener("click", (e) => {
            const chip = e.target.closest(".wchar-pick");
            if (!chip) return;
            const cid = +chip.dataset.cid;
            if (charIds.has(cid)) charIds.delete(cid); else charIds.add(cid);
            chip.classList.toggle("on", charIds.has(cid));
        });
        charsSearch.addEventListener("input", () => {
            charKw = charsSearch.value.trim().toLowerCase();
            renderCharPick();
        });
        const charsMsCb = $("#w-chars-ms", panel);
        if (charsMsCb) charsMsCb.addEventListener("change", () => {
            charMs = charsMsCb.checked;
            renderCharPick();
        });
        // 全选：勾选当前筛选结果中的全部角色；全不选：清空全部勾选
        $("#w-chars-selall", panel).onclick = () => {
            chars.filter(c => {
                if (charKw && !(c.name || "").toLowerCase().includes(charKw)) return false;
                if (charMs && (c.states || []).length <= 1) return false;
                if (charGrp === "__all__") return true;
                const gs = (c.groups || []).map(g => g.name);
                return charGrp === "__none__" ? gs.length === 0 : gs.includes(charGrp);
            }).forEach(c => charIds.add(c.id));
            renderCharPick();
            toast("已全选当前筛选结果（共 " + charIds.size + " 个已勾选）", "ok");
        };
        $("#w-chars-selnone", panel).onclick = () => {
            const n = charIds.size;
            charIds.clear();
            renderCharPick();
            toast("已取消全部勾选（原已选 " + n + " 个）", "info");
        };
        renderCharGrpChips();
        renderCharPick();

        /* ---- 绑定合集故事（独立功能区：立即保存 + 撤销；不依赖主「保存」按钮） ---- */
        const colSec = $("#w-cols-sec", panel);
        const colBox = $("#w-cols-box", panel);
        const colEmpty = $("#w-col-empty", panel);
        const colSearch = $("#w-col-search", panel);
        const colSaveBtn = $("#w-col-save", panel);
        const colUndoBtn = $("#w-col-undo", panel);
        const colStatus = $("#w-col-status", panel);
        let allCols = [];          // 全部可选合集 [{id, name, n}]
        let colSel = new Set();    // 当前勾选（待保存）
        let colBase = new Set();   // 最近一次成功保存的基线（脏状态判断依据）
        let colPrev = null;        // 最近一次保存前的勾选快照（撤销目标；null=无可撤销）
        let colFilter = "";

        // 新建条目尚无 ID，无法绑定；提示先保存再编辑
        if (!isEdit) {
            colSec.innerHTML = '<div class="text-xs text-muted">合集绑定将在条目保存后开放：请先点击下方「保存」创建条目，' +
                '再重新打开「编辑」即可在此绑定合集故事。</div>';
        } else {
            colBox.innerHTML = '<div class="loading-tip" style="padding:10px">正在加载合集列表…</div>';
            Promise.all([
                api("/api/collections").catch(e => { toast(e.message, "error"); return null; }),
                api("/api/world/" + entry.id + "/collections").catch(e => { toast(e.message, "error"); return []; }),
            ]).then(([cols, bound]) => {
                if (!cols) {
                    colBox.innerHTML = '<div class="text-sm text-muted">合集列表加载失败，请关闭弹窗后重试</div>';
                    return;
                }
                allCols = cols.map(c => ({ id: c.id, name: c.name || "未命名合集", n: c.chapter_count || 0 }));
                (bound || []).forEach(c => { colSel.add(c.id); colBase.add(c.id); });
                renderColPick();
                updateColStatus();
            });
        }

        function colHit(words, c) {
            return !words.length || words.every(w => c.name.toLowerCase().includes(w));
        }

        function renderColPick() {
            if (!allCols.length) {
                colBox.innerHTML = '<div class="text-sm text-muted">暂无故事合集，可到「📚 合集」页面创建后再来绑定。</div>';
                colEmpty.style.display = "none";
                return;
            }
            const words = colFilter.toLowerCase().split(/\s+/).filter(Boolean);
            colBox.innerHTML = allCols.map(c => {
                const on = colSel.has(c.id);
                const hit = colHit(words, c);
                return '<button type="button" class="wchar-pick' + (on ? " on" : "") + '" data-cid="' + c.id + '" ' +
                    'style="' + (hit ? "" : "display:none") + '" ' +
                    'title="合集「' + escapeHtml(c.name) + '」：' + c.n + ' 章' + (on ? "（已勾选）" : "") + '">' +
                    '<span class="wchar-ph" style="font-size:10px">📖</span>' +
                    '<span>' + escapeHtml(c.name) + '</span>' +
                    '<span class="text-xs text-muted">' + c.n + ' 章</span></button>';
            }).join("");
            colEmpty.style.display = allCols.some(c => colHit(words, c)) ? "none" : "";
        }

        function updateColStatus(savedText) {
            if (savedText) { colStatus.textContent = savedText; return; }
            const same = colSel.size === colBase.size && [...colSel].every(x => colBase.has(x));
            colStatus.textContent = same
                ? "已绑定 " + colBase.size + " 个合集"
                : "已绑定 " + colBase.size + " 个 · 有未保存的修改";
        }

        colSearch.addEventListener("input", () => {
            colFilter = colSearch.value.trim();
            renderColPick();
        });

        colBox.addEventListener("click", (e) => {
            const chip = e.target.closest(".wchar-pick");
            if (!chip) return;
            const cid = +chip.dataset.cid;
            if (colSel.has(cid)) colSel.delete(cid); else colSel.add(cid);
            chip.classList.toggle("on", colSel.has(cid));
            colUndoBtn.classList.add("hidden");   // 基线之上的新改动使旧撤销失效
            updateColStatus();
        });

        colSaveBtn.onclick = async () => {
            const ids = [...colSel];
            const prev = new Set(colBase);   // 保存前快照，供撤销回滚
            colSaveBtn.disabled = true;
            colSaveBtn.textContent = "正在保存…";
            try {
                await api("/api/world/" + entry.id + "/collections",
                    { method: "PUT", body: { collection_ids: ids } }, "world-col-save");
                colPrev = prev;
                colBase = new Set(ids);
                colUndoBtn.classList.remove("hidden");
                updateColStatus("已保存 " + new Date().toTimeString().slice(0, 8) +
                    " · 已绑定 " + ids.length + " 个合集");
                toast("合集绑定已更新", "ok");
            } catch (e) {
                if (!(e && e.locked)) toast(e.message, "error");
            } finally {
                colSaveBtn.disabled = false;
                colSaveBtn.textContent = "✔ 确认绑定";
            }
        };

        colUndoBtn.onclick = async () => {
            if (!colPrev) return;
            const ids = [...colPrev];
            colUndoBtn.disabled = true;
            colSaveBtn.disabled = true;
            colUndoBtn.textContent = "正在撤销…";
            try {
                await api("/api/world/" + entry.id + "/collections",
                    { method: "PUT", body: { collection_ids: ids } }, "world-col-save");
                colSel = new Set(ids);
                colBase = new Set(ids);
                colPrev = null;
                renderColPick();
                colUndoBtn.classList.add("hidden");
                updateColStatus();
                toast("已撤销本次绑定修改", "ok");
            } catch (e) {
                if (!(e && e.locked)) toast(e.message, "error");
            } finally {
                colUndoBtn.disabled = false;
                colSaveBtn.disabled = false;
                colUndoBtn.textContent = "↩ 撤销";
            }
        };

        /* ---- 富文本三态模式条（编辑 / 分屏 / 预览）：默认分屏实时预览（共享组件），
                预览渲染附带 [[条目]] 断链标红 ---- */
        window.rtModeBar({
            bar: $(".rt-toolbar", panel), ta: contentArea, preview: previewBox, key: "world",
            tip: "💡 左边写文字，右边马上看到排版效果；输入 @ 关联角色、[[ 关联其他条目。",
            onRender: markWikiBroken,
        });

        /** [[条目]] 引用即时提示条：直说哪些名称未收录、该怎么做（非阻塞，可先保存） */
        function updateWikiHint() {
            const hint = $("#w-wiki-hint", panel);
            if (!hint) return;
            const broken = brokenWikiTitles(contentArea.value, [titleInput.value.trim()]);
            if (!broken.length) { hint.classList.add("hidden"); return; }
            const shown = broken.slice(0, 3).map(t => "「" + t + "」").join("、");
            hint.innerHTML = "⚠ 有 " + broken.length + " 个 [[条目]] 引用尚未收录：" + shown +
                (broken.length > 3 ? " 等" : "") +
                "。可先保存，稍后创建对应条目即可自动接通；如为笔误请直接修改。";
            hint.classList.remove("hidden");
        }

        /* ---- 工具条：在选区包裹标记（setRangeText 保留撤销能力） ---- */
        function wrapSelection(ta, open, close) {
            const s = ta.selectionStart, e = ta.selectionEnd;
            const sel = ta.value.slice(s, e);
            ta.setRangeText(open + sel + close, s, e, "end");
            ta.focus();
            ta.dispatchEvent(new Event("input", { bubbles: true }));
        }
        $$("button[data-fmt]", panel).forEach(btn => {
            const fmt = btn.getAttribute("data-fmt");
            btn.addEventListener("mousedown", (e) => e.preventDefault()); // 防止 textarea 失焦丢失选区
            btn.addEventListener("click", () => {
                if (fmt === "b") wrapSelection(contentArea, "[b]", "[/b]");
                else if (fmt === "i") wrapSelection(contentArea, "[i]", "[/i]");
                else if (fmt === "spoiler") wrapSelection(contentArea, "[spoiler]", "[/spoiler]");
                else if (fmt === "wiki") wrapSelection(contentArea, "[[", "]]");
                // 颜色 / 字号：复用全站共享的色板 / 档位弹出面板（与章节、故事分支编辑器同款交互，
                // 内含「取消颜色 / 恢复默认字号」单项清除，与「清除全部格式」明确区分）
                else if (fmt === "color") window.fmtPopover(btn, contentArea, "color");
                else if (fmt === "size") window.fmtPopover(btn, contentArea, "size");
                // 清除格式：弹出可勾选面板（粗体/斜体/剧透/颜色/字号多选 × 仅选区/全文双模式）
                else if (fmt === "clear") window.fmtClearPopover(btn, contentArea);
            });
        });

        /* ---- 撤销 / 重做：自维护快照栈（与章节编辑器同款实现，跨浏览器一致） ----
           input 防抖压栈、光标随行保存恢复；与 Ctrl+Z 原生栈互不干扰 */
        const wHist = { u: [{ v: contentArea.value, s: contentArea.selectionStart || 0 }], r: [], applying: false, timer: null };
        contentArea.addEventListener("input", () => {
            if (wHist.applying) return;
            clearTimeout(wHist.timer);
            wHist.timer = setTimeout(() => {
                const top = wHist.u[wHist.u.length - 1];
                if (top && top.v === contentArea.value) return;
                wHist.u.push({ v: contentArea.value, s: contentArea.selectionStart });
                if (wHist.u.length > 200) wHist.u.shift();
                wHist.r.length = 0;
            }, 250);
        });
        const wApplyState = (st) => {
            wHist.applying = true;
            contentArea.value = st.v;
            try { contentArea.setSelectionRange(st.s, st.s); } catch (_) { /* 旧浏览器 */ }
            contentArea.dispatchEvent(new Event("input", { bubbles: true }));   // 同步预览 / 字数 / 草稿 / 双链校验
            wHist.applying = false;
        };
        const wUndo = () => {
            if (wHist.u.length < 2) return false;   // 只剩初始态：无可撤销
            wHist.r.push(wHist.u.pop());
            wApplyState(wHist.u[wHist.u.length - 1]);
            return true;
        };
        const wRedo = () => {
            if (!wHist.r.length) return false;
            const st = wHist.r.pop();
            wHist.u.push(st);
            wApplyState(st);
            return true;
        };
        $$('button[data-hist]', panel).forEach(btn => {
            btn.addEventListener("mousedown", (e) => e.preventDefault());   // 保住 textarea 选区
            btn.addEventListener("click", () => {
                contentArea.focus();
                const ok = btn.getAttribute("data-hist") === "undo" ? wUndo() : wRedo();
                if (!ok) toast(btn.getAttribute("data-hist") === "undo" ? "没有可撤销的操作" : "没有可重做的操作", "warn");
            });
        });

        /* ---- G11：正文插图上传（与图集上传同走 /api/upload sub=world；上传后光标处插入 [img]） ---- */
        const imgBtn = $('button[data-fmt="img"]', panel);
        const imgFile = $("#w-img-file", panel);
        if (imgBtn && imgFile) {
            imgBtn.addEventListener("mousedown", (e) => e.preventDefault());   // 保住 textarea 选区
            imgBtn.addEventListener("click", () => { if (!isEdit) { toast("保存条目后即可插入插图", "warn"); return; } imgFile.click(); });
            imgFile.addEventListener("change", async () => {
                const files = [...(imgFile.files || [])];
                imgFile.value = "";
                if (!files.length) return;
                imgBtn.disabled = true;
                let done = 0, okN = 0;
                for (const f of files) {
                    imgBtn.textContent = "上传中 " + (++done) + "/" + files.length + "…";
                    try {
                        const res = await uploadFile(f, { sub: "world" });
                        wrapSelection(contentArea, "[img]" + res.path + "[/img]", "");
                        okN++;
                    } catch (err) {
                        toast("插图上传失败：" + err.message, "error");
                    }
                }
                imgBtn.disabled = false;
                imgBtn.textContent = "🖼 插图";
                contentArea.focus();
                if (okN) toast("已插入 " + okN + " 张插图", "ok");
            });
        }

        /* ---- @ 提及自动完成 ---- */
        let mentionPop = null;       // 下拉 DOM
        let mentionNames = [];       // 候选角色名
        let mentionSel = 0;          // 当前高亮下标
        let mentionStart = 0;        // 「@」在 value 中的起始位置
        let mentionDocHandler = null;

        function hideMention() {
            if (mentionPop) { mentionPop.remove(); mentionPop = null; }
            mentionNames = [];
            if (mentionDocHandler) {
                document.removeEventListener("mousedown", mentionDocHandler, true);
                mentionDocHandler = null;
            }
        }

        function showMention(names, start) {
            hideMention();
            mentionNames = names;
            mentionSel = 0;
            mentionStart = start;
            const rect = contentArea.getBoundingClientRect();
            const pop = document.createElement("div");
            pop.className = "mention-pop";
            pop.style.top = (rect.bottom + window.scrollY) + "px";
            pop.style.left = rect.left + "px";
            names.forEach((n, i) => {
                const item = document.createElement("div");
                item.className = "mi" + (i === 0 ? " sel" : "");
                item.textContent = n;
                item.addEventListener("mousedown", (e) => { e.preventDefault(); pickMention(n); });
                item.addEventListener("mouseenter", () => {
                    mentionSel = i;
                    $$(".mi", pop).forEach((el, j) => el.classList.toggle("sel", j === i));
                });
                pop.appendChild(item);
            });
            document.body.appendChild(pop);
            mentionPop = pop;
            // 点击下拉以外的区域时关闭（捕获阶段）
            if (!mentionDocHandler) {
                mentionDocHandler = (e) => {
                    if (mentionPop && !mentionPop.contains(e.target) && e.target !== contentArea) hideMention();
                };
                document.addEventListener("mousedown", mentionDocHandler, true);
            }
        }

        function pickMention(name) {
            const pos = contentArea.selectionStart;
            const v = contentArea.value;
            contentArea.value = v.slice(0, mentionStart) + "@" + name + v.slice(pos);
            const np = mentionStart + name.length + 1;
            hideMention();
            contentArea.setSelectionRange(np, np);
            contentArea.focus();
            contentArea.dispatchEvent(new Event("input", { bubbles: true }));
        }

        function updateMention() {
            const ta = contentArea;
            const pos = ta.selectionStart;
            const before = ta.value.slice(0, pos);
            const at = before.lastIndexOf("@");
            if (at === -1) { hideMention(); return; }
            // 「@」需处于句首或紧跟空白之后
            if (at > 0 && !/\s/.test(before[at - 1])) { hideMention(); return; }
            const frag = before.slice(at + 1); // @ 之后的片段
            if (/[\s@]/.test(frag)) { hideMention(); return; }
            const query = frag.toLowerCase();
            const names = Object.keys(window.CHARACTER_MAP)
                .filter(n => n.toLowerCase().includes(query))
                .slice(0, 8);
            if (!names.length) { hideMention(); return; }
            showMention(names, at);
        }

        contentArea.addEventListener("input", () => {
            updateMention();
            // [[条目]] 引用即时校验：防抖 600ms，纯内存集合比对（O(链接数)），不产生任何请求
            clearTimeout(contentArea._wikiT);
            contentArea._wikiT = setTimeout(updateWikiHint, 600);
        });
        contentArea.addEventListener("keydown", (e) => {
            if (!mentionPop) return;
            if (e.key === "ArrowDown") { e.preventDefault(); mentionSel = (mentionSel + 1 + mentionNames.length) % mentionNames.length; }
            else if (e.key === "ArrowUp") { e.preventDefault(); mentionSel = (mentionSel - 1 + mentionNames.length) % mentionNames.length; }
            else if (e.key === "Enter") { e.preventDefault(); pickMention(mentionNames[mentionSel]); return; }
            else if (e.key === "Escape") { hideMention(); return; }
            else return;
            $$(".mi", mentionPop).forEach((el, j) => el.classList.toggle("sel", j === mentionSel));
        });
        updateWikiHint();   // 打开编辑器即对已有正文做一次校验（含历史未收录引用）

        /* ---- 折叠分组：展开态记忆（localStorage，与角色编辑弹窗同构交互） ---- */
        $$(".edit-grp", panel).forEach(det => det.addEventListener("toggle", () => {
            let s = {};
            try { s = JSON.parse(localStorage.getItem(WEDIT_GRP_KEY)) || {}; } catch (_) {}
            s[det.dataset.grp] = det.open;
            try { localStorage.setItem(WEDIT_GRP_KEY, JSON.stringify(s)); } catch (_) {}
        }));

        /* ---- 保存 / 关闭 ---- */
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn btn-outline";
        cancelBtn.textContent = "关闭";
        // G8/O5：主字段（标题/分类/正文/置顶）未保存时二次确认；图集与绑定改动为即时生效（见下方小字说明）
        cancelBtn.onclick = async () => {
            hideMention();
            const dirty = titleInput.value !== initialVals.title ||
                catInput.value !== initialVals.category ||
                contentArea.value !== initialVals.content ||
                pinBox.checked !== initialVals.pinned;
            if (dirty) {
                const v = await qmodal({
                    title: "有未保存的修改",
                    html: "<p>标题 / 分类 / 正文 / 置顶的修改尚未保存（已自动留存草稿，可恢复）。</p>" +
                          "<p class='text-sm text-muted'>图集与绑定合集的改动为即时生效，不受影响。</p>",
                    buttons: [
                        { text: "继续编辑", value: 0, type: "ghost" },
                        { text: "放弃修改并关闭", value: 1, type: "danger" },
                    ],
                });
                if (v !== 1) return;
            }
            closeModal(mask);
        };

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "btn";
        saveBtn.textContent = "保存";
        saveBtn.onclick = async () => {
            const title = titleInput.value.trim();
            const content = contentArea.value;
            const pinned = pinBox.checked;
            const category = catInput.value.trim();
            try {
                if (isEdit) {
                    await api("/api/world/" + entry.id, { method: "PUT", body: { title, content, category, pinned, char_ids: [...charIds], collection_ids: [...colSel] } }, "world-save");
                } else {
                    await api("/api/world", { method: "POST", body: { title, content, category, pinned, char_ids: [...charIds], collection_ids: [...colSel] } }, "world-save");
                }
                // 保存成功：清空该条目草稿（内容已落库）
                api("/api/drafts/" + draftKey, { method: "DELETE" }).catch(() => {});
                toast(isEdit ? "资料条目已保存" : "资料条目已创建", "ok");
                // 保存时机断链校验（仅此一次，不做输入期高频校验）：检查正文 [[引用]] 是否均已收录。
                // 刚保存的自身标题视为已收录（新建条目尚不在缓存集，避免自引用误报）；
                // 不阻塞保存流程，仅以警告提示引导修改
                const broken = brokenWikiTitles(content, [title]);
                if (broken.length) {
                    const shown = broken.slice(0, 3).map(t => "「" + t + "」").join("、");
                    toast("已保存，但有 " + broken.length + " 个 [[引用]] 未收录：" + shown +
                        (broken.length > 3 ? " 等" : "") + "——请修改正文，或先创建对应条目", "warn");
                }
                hideMention();
                closeModal(mask);
                loadWorld(searchEl.value.trim());
                loadStats();
            } catch (e) {
                if (e && e.locked) return;
                toast(e.message, "error");
            }
        };

        // 底部提示（与角色编辑弹窗同款布局）：自动保存 + 即时生效范围说明
        const footHint = document.createElement("span");
        footHint.className = "edit-foot-warn";
        footHint.textContent = "💡 草稿自动保存 · 图集与绑定改动即时生效";
        foot.appendChild(footHint);
        foot.appendChild(cancelBtn);
        foot.appendChild(saveBtn);
    }

    /* ---------------- 编辑 / 删除操作 ---------------- */
    function requireEdit() {
        if (!window.EDIT_MODE) {
            toast("当前为浏览模式，仅可查看，请先切换到编辑模式", "warn");
            return false;
        }
        return true;
    }

    function handleEdit(entry) {
        if (!requireEdit()) return;
        openEditor(entry);
    }

    /* ---------------- 资料条目导出（PDF / 长图，与角色档案 /print 同构） ----------------
       后端 /print_world/<id> 打印排版页：fmt=pdf 打开打印预览自动唤起打印；
       fmt=img&dl=1 隐藏 iframe 加载后由页面脚本 html2canvas 自动生成长图下载。
       模块勾选与格式记忆于本地（oc_world_exp_cfg），下次打开还原上次配置。 */
    const KEY_worldExpCfg = "oc_world_exp_cfg";

    function openWorldExport(entry) {
        let cfg = { fmt: "pdf", modules: ["meta", "content", "gallery", "chars", "cols"] };
        try { cfg = Object.assign(cfg, JSON.parse(localStorage.getItem(KEY_worldExpCfg)) || {}); } catch (_) {}
        const mods = [
            ["meta", "头部信息（标题区 / 分类 / 时间戳）"],
            ["content", "条目正文"],
            ["gallery", "图集（" + entryAlbums(entry).reduce((n, a) => n + (a.images || []).length, 0) + " 张图）"],
            ["chars", "关联角色"],
            ["cols", "关联故事合集"],
        ];
        openModal({
            title: "导出资料条目 · 内容配置",
            html: '<p class="text-sm text-muted mb-2">勾选需要包含在导出文件中的内容模块，不需要的模块不会渲染输出：</p>' +
                '<div id="wexp-modules">' +
                mods.map(([k, label]) =>
                    `<label class="exp-fmt"><input type="checkbox" data-mod="${k}"${cfg.modules.includes(k) ? " checked" : ""}> ${label}</label>`).join("") +
                "</div>" +
                '<label class="lbl mt-3">导出格式</label>' +
                `<label class="exp-fmt"><input type="radio" name="wexp-fmt" value="pdf"${cfg.fmt !== "img" ? " checked" : ""}> 🖨 PDF / 打印排版</label>` +
                `<label class="exp-fmt"><input type="radio" name="wexp-fmt" value="img"${cfg.fmt === "img" ? " checked" : ""}> 🖼 长图 PNG（自上而下纵向排版）</label>` +
                '<div class="text-xs text-muted mt-2">「确认导出」：长图直接开始下载（不弹新标签页），PDF 打开打印预览并自动唤起打印；「打开预览」仅查看不下载。</div>',
            onMount: (panel) => {
                const mask = panel.parentNode;
                const collect = () => {
                    const checked = $$("#wexp-modules input:checked", panel).map(i => i.dataset.mod);
                    const r = $$('input[name="wexp-fmt"]', panel).find(x => x.checked);
                    return { fmt: (r && r.value) || "pdf", modules: checked };
                };
                const go = (dl) => {
                    const c = collect();
                    if (!c.modules.length) { toast("请至少勾选一个内容模块", "warn"); return; }
                    localStorage.setItem(KEY_worldExpCfg, JSON.stringify(c));
                    const url = `/print_world/${entry.id}?modules=${c.modules.join(",")}&fmt=${c.fmt}${dl ? "&dl=1" : ""}`;
                    if (!dl) { window.open(url, "_blank"); return; }   // 打开预览：仅查看
                    if (c.fmt === "img") {
                        // 长图直接下载：隐藏 iframe 内自动触发保存（与角色档案导出同款机制）
                        toast("正在生成长图，完成后将自动保存…", "info");
                        const fr = document.createElement("iframe");
                        fr.style.cssText = "position:fixed;left:-99999px;top:0;width:1024px;height:768px;visibility:hidden;";
                        fr.src = url;
                        document.body.appendChild(fr);
                        setTimeout(() => fr.remove(), 120000);   // 兜底回收（长图生成慢，留足时长）
                    } else {
                        window.open(url, "_blank");   // PDF：打开打印预览并自动唤起打印
                    }
                };
                $(".modal-foot", mask).innerHTML =
                    '<button class="btn btn-outline btn-sm" id="wexp-preview">🔍 打开预览</button>' +
                    '<button class="btn btn-gold btn-sm" id="wexp-go">⬇ 确认导出</button>';
                $("#wexp-preview", mask).onclick = () => go(false);
                $("#wexp-go", mask).onclick = () => go(true);
            },
        });
    }

    /* ---------------- 世界观卡片预览（3:4，参照角色卡分享图模式） ---------------- */
    function ensureHtml2canvasW() {
        return new Promise((resolve, reject) => {
            if (typeof html2canvas !== "undefined") return resolve();
            // 组件已本地化：优先本地 vendor，CDN 仅作最后兜底（离线可完整使用）
            const s = document.createElement("script");
            s.src = "/static/vendor/html2canvas.min.js";
            s.onload = resolve;
            s.onerror = () => {
                const c = document.createElement("script");
                c.src = "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js";
                c.onload = resolve;
                c.onerror = () => reject(new Error("html2canvas 组件未能加载，请按 Ctrl+F5 强制刷新后重试"));
                document.head.appendChild(c);
            };
            document.head.appendChild(s);
        });
    }

    /** 世界观卡片预览（P2-2）：fullText=false 摘要版（90 字），true 完整正文版；预览弹窗内可一键切换 */
    /** 读取主题 token 颜色：卡片 DOM 配色已随主题（--ink/--paper 等），截图底色须同步取 --paper */
    function wcardThemeVar(name, fallback) {
        const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        return v || fallback;
    }
    async function openWorldCardPreview(entry, fullText = false) {
        let box = null;
        try {
            toast("正在生成卡片预览…");
            await ensureHtml2canvasW();
            const cover = (entry.albums || []).map(a => a.cover || ((a.images || [])[0] || {}).path)
                .find(p => p) || (entryAlbums(entry)[0] || {}).cover || "";
            const raw = entry.content || "";
            // 摘要版：剥离标记取前 90 字纯文本（保持既有行为）；
            // 完整版：renderRich 全量渲染——保留段落换行、[b]/[i]/[spoiler]/[c]/[s] 格式与 [img] 插图，
            //         仅对超出画布安全阈值的极端长文做截断保护（15000 字或 600 行）
            let textHtml;
            if (!raw.trim()) {
                textHtml = "（暂无正文）";
            } else if (fullText) {
                const MAX_CHARS = 15000, MAX_LINES = 600;
                let body = raw, clipped = false;
                if (body.length > MAX_CHARS) { body = body.slice(0, MAX_CHARS); clipped = true; }
                if (body.split("\n").length > MAX_LINES) {
                    body = body.split("\n").slice(0, MAX_LINES).join("\n"); clipped = true;
                }
                if (clipped) {
                    // 截断点可能落在标记中间：去掉尾部未闭合的半截标记，避免字面残片
                    body = body.replace(/\[[^\[\]]*$/, "") + "…（正文过长，仅展示前一部分）";
                }
                textHtml = renderRich(body);
            } else {
                const plain = raw.replace(/\[img\][\s\S]*?\[\/img\]/gi, "")
                    // 剥离全部富文本标记：开/闭、带值/不带值统一处理。
                    // 修复：旧正则 s=…/c=… 分支要求等号，闭标记 [/s] [/c] 无等号不匹配，
                    // 而开标记 [s=40] 被正常剥掉 → 摘要里残留 "[/s]" 字面乱码
                    .replace(/\[\/?(?:b|i|spoiler|(?:c|s)(?:=[^\]]*)?)\]/gi, "")
                    .replace(/\s+/g, " ").trim();
                textHtml = escapeHtml(plain
                    ? plain.slice(0, 90) + (plain.length > 90 ? "…" : "")
                    : "（暂无正文）");
            }
            box = document.createElement("div");
            box.className = "wcard-share";
            // 高度随内容自适应：封面按原始比例展示，不再固定 3:4，杜绝裁剪与留白异常
            box.style.cssText = "position:fixed;left:-9999px;top:0;width:600px;";
            box.innerHTML =
                '<div class="wcard-share-inner">' +
                    (cover
                        ? '<div class="wcard-cover"><img src="' + imgUrl(cover) + '" onerror="imgErr(this)" alt="封面"></div>'
                        : '<div class="wcard-cover wcard-cover-ph"><span>🖼</span><span>暂无配图</span></div>') +
                    '<div class="wcard-sys text-xs text-muted">' +
                        escapeHtml(window.SETTINGS.system_name || "") + ' · 世界观资料</div>' +
                    '<div class="wcard-title">' + escapeHtml(entry.title || "未命名资料") + "</div>" +
                    (entry.category ? '<div class="wcard-cat text-sm text-muted">' + escapeHtml(entry.category) + "</div>" : "") +
                    '<div class="wcard-text' + (fullText ? " wcard-text-full" : "") + '">' + textHtml + "</div>" +
                "</div>";
            document.body.appendChild(box);
            if (fullText) {
                applySpoilerState(box);   // 完整版含剧透块：按全局开关同步显示状态（导出图与站内语义一致）
                // html2canvas 1.4.1 不支持 filter:blur，且实测会丢弃 color:transparent：
                // 未显示的剧透块改插「不透明绝对定位遮罩」真实节点，按绘制顺序盖住原文字（确定可靠）
                $$(".spoiler-blur:not(.revealed)", box).forEach(el => {
                    const cover = document.createElement("span");
                    cover.className = "spoiler-cover";
                    cover.textContent = "（剧透，点击查看）";
                    el.appendChild(cover);
                });
            }
            await window.forceLoadImages(box);
            // ---- 标题 / 摘要文本 → fxExport 文字位图（根治底部削平） ----
            // html2canvas 的 CJK 基线测量与浏览器存在系统性偏差（文字被整体画低 1~数 px），
            // .wcard-title（单行省略）与摘要 .wcard-text（-webkit-line-clamp）自带 overflow:hidden，
            // 越出盒底的字形墨迹会被剪掉（表现为文字底部削平，行高越大越明显）。
            // canvas 位图被 html2canvas 1:1 复制，所见即所得；完整正文版无 overflow 裁切，无需处理。
            const fx = window.fxExport;
            $$(".wcard-title", box).forEach((el) => {
                const cs = getComputedStyle(el);
                const cv = fx.textLine((el.textContent || "").trim(), {
                    fs: parseFloat(cs.fontSize), weight: parseInt(cs.fontWeight, 10) || 400,
                    ls: parseFloat(cs.letterSpacing) || 0, color: cs.color,
                    w: el.clientWidth, h: el.clientHeight,
                });
                cv.style.cssText += "margin-top:" + cs.marginTop + ";";
                el.replaceWith(cv);
            });
            if (!fullText) {
                const te = $(".wcard-text", box);
                if (te) {
                    const cs = getComputedStyle(te);
                    const cv = fx.textBlock((te.textContent || "").trim(), {
                        fs: parseFloat(cs.fontSize), weight: parseInt(cs.fontWeight, 10) || 400,
                        lh: parseFloat(cs.lineHeight) / parseFloat(cs.fontSize), color: cs.color,
                        w: te.clientWidth, maxLines: 6,
                    });
                    cv.style.cssText += "margin-top:" + cs.marginTop + ";";
                    te.replaceWith(cv);
                }
            }
            // 稳定性：超长卡片降低截图倍率，防止 canvas 面积超浏览器上限导致生成失败/空白
            const scale = box.scrollHeight > 8000 ? 1.5 : 2;
            const canvas = await html2canvas(box, { scale, backgroundColor: wcardThemeVar("--paper", "#fbf7ec"), logging: false, useCORS: true });
            const dataURL = canvas.toDataURL("image/png");
            openModal({
                title: "世界观卡片预览" + (fullText ? " · 完整正文版" : ""),
                html: '<div class="text-center"><img src="' + dataURL + '" style="max-width:340px;margin:0 auto;box-shadow:var(--shadow-md);border-radius:8px"></div>' +
                      '<div class="text-xs text-muted text-center mt-3">尺寸随封面与内容自适应 · 点击下方按钮保存 PNG</div>',
                onMount(panel) {
                    $(".modal-foot", panel.parentNode).innerHTML =
                        '<button type="button" class="btn btn-outline btn-sm" id="wcard-toggle-full">' +
                        (fullText ? "📄 切到摘要版" : "📄 切到完整正文版") + "</button>" +
                        '<a class="btn btn-gold btn-sm" download="' + escapeHtml(window.safeFileName((entry.title || "世界观") + (fullText ? "_完整版" : "_卡片"), "世界观_卡片")) + '.png" href="' + dataURL + '">⬇ 下载 PNG</a>';
                    $("#wcard-toggle-full", panel.parentNode).onclick = () => {
                        closeModal(panel.parentNode);
                        openWorldCardPreview(entry, !fullText);
                    };
                },
            });
        } catch (e) {
            toast(e.message || "卡片生成失败", "error");
        } finally {
            if (box) box.remove();
        }
    }

    async function handleDelete(entry) {
        if (!requireEdit()) return;
        const r = await qmodal({
            title: "移入回收站确认",
            html: '<div class="warn-box mb-3">📦 资料条目将被<b>移入回收站</b>，内容与配图引用都保留，可在回收站中恢复或彻底删除。</div>'
                + '<p>确定将资料「' + escapeHtml(entry.title || "未命名资料") + '」移入回收站吗？</p>'
                + '<p class="text-sm text-muted">磁盘上的配图文件不会被删除；只有在回收站彻底删除且图片无其他引用时，才会再次向你确认是否删除文件。</p>',
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                { text: "移入回收站", value: 1, type: "danger" },
            ],
        });
        if (r !== 1) return;
        try {
            await api("/api/world/" + entry.id, { method: "DELETE" }, "world-del");
            toast("已移入回收站，可在「回收站」页面恢复", "ok");
            loadWorld(searchEl.value.trim());
        } catch (e) {
            if (e && e.locked) return;
            toast(e.message, "error");
        }
    }

    /* ---------------- 批量操作（仅编辑模式；交互口径同角色首页批量模式） ---------------- */
    const batch = { on: false, sel: new Set() };
    const batchBar = $("#world-batch-bar");

    function setBatchSel(wid, on, card) {
        if (on) batch.sel.add(wid); else batch.sel.delete(wid);
        if (card) {
            card.classList.toggle("selected-card", on);
            const cb = $(".wb-check", card);
            if (cb) cb.checked = on;
        }
        updateBatchBar();
    }

    function updateBatchBar() {
        if (!batchBar) return;
        batchBar.classList.toggle("show", batch.on);
        const cnt = $(".b-count", batchBar);
        if (cnt) cnt.textContent = "已选 " + batch.sel.size + " 条";
    }

    function enterBatch() {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        batch.on = true;
        batch.sel.clear();
        listEl.classList.add("batch-mode");
        $$(".world-card", listEl).forEach(cd => {
            cd.classList.remove("selected-card");
            const cb = $(".wb-check", cd);
            if (cb) cb.checked = false;
        });
        updateBatchBar();
        toast("批量模式：点击卡片勾选条目，完成后在上方操作条执行操作", "ok");
    }

    function exitBatch() {
        batch.on = false;
        batch.sel.clear();
        listEl.classList.remove("batch-mode");
        $$(".world-card", listEl).forEach(cd => {
            cd.classList.remove("selected-card");
            const cb = $(".wb-check", cd);
            if (cb) cb.checked = false;
        });
        updateBatchBar();
    }

    async function runWorldBatch(action, extra) {
        try {
            const r = await api("/api/world/batch", {
                method: "POST",
                body: Object.assign({ ids: [...batch.sel], action: action }, extra || {}),
            }, "world-batch");
            toast((r && r.message) || "批量操作完成", "ok");
            batch.sel.clear();
            // 刷新当前视图（保持搜索/分类状态）+ 统计条；批量模式保持开启便于连续操作
            await loadWorld(searchEl.value.trim());
            loadStats();
            updateBatchBar();
        } catch (e) {
            if (e && e.locked) return;
            toast(e.message, "error");
        }
    }

    // 绑定辅助：元素缺失时跳过而非抛错（避免初始化异常导致整页脚本失效）
    const wbOn = (sel, fn) => { const el = $(sel); if (el) el.onclick = fn; };
    wbOn("#world-batch-btn", enterBatch);
    wbOn("#wb-exit", exitBatch);
    wbOn("#wb-selall", () => {
        $$(".world-card", listEl).forEach(cd => setBatchSel(+cd.dataset.wid, true, cd));
    });
    wbOn("#wb-invert", () => {
        $$(".world-card", listEl).forEach(cd => setBatchSel(+cd.dataset.wid, !batch.sel.has(+cd.dataset.wid), cd));
    });
    wbOn("#wb-clear", () => {
        batch.sel.clear();
        $$(".world-card", listEl).forEach(cd => {
            cd.classList.remove("selected-card");
            const cb = $(".wb-check", cd);
            if (cb) cb.checked = false;
        });
        updateBatchBar();
    });
    wbOn("#wb-pin", () => {
        if (!batch.sel.size) { toast("请先勾选要置顶的条目", "warn"); return; }
        runWorldBatch("pin");
    });
    wbOn("#wb-unpin", () => {
        if (!batch.sel.size) { toast("请先勾选条目", "warn"); return; }
        runWorldBatch("unpin");
    });
    wbOn("#wb-del", async () => {
        if (!batch.sel.size) { toast("请先勾选要删除的条目", "warn"); return; }
        const v = await qmodal({
            title: "批量删除确认",
            html: '<div class="warn-box mb-3">📦 所选 <b>' + batch.sel.size +
                  '</b> 个资料条目将被<b>移入回收站</b>（图集与图片一并隐藏，可在回收站恢复）。</div>',
            buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "移入回收站", value: 1, type: "danger" }],
        });
        if (v !== 1) return;
        runWorldBatch("delete");
    });
    wbOn("#wb-cat", async () => {
        if (!batch.sel.size) { toast("请先勾选条目", "warn"); return; }
        const cats = [...new Set(allEntries.map(e => (e.category || "").trim()).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, "zh-CN"));
        let catVal = "";
        const v = await qmodal({
            title: "批量设置分类（已选 " + batch.sel.size + " 条）",
            html: '<label class="lbl">分类名称（留空 = 移入「未分类」）</label>' +
                  '<input class="inp" id="wb-cat-inp" list="wb-cat-dl" style="width:100%" placeholder="输入或选择已有分类">' +
                  '<datalist id="wb-cat-dl">' +
                  cats.map(c => '<option value="' + escapeHtml(c) + '">').join("") + "</datalist>",
            buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "确定", value: 1, type: "primary" }],
            onMount: (pn) => {
                const inp = $("#wb-cat-inp", pn);
                if (inp) inp.addEventListener("input", () => { catVal = inp.value.trim(); });
            },
        });
        if (v !== 1) return;
        runWorldBatch("set_category", { category: catVal });
    });

    /* ---------------- 事件绑定 ---------------- */
    newBtn.addEventListener("click", () => {
        if (!requireEdit()) return;
        openEditor(null);
    });

    let searchTimer = null;
    searchEl.addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => loadWorld(searchEl.value.trim()), 300);
    });

    /* 排序切换：对当前已过滤数据集即时重排序（不重新请求；默认值恢复后端手动序） */
    sortEl.addEventListener("change", () => {
        curSort = sortEl.value;
        renderList(sortList(curList), !!searchEl.value.trim() || !!curCategory || !!curSort);
    });

    /* ---------------- 初始化加载 ---------------- */
    listEl.innerHTML = '<div class="loading-tip">正在加载资料…</div>';
    const [chars, world] = await Promise.all([
        api("/api/characters").catch(e => { toast(e.message, "error"); return []; }),
        api("/api/world").catch(e => { toast(e.message, "error"); return null; }),
        refreshRefsOverview(),   // 「被引用于」反向索引（内部容错，不会 reject）
    ]);

    /* ---- W-O2 一致性检查（编辑模式） ---- */
    $("#world-consistency").onclick = async () => {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        const mask2 = openModal({ title: "正在体检全部条目…",
            html: '<div class="loading-tip">正在核对 [[引用]]、@提及、标题、插图文件与正文…</div>', closable: false });
        try {
            const r = await api("/api/world/consistency", { method: "POST" });
            closeModal(mask2);
            const item = (x) => '<div class="wc-item" data-eid="' + (x.entry_id || "") + '" style="cursor:' +
                (x.entry_id ? "pointer" : "default") + '">· <b>' + escapeHtml(x.entry || "（无条目）") + '</b> — ' +
                escapeHtml(x.detail) + '</div>';
            const labels = r.labels || {};
            // 每个问题条目只呈现一次：标题行（含总数）+ 按类型分组的明细，不再重复罗列平铺清单
            const sec = (title, list, color) => {
                if (!list.length) return "";
                const byType = {};
                list.forEach(x => (byType[x.type] = byType[x.type] || []).push(x));
                return '<div class="text-sm mt-3" style="font-weight:700;color:' + color + '">' + title + '（' + list.length + '）</div>' +
                    Object.entries(byType).map(([t, lst]) =>
                        '<div class="mt-2 text-xs text-muted">' + escapeHtml(labels[t] || t) + '</div>' +
                        lst.map(item).join("")).join("");
            };
            const bodyHtml = (r.errors.length || r.warnings.length)
                ? sec("❌ 错误", r.errors, "#b3563c") + sec("⚠️ 警告", r.warnings, "#b06a2c")
                : '<div class="empty-tip"><div class="empty-icon">✅</div><div class="empty-main">未发现问题</div>' +
                  '<div class="empty-sub">已检查 ' + r.checked + ' 个条目，全部条目健康</div></div>';
            openModal({
                title: "设定一致性检查报告",
                wide: true,
                html: '<div class="text-xs text-muted mb-2">已检查 ' + r.checked + ' 个条目 · 点击条目行可直达编辑</div>' + bodyHtml,
                onMount: (pn) => {
                    $$(".wc-item", pn).forEach(el => {
                        el.onclick = () => {
                            if (!el.dataset.eid) return;
                            closeModal(pn.parentNode);
                            location.href = "/world?open=" + el.dataset.eid;
                        };
                    });
                },
            });
        } catch (e) {
            closeModal(mask2);
            toast(e.message, "error");
        }
    };

    /* ---- W-O1 引用总览功能已下线（条目卡上的「被引用于」反向链接仍保留） ---- */

    if (world) {
        allEntries = world;
        rebuildWikiTitleSet();
        curList = world;   // 初始化同样记录当前数据全集（否则切换排序会渲染空集）
        renderList(sortList(world), "");
        renderCatBar(world);
        loadStats();
        bindEntryDrag(listEl);
        bindWikiLinks(listEl);
        // 批量模式：捕获阶段委托——点卡片任意处（复选框除外）即切换勾选，
        // 阻止卡片内按钮/链接/双链的原有行为（选择优先，操作统一走顶部操作条）
        listEl.addEventListener("click", (e) => {
            if (!batch.on) return;
            const card = e.target.closest(".world-card");
            if (!card) return;
            if (e.target.closest(".wb-check")) return;   // 复选框自身走 change 事件
            e.preventDefault();
            e.stopPropagation();
            setBatchSel(+card.dataset.wid, !batch.sel.has(+card.dataset.wid), card);
        }, true);
        // 支持 #w<id> 锚点（合集页世界观标签跳转）与 ?open=<id> 深链（全局搜索/引用总览跳转）：
        // 滚动定位到对应资料卡片并展开
        const m = location.hash.match(/^#w(\d+)$/);
        const mOpen = location.search.match(/[?&]open=(\d+)/);
        const targetId = m ? m[1] : (mOpen ? mOpen[1] : null);
        if (targetId) {
            // 深链直达完整阅读态（P1-1）：#w<id> 与 ?open=<id> 两条契约等价可用——
            // 角色页 .world-chip / 一致性检查跳转 / 合集页标签 / 分享链接全部落进阅读态
            openReader(targetId);
            if (mOpen) history.replaceState(null, "", "/world");   // ?open 用后即清，刷新恢复默认
        }
    } else {
        listEl.innerHTML = '<div class="loading-tip">加载失败，请稍后重试</div>';
    }
})();