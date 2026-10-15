/* ====================================================================
   relations.js —— 人物关系页面脚本
   --------------------------------------------------------------------
   能力：
     · 加载角色与关系数据，渲染 ECharts 力导向关系图
     · 双模式切换：全部角色网络图 / 自定义选集网络图（状态本地保存）
     · 「按故事分组快速生成图谱」快捷入口（实时读取最新分组成员）
     · 通用能力：节点拖拽、缩放平移、悬浮查看关系备注、导出 PNG
     · 主图布局持久化：全部图谱 / 自定义选集图谱各自独立保存
     · 关系列表渲染（浏览模式只读 / 编辑模式可增改删）
     ⚠ 重要约束：选集 / 子集预览 / 分组图谱均为【纯前端视图筛选】，
       只会控制图谱显示范围，绝不会改动、过滤、删除数据库内的关系数据。
   依赖：common.js 全局能力（$、api、toast、qmodal、escapeHtml、
         imgUrl、STATUS_MAP/STATUS_COLOR、window.commonReady 等）
   ==================================================================== */

"use strict";

(async () => {
    // 等待公共脚本完成初始化（模式切换按钮 / 剧透开关 / 系统设置加载）
    await window.commonReady;

    /* ---------------- 状态 ---------------- */
    let chars = [];                 // 全部角色（GET /api/characters）
    let edges = [];                 // 关系统一边（GET /api/relations/unified：手工 ∪ 档案好感派生，只读聚合）
    let chart = null;               // 主图 ECharts 实例缓存
    let mode = "all";               // 当前模式：all=全部角色 / sel=自定义选集
    let selIds = [];                // 自定义选集的角色 id 列表（本地保存）
    const stateSel = new Map();     // 角色状态筛选：cid → sid（缺省=该角色默认状态；仅图谱展示用，不改数据）
    const mainZoomState = { z: 100 }; // 主图缩放百分比（10-200，默认 100；控件与滚轮双向同步）
    let zoomUidSeq = 0;             // 预览弹窗缩放控件唯一 ID 序号
    let listSort = "default";       // 关系列表排序：default=按配对平铺 / desc=好感高→低 / asc=低→高（纯视图，不改数据）
    let listGroup = "none";         // 关系列表分组：none=不分组 / type=按关系类型 / pair=按角色配对 A-Z（纯视图，不改数据）
    let focusId = null;             // 「只看 TA」：仅展示与该角色相连的关系连线（会话内有效，不持久化）

    /* 节点封面「先占位后换图」：首帧用首字圆形立即成图（不等立绘原图下载解码），
       预载完成后一次性重绘换为真实立绘——首次打开人物关系页的主要卡顿源即百级
       立绘原图的并发加载，此机制让图谱秒开、图片后台就位。
       · coverReady：已成功加载的 URL（后续重绘直接 image:// 渲染，走内存缓存零开销）
       · coverFailed：加载失败（保持首字占位，不重试防死循环）
       · coverLoading：在途去重（多入口并发预载同一 URL 只发一次请求） */
    const coverReady = new Set(), coverFailed = new Set(), coverLoading = new Set();
    let coverSwapTimer = null;      // 换图重绘防抖（批量 onload 合并为一次 renderMain）

    /* localStorage 键：模式与选集记忆、两套主图布局（各自独立保存）、关系列表排序/分组偏好 */
    const KEYS = {
        mode: "oc_rel_mode",
        sel: "oc_rel_sel_ids",
        layoutAll: "oc_rel_layout_all",
        layoutSel: "oc_rel_layout_sel",
        sort: "oc_rel_sort",
        group: "oc_rel_list_group",
    };
    try {                            // 恢复上次排序偏好（非法值一律回退默认）
        const savedSort = localStorage.getItem(KEYS.sort);
        if (savedSort === "desc" || savedSort === "asc") listSort = savedSort;
        const savedGroup = localStorage.getItem(KEYS.group);
        if (savedGroup === "type" || savedGroup === "pair") listGroup = savedGroup;
    } catch (_) {}

    /* ---------------- 便捷别名 ---------------- */
    const esc = escapeHtml;

    /* ---------------- DOM 引用 ---------------- */
    const chartEl = $("#rel-chart");            // 图表容器
    const loadingEl = $("#rel-loading");        // 加载中提示
    const chartEmptyEl = $("#rel-chart-empty"); // 无角色空状态
    const listEl = $("#rel-list");              // 关系列表容器
    const listSortSel = $("#rel-list-sort");    // 关系列表排序下拉（default/desc/asc）
    const listEmptyEl = $("#rel-list-empty");   // 列表空状态
    const btnAffAdd = $("#rel-aff-add");        // ＋ 添加好感记录（档案好感直接建档）
    const modeRadios = $$('input[name="rel-mode"]');  // 模式单选 input
    const modeLabels = $$(".rel-radio");              // 模式单选外层 label
    const btnSel = $("#rel-btn-sel");           // 子集预览（全量）/ 重选选集角色（选集）
    const btnGrp = $("#rel-btn-grp");           // 按故事分组快速生成图谱
    const btnState = $("#rel-btn-state");       // 角色状态筛选（指定各角色用哪套状态渲染）
    const btnExport = $("#rel-btn-export");     // 导出网络图 PNG
    const btnReset = $("#rel-btn-reset");       // 重置当前图谱排布
    const btnFocus = $("#rel-btn-focus");       // 只看 TA 的关系（单角色聚焦视图）
    const modeHintEl = $("#rel-mode-hint");     // 选集模式提示条

    /* ---------------- 工具函数 ---------------- */

    /** 根据角色 ID 反查名字（默认查全量，传 cset 时查子集；找不到返回 id 兜底） */
    function charName(id, cset) {
        const c = (cset || chars).find(x => String(x.id) === String(id));
        return c ? c.name : ("#" + id);
    }

    /** 生成角色下拉选项（按名字排序，编号 selected 为预选项） */
    function charOptions(selected) {
        return chars
            .slice()
            .sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh"))
            .map(c => `<option value="${c.id}" ${String(c.id) === String(selected) ? "selected" : ""}>${esc(c.name)}</option>`)
            .join("");
    }

    /** 导出文件名净化：去除 Windows 非法字符 */
const safeName = (s) => window.safeFileName(s, "人物关系网络图");

    /* ---------------- 角色状态筛选辅助 ---------------- */

    /** 角色状态列表（无状态记录时回退单一「默认状态」） */
    function statesOf(c) {
        return (c && c.states && c.states.length) ? c.states : [{ id: 0, name: "默认状态" }];
    }

    /** 角色默认状态 id（is_default → 首状态 → 0） */
    function defaultStateOf(c) {
        const sts = statesOf(c);
        const d = sts.find(s => s.is_default) || sts[0];
        return d ? Number(d.id) : 0;
    }

    /** 角色在当前状态筛选下应使用的状态 id（缺省=默认状态；角色不在筛选集中返回 null） */
    function wantedStateOf(cid) {
        const c = chars.find(x => String(x.id) === String(cid));
        if (!c) return null;
        return stateSel.has(c.id) ? Number(stateSel.get(c.id)) : defaultStateOf(c);
    }

    /** 派生好感记录的状态标注（非默认状态时返回标签；供列表/悬停使用） */
    function affStateLabel(rec, charId) {
        const c = chars.find(x => String(x.id) === String(charId));
        if (!c || rec.state_id == null) return "";
        if (Number(rec.state_id) === defaultStateOf(c)) return "";
        return '<span class="rel-state-tag" title="这条好感记录归属于该角色的这套状态">' + esc(rec.stateName || "该状态") + "</span>";
    }

    /** 派生好感记录的指向状态标注（to 端非默认状态时返回标签） */
    function affToStateLabel(rec, charId) {
        const c = chars.find(x => String(x.id) === String(charId));
        if (!c || rec.to_state_id == null) return "";
        const st = statesOf(c).find(s => Number(s.id) === Number(rec.to_state_id));
        if (!st || Number(st.id) === defaultStateOf(c)) return "";
        return '<span class="rel-state-tag" title="这条好感记录指向对方角色的该状态">' + esc(st.name) + "</span>";
    }

    /**
     * 统一边的可见部分裁剪（按角色集 + 角色状态筛选；纯视图裁剪，不改数据）：
     * 返回 { edge, manual, a2b, b2a } 或 null（整体不可见）。
     * · 灰显边（端点已删除）仅「全部角色网络图」模式整体展示；
     * · 手工部分：from 端角色状态与筛选一致才可见；
     * · 派生部分：逐条按各自 from 端角色的状态筛选裁剪。
     */
    function edgeVisibleParts(e, ids) {
        if (e.gray) return (mode === "all") ? { edge: e, manual: e.manual, a2b: [], b2a: [] } : null;
        if (!ids.has(String(e.aId)) || !ids.has(String(e.bId))) return null;
        const parts = { edge: e, manual: null, a2b: [], b2a: [] };
        if (e.manual) {
            const wantF = wantedStateOf(e.manual.from_id);
            if (wantF != null && Number(e.manual.state_id) === wantF) parts.manual = e.manual;
        }
        (e.derived.a2b || []).forEach(r => {
            const want = wantedStateOf(e.aId);
            if (want != null && Number(r.state_id) === want) parts.a2b.push(r);
        });
        (e.derived.b2a || []).forEach(r => {
            const want = wantedStateOf(e.bId);
            if (want != null && Number(r.state_id) === want) parts.b2a.push(r);
        });
        return (parts.manual || parts.a2b.length || parts.b2a.length) ? parts : null;
    }

    /** 关系的状态名（非默认状态时返回「角色 · 状态名」，用于列表标注） */
    function relStateLabel(r) {
        const fc = chars.find(x => String(x.id) === String(r.from_id));
        if (!fc) return "";
        const sts = statesOf(fc);
        const st = sts.find(s => Number(s.id) === Number(r.state_id));
        if (!st) return "";
        if (Number(st.id) === defaultStateOf(fc)) return "";   // 默认状态不标注
        return '<span class="rel-state-tag">' + esc(st.name) + "</span>";
    }

    /** 关系指向状态名（to 端；非默认状态时在目标角色名后标注） */
    function relToStateLabel(r) {
        const tc = chars.find(x => String(x.id) === String(r.to_id));
        if (!tc) return "";
        const st = statesOf(tc).find(s => Number(s.id) === Number(r.to_state_id));
        if (!st || Number(st.id) === defaultStateOf(tc)) return "";
        return '<span class="rel-state-tag" title="这条关系指向对方角色的该状态">' + esc(st.name) + "</span>";
    }

    /** 角色状态下拉选项 HTML（is_default 加注「（默认）」；selected 预选） */
    function stateOptionsOf(cid, selected) {
        const c = chars.find(x => String(x.id) === String(cid));
        const sts = statesOf(c);
        return sts.map(s =>
            `<option value="${s.id}"${Number(s.id) === Number(selected) ? " selected" : ""}>` +
            `${esc(s.name || "默认状态")}${s.is_default ? "（默认）" : ""}</option>`).join("");
    }

    /* ---------------- 空状态 / 加载状态切换 ---------------- */

    /** 根据当前数据切换图表区与列表区的显隐 */
    function toggleEmpty() {
        const noChar = chars.length === 0;
        const noRel = edges.length === 0;
        // 图表区：无角色显示空状态；有角色显示图表
        chartEl.classList.toggle("hidden", noChar);
        chartEmptyEl.classList.toggle("hidden", !noChar);
        // 列表区：无角色时完全隐藏（图表空状态已覆盖引导）；有角色但没有关系显示列表空状态
        if (noChar) {
            listEl.classList.add("hidden");
            listEmptyEl.classList.add("hidden");
        } else {
            listEl.classList.toggle("hidden", noRel);
            listEmptyEl.classList.toggle("hidden", !noRel);
        }
    }

    /* ---------------- 数据加载 ---------------- */

    /** 并行加载角色与关系数据，并渲染列表与图表 */
    async function loadAll() {
        loadingEl.classList.remove("hidden");
        chartEl.classList.add("hidden");
        chartEmptyEl.classList.add("hidden");
        listEl.classList.add("hidden");
        listEmptyEl.classList.add("hidden");
        try {
            const [cr, ur] = await Promise.all([
                api("/api/characters"),
                // 统一边聚合：手工关系 ∪ 档案好感派生（一次请求，前端零拼装）
                api("/api/relations/unified?state=all"),
                loadDims(),   // 四维筛选词表（标签/分组/世界观/合集；失败不阻塞主流程）
            ]);
            chars = cr || [];
            edges = (ur && ur.edges) || [];
            // 数据刷新后若列表筛选仍激活，则按筛选目标重渲染（保持筛选态不被刷新重置）
            if (listFilterActive()) applyListFilter().catch(() => renderList());
            else renderList();
            toggleEmpty();        // 切换空状态（先让图表容器可见再初始化）
            syncModeUI();         // 同步模式单选 / 按钮文案 / 提示条
            renderMain();         // 渲染当前模式下的网络图
        } catch (e) {
            toast(e.message, "error");
        } finally {
            loadingEl.classList.add("hidden");
        }
    }

    /* ================= 四维筛选共享组件（标签 / 故事分组 / 世界观 / 故事合集） =================
       三个入口共用同一套筛选体验：子集预览角色选择、角色状态筛选、关系列表筛选。
       · 维度词表一次性拉取（GET 无权限门槛，浏览模式可用）；
       · 判定走后端 /api/characters 既有过滤参数（tags/groups/worlds/collections），
         口径与首页完全一致：同维度并集、跨维度 AND、标签与分组为「任一状态命中即入池」；
       · 各入口的筛选选择相互独立，仅会话内有效。 */
    const DIM_DEFS = [
        { key: "tags",       label: "🏷 标签",     field: "tags",       nameField: "name" },
        { key: "groups",     label: "📚 故事分组", field: "groups",     nameField: "name" },
        { key: "worlds",     label: "🌍 世界观",   field: "worlds",     nameField: "title" },
        { key: "collections", label: "📖 故事合集", field: "collections" },
    ];
    let dimData = null;   // { tags, groups, worlds, collections } 词表缓存

    /** 拉取四个维度的词表（单项失败留空数组，不阻塞） */
    async function loadDims() {
        try {
            const [tags, groups, worlds, collections] = await Promise.all([
                api("/api/tags").catch(() => []),
                api("/api/groups").catch(() => []),
                api("/api/world").catch(() => []),
                api("/api/collections").catch(() => []),
            ]);
            dimData = { tags, groups, worlds, collections };
        } catch (_) {
            dimData = { tags: [], groups: [], worlds: [], collections: [] };
        }
        return dimData;
    }

    /** 四维筛选区 HTML（多选 chips，按维度折叠展示；prefix 用于面板内 id 隔离） */
    function dimFilterHtml(prefix) {
        if (!dimData) return "";
        const sec = (def) => {
            const arr = dimData[def.key] || [];
            if (!arr.length) return "";
            const chips = arr.slice(0, 14).map(x =>
                `<button type="button" class="dim-chip" data-dim="${def.key}" data-id="${x.id}" title="${esc(x[def.nameField] || x.name || "")}">${esc(x[def.nameField] || x.name || "")}</button>`).join("");
            const more = arr.length > 14
                ? `<button type="button" class="dim-chip dim-more" data-dim="${def.key}" title="显示全部">…共 ${arr.length} 个</button>` : "";
            return `<div class="dim-sec"><span class="dim-sec-label">${def.label}</span><span class="dim-chips" data-dim-box="${def.key}">${chips}${more}</span></div>`;
        };
        return `<div class="dim-filter" id="${prefix}-dims">
            <div class="dim-filter-head"><b>多维度筛选</b><span class="text-xs text-muted">同维度并集 · 跨维度同时满足；与搜索叠加生效</span></div>
            <label class="dim-ms"><input type="checkbox" class="dim-ms-cb">🎭 仅看多角色状态（状态数 ≥ 2）</label>
            ${DIM_DEFS.map(sec).join("")}
        </div>`;
    }

    /** 读取「仅看多角色状态」勾选态 */
    function dimMsOn(root) {
        const cb = root && root.querySelector(".dim-ms-cb");
        return !!(cb && cb.checked);
    }

    /** 读取面板内四维筛选的当前选择 → {tags:[], groups:[], worlds:[], collections:[]} */
    function collectDims(root, prefix) {
        const sel = { tags: [], groups: [], worlds: [], collections: [] };
        if (!root) return sel;
        $$(".dim-chip.on", root).forEach(ch => {
            const k = ch.dataset.dim;
            if (sel[k]) sel[k].push(+ch.dataset.id);
        });
        return sel;
    }

    /** 调后端按四维过滤角色，返回合格角色 id 集合（Set<number>）；无任何条件时返回 null（=不限）。
        qs 为额外查询参数（如搜索词），与四维条件共同生效 */
    async function fetchDimMatched(dims, qs) {
        const hasAny = Object.keys(dims).some(k => dims[k].length);
        if (!hasAny && !qs) return null;
        const p = new URLSearchParams();
        DIM_DEFS.forEach(d => { if (dims[d.key] && dims[d.key].length) p.set(d.field, dims[d.key].join(",")); });
        if (qs) p.set("q", qs);
        const list = await api("/api/characters?" + p.toString());
        return new Set((list || []).map(x => Number(x.id)));
    }

    /** 绑定四维筛选区交互：chip 单击切换选中；「…共 N 个」展开该维度全部；变化时回调（防抖） */
    function bindDimFilter(root, prefix, onChange) {
        if (!root) return;
        let timer = null;
        const fire = () => {
            clearTimeout(timer);
            timer = setTimeout(() => onChange(collectDims(root, prefix)), 300);
        };
        root.addEventListener("click", async (e) => {
            const more = e.target.closest(".dim-more");
            if (more) {   // 展开：渲染该维度全部 chips（保持已选态）
                const k = more.dataset.dim;
                const box = root.querySelector(`[data-dim-box="${k}"]`);
                const def = DIM_DEFS.find(x => x.key === k);
                box.innerHTML = (dimData[k] || []).map(x =>
                    `<button type="button" class="dim-chip" data-dim="${k}" data-id="${x.id}" title="${esc(x[def.nameField] || x.name || "")}">${esc(x[def.nameField] || x.name || "")}</button>`).join("");
                return;
            }
            const chip = e.target.closest(".dim-chip");
            if (!chip) return;
            chip.classList.toggle("on");
            fire();
        });
    }
    /* ================= 四维筛选共享组件结束 ================= */

    /* 说明：「关系维护」表单与 relation_types 关系类型（经审计零使用已移除）已下线——人物关系以档案好感
       派生为主工作流；列表/悬停中历史关系的类型名由 unified 接口直接回显。 */
    /* ====================================================================
       视图筛选核心：模式 / 选集 / 子集计算（纯前端，绝不改后端数据）
       ==================================================================== */

    /** 当前模式下应显示的角色集合 */
    function activeChars() {
        if (mode === "sel") {
            return chars.filter(c => selIds.includes(Number(c.id)));
        }
        return chars;
    }

    /** 只保留「两端都在给定角色集合内」且「各部分状态筛选一致」的统一边（含可见部分裁剪结果） */
    function activeEdges(cset) {
        const ids = new Set(cset.map(c => String(c.id)));
        const out = [];
        edges.forEach(e => {
            if (e.pairKey === undefined) return;
            if (e.aId === e.bId) return;   // 自环防御（后端已过滤，此处兜底）
            const parts = edgeVisibleParts(e, ids);
            if (parts) out.push(parts);
        });
        return out;
    }

    /** 切换模式并本地保存，随后同步 UI 与重绘图谱 */
    function applyMode(m) {
        mode = m;
        localStorage.setItem(KEYS.mode, m);
        syncModeUI();
        renderMain();
    }

    /** 同步模式单选选中态 / 按钮文案 / 选集提示条 */
    function syncModeUI() {
        modeRadios.forEach(r => { r.checked = (r.value === mode); });
        modeLabels.forEach(l => l.classList.toggle("on", l.dataset.relMode === mode));
        if (mode === "sel") {
            btnSel.textContent = "👥 重选选集角色";
            btnSel.title = "增删选集角色并刷新自定义图谱";
            btnSel.classList.remove("hidden");   // 选集模式下显示重选入口
            const n = activeChars().length;
            modeHintEl.innerHTML =
                "当前显示 <b>自定义选集网络图</b>：仅包含已勾选的 " + n + " 个角色及其相互之间的关系。" +
                "选集仅为<b>视图筛选</b>，不会改动数据库内的全部关系数据，切换回「全部角色网络图」即恢复完整网络。" +
                ' <button class="btn btn-xs btn-outline inline-flex-item" id="rel-hint-pick" type="button">调整选集角色</button>';
            modeHintEl.classList.remove("hidden");
            const hp = $("#rel-hint-pick");
            if (hp) hp.onclick = openSelPanel;
        } else {
            // 「生成子图」临时预览已移除（与自定义选集网络图功能重叠，见模式单选入口）：
            // 全量模式下隐藏重选按钮，进入选集模式由上方「自定义选集网络图」单选承担
            btnSel.classList.add("hidden");
            modeHintEl.classList.add("hidden");
            modeHintEl.innerHTML = "";
        }
        applyFocusHint();   // 「只看 TA」聚焦中时覆盖提示条
    }

    /* ---- 「只看 TA 的关系」：单角色聚焦视图（纯前端过滤，不改数据） ----
       图谱仅保留该角色及其邻居节点、与 TA 相连的连线；布局不恢复不持久（随缘重排），
       「📥 导出 PNG」即导出当前聚焦视图；再次点击按钮或提示条「清除聚焦」恢复完整网络 */
    function focusChar() {
        return focusId ? chars.find(c => Number(c.id) === Number(focusId)) : null;
    }

    /** 聚焦态的节点集合：TA + 与 TA 有边的邻居（限定在当前模式的角色范围内） */
    function focusCset(base) {
        const fc = focusChar();
        if (!fc) return null;
        const inBase = new Set(base.map(c => Number(c.id)));
        const ids = new Set([Number(fc.id)]);
        edges.forEach(e => {
            if (e.pairKey === undefined || e.aId === e.bId) return;
            if (Number(e.aId) === Number(fc.id) && inBase.has(Number(e.bId))) ids.add(Number(e.bId));
            if (Number(e.bId) === Number(fc.id) && inBase.has(Number(e.aId))) ids.add(Number(e.aId));
        });
        return base.filter(c => ids.has(Number(c.id)));
    }

    /** 聚焦提示条（覆盖模式提示；无聚焦时不动，交还原模式提示） */
    function applyFocusHint() {
        const fc = focusChar();
        if (!fc) return;
        modeHintEl.innerHTML =
            "当前正在<b>只看「" + esc(fc.name) + "」的关系</b>：仅保留与 TA 相连的关系连线。" +
            "纯视图筛选，不会改动任何数据；「📥 导出 PNG」导出的即为当前聚焦视图。" +
            ' <button class="btn btn-xs btn-outline inline-flex-item" id="rel-focus-clear" type="button">清除聚焦</button>';
        modeHintEl.classList.remove("hidden");
        const cb = $("#rel-focus-clear");
        if (cb) cb.onclick = clearFocus;
    }

    /** 同步聚焦按钮态 + 提示条 */
    function syncFocusUI() {
        const fc = focusChar();
        btnFocus.classList.toggle("on", !!fc);
        if (fc) {
            btnFocus.textContent = "✕ 清除「只看 TA」";
            btnFocus.title = "清除聚焦，恢复完整网络图";
        } else {
            btnFocus.textContent = "🎯 只看 TA 的关系";
            btnFocus.title = "选择一个角色，图谱仅保留与 TA 相连的关系连线（配合「📥 导出 PNG」可导出聚焦视图）";
        }
        syncModeUI();   // 重写提示条（内部会再次调用 applyFocusHint 覆盖）
    }

    function clearFocus() {
        if (!focusId) return;
        focusId = null;
        syncFocusUI();
        renderMain();
    }

    /** 单角色选择弹窗：搜索 + 点击即选（「只看 TA」专用，独立于多选面板的 ≥2 校验） */
    function openFocusPicker() {
        const sorted = chars.slice().sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh"));
        qmodal({
            title: "只看 TA 的关系：选择一个角色",
            xwide: true,
            html: `
                <p class="text-sm text-muted" style="margin:0 0 10px;">点击下方任意角色，图谱将<b>仅保留与 TA 相连的关系连线</b>（TA 的邻居节点保留，其余节点隐藏）。</p>
                <div class="rel-pick-search">
                    <input class="inp" id="rel-focus-q" placeholder="搜索角色名称…">
                    <span class="rel-pick-count text-sm text-muted" id="rel-focus-cnt"></span>
                </div>
                <div class="rel-pick-list" id="rel-focus-list"></div>`,
            buttons: [{ text: "取消", value: 0, type: "ghost" }],   // 点击行即选定关闭；仅保留取消，避免默认「确定」误导
            onMount: (panel) => {
                const listBox = $("#rel-focus-list", panel);
                const qInp = $("#rel-focus-q", panel);
                const cntEl = $("#rel-focus-cnt", panel);
                const pick = (c) => {
                    focusId = Number(c.id);
                    syncFocusUI();
                    renderMain();
                    closeModal(panel.parentNode);
                    toast("已聚焦「" + esc(c.name || "?") + "」的关系网络，可点「📥 导出 PNG」保存当前视图", "ok");
                };
                const render = () => {
                    const kw = (qInp.value || "").trim().toLowerCase();
                    const items = sorted.filter(x => !kw || (x.name || "").toLowerCase().includes(kw));
                    cntEl.textContent = "共 " + items.length + " 人";
                    listBox.innerHTML = items.map(c => `
                        <label class="rel-pick-item" data-fid="${c.id}" style="cursor:pointer;">
                            <img class="rel-pick-cover" src="${imgUrl(c.cover)}" onerror="imgErr(this)" alt="">
                            <span style="flex:1;">${esc(c.name)}</span>
                            <span class="rel-pick-status" style="background:${STATUS_COLOR[c.status] || STATUS_COLOR.unknown};">${STATUS_MAP[c.status] || STATUS_MAP.unknown}</span>
                        </label>`).join("") || '<div class="text-muted" style="padding:12px;">没有匹配的角色</div>';
                };
                qInp.addEventListener("input", render);
                listBox.addEventListener("click", (e) => {
                    const item = e.target.closest("[data-fid]");
                    if (!item) return;
                    const c = sorted.find(x => String(x.id) === item.dataset.fid);
                    if (c) pick(c);
                });
                render();
            },
        });
    }

    /* ====================================================================
       缩放控件（主图 / 临时子集预览 / 分组图谱统一启用）
       · 仅改变画布视图展示比例（10%-150%），不打乱已保存的节点布局
       · 滑块 / 输入框 / 滚轮缩放三者状态实时同步
       · 导出 PNG 分辨率随缩放倍率动态调整（放大导出更清晰）
       ==================================================================== */

    /** 缩放值钳位：10-200 整数，非法值回退 100 */
    function clampZoom(v) {
        const n = Math.round(Number(v));
        if (!isFinite(n)) return 100;
        // 上限 150%：基础布局按 1/1.5 预留空间，任何档位缩放后节点均在可视矩形内
        return Math.min(150, Math.max(10, n));
    }

    /** 缩放控件 HTML（弹窗内复用；uid 保证同页多实例互不干扰） */
    function zoomBoxHTML(uid) {
        return `<span class="rel-zoom-box" title="缩放仅改变视图展示比例（10%-150%），不影响节点布局；导出 PNG 分辨率随缩放同步调整">
            <button type="button" class="btn btn-outline btn-xs" data-zoom-minus="${uid}" title="缩小">−</button>
            <input type="range" min="10" max="150" step="1" value="100" data-zoom-range="${uid}" aria-label="缩放滑块">
            <input type="number" class="inp inp-sm" min="10" max="150" step="5" value="100" data-zoom-num="${uid}" aria-label="缩放百分比输入">
            <span class="text-sm text-muted">%</span>
            <button type="button" class="btn btn-outline btn-xs" data-zoom-plus="${uid}" title="放大">＋</button>
        </span>`;
    }

    /**
     * 绑定缩放控件与图表：
     * @param {Element} scope   控件所在容器
     * @param {string} uid      控件唯一 ID
     * @param {Function} getInst 返回当前 ECharts 实例（未初始化可返回 null）
     * @param {object} state    { z: 当前缩放百分比 }（控件与图表滚轮共用）
     */
    function bindZoom(scope, uid, getInst, state) {
        const range = $(`[data-zoom-range="${uid}"]`, scope);
        const num = $(`[data-zoom-num="${uid}"]`, scope);
        const apply = (v, fromChart) => {
            const z = clampZoom(v);
            state.z = z;
            if (range) range.value = z;
            if (num) num.value = z;
            const inst = getInst();
            if (inst && !fromChart) {
                // 以布局中心（数据坐标 0,0）为锚缩放并复位平移偏移：配合按最大档预留的基础布局，
                // 任意档位下全部节点始终落在可视矩形内，不会整体移出可见范围
                inst.setOption({ series: [{ zoom: z / 100, center: [0, 0] }] });
            }
        };
        if (range) range.addEventListener("input", () => apply(range.value));
        if (num) {
            num.addEventListener("input", () => apply(num.value));
            num.addEventListener("change", () => apply(num.value));
        }
        const minus = $(`[data-zoom-minus="${uid}"]`, scope);
        const plus = $(`[data-zoom-plus="${uid}"]`, scope);
        if (minus) minus.addEventListener("click", () => apply(state.z - 10));
        if (plus) plus.addEventListener("click", () => apply(state.z + 10));
    }

    /** 图表滚轮缩放 → 同步控件状态（graphRoam 事件覆盖滚轮缩放与平移） */
    function bindZoomSync(inst, state, scope, uid) {
        if (!inst) return;
        inst.on("graphRoam", () => {
            try {
                const z = (inst.getOption().series[0] || {}).zoom;
                if (z == null) return;
                state.z = clampZoom(z * 100);
                const range = $(`[data-zoom-range="${uid}"]`, scope);
                const num = $(`[data-zoom-num="${uid}"]`, scope);
                if (range) range.value = state.z;
                if (num) num.value = state.z;
            } catch (_) { /* 忽略 */ }
        });
    }

    /* ====================================================================
       布局持久化（仅主图：全部 / 选集两套布局各自独立保存）
       ==================================================================== */

    /** 当前模式对应的布局存储键 */
    function layoutKey() {
        return mode === "all" ? KEYS.layoutAll : KEYS.layoutSel;
    }

    /** 读取已保存布局（{节点id: [x, y]}），失败返回空对象 */
    function loadLayout(key) {
        try {
            const raw = JSON.parse(localStorage.getItem(key) || "{}");
            return raw && typeof raw === "object" ? raw : {};
        } catch (_) { return {}; }
    }

    /** 读取实例当前节点坐标（兼容多种内部布局取得方式，失败静默） */
    function readLayout(inst) {
        const map = {};
        try {
            const sm = inst.getModel().getSeriesByIndex(0);
            const arr = (inst.getOption().series[0] || {}).data || [];
            const data = sm ? sm.getData() : null;
            arr.forEach((n, i) => {
                if (!n || !data) return;
                let lay = null;
                try { lay = data.getItemLayout(i); } catch (_) { /* 换备用途径 */ }
                if (!lay || !((Array.isArray(lay) && isFinite(lay[0])) || (lay.x != null && isFinite(lay.x)))) {
                    try {
                        const node = sm.getGraph().getNodeByIndex(i);
                        if (node) lay = node.getLayout();
                    } catch (_) { /* 忽略 */ }
                }
                const x = Array.isArray(lay) ? lay[0] : (lay && lay.x);
                const y = Array.isArray(lay) ? lay[1] : (lay && lay.y);
                if (isFinite(x) && isFinite(y)) map[String(n.id)] = [x, y];
            });
        } catch (_) { /* 忽略读取失败 */ }
        return map;
    }

    /** 把实例当前节点坐标写入指定键（拖拽排布自动保存） */
    function saveLayout(inst, key) {
        try {
            const map = readLayout(inst);
            if (Object.keys(map).length) localStorage.setItem(key, JSON.stringify(map));
        } catch (_) { /* 忽略保存失败 */ }
    }

    /* ====================================================================
       图谱构建 / 渲染 / 导出
       ==================================================================== */

    /** 好感记录单行悬停文案：label + 好感分值 + 备注（空→（无备注））+ 非默认状态标注 */
    function affTipLine(label, rec, cset) {
        const note = rec.note ? esc(rec.note) : '<span style="color:#999">（无备注）</span>';
        let html = `${label}：<b>${rec.value}</b> 分 · ${note}`;
        const fc = (cset || chars).find(x => String(x.id) === String(rec.stateOwner)) ||
                   chars.find(x => String(x.id) === String(rec.stateOwner));
        if (rec.state_id != null && fc && Number(rec.state_id) !== defaultStateOf(fc)) {
            html += ` · 状态:${esc(rec.stateName || "")}`;
        }
        const tc = (cset || chars).find(x => String(x.id) === String(rec.toStateOwner));
        if (rec.to_state_id != null && tc && Number(rec.to_state_id) !== defaultStateOf(tc)) {
            html += ` · 指向状态:${esc(rec.toStateName || "")}`;
        }
        return html;
    }

    /** 为派生记录补充状态归属者 id（供 affTipLine 判断非默认状态标注） */
    function withAffOwners(rec, fromId, toId) {
        return Object.assign({}, rec, { stateOwner: fromId, toStateOwner: toId });
    }

    /** 读取主题 token 颜色（html[data-theme] 上的 CSS 变量）。
        关系图节点名称标签 / 导出底色原先硬编码浅色主题的深棕色，
        暗夜蓝 / 赛博柔光等深色主题下「深字打深底」几乎不可见——统一改随主题。 */
    function relThemeColor(varName, fallback) {
        const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
        return v || fallback;
    }

    /** 节点名称标签统一样式：字色随主题 --ink（fallback 为浅色主题深棕），
        描边取画布同色（--paper）做同色光晕，保证任意底图上文字边缘干净可读 */
    function nodeLabelStyle(fontSize, fallbackColor) {
        return {
            color: relThemeColor("--ink", fallbackColor),
            textBorderColor: relThemeColor("--paper", "#fbf7ec"),
            textBorderWidth: 3,
            fontSize,
        };
    }

    /** 统一边 tooltip：手工段 + 档案好感段（单向/双向/混合/多状态聚合统一在此组装）
        parts 为 edgeVisibleParts 裁剪结果；cset 为当前图谱角色集合 */
    function edgeTip(parts, cset) {
        const e = parts.edge;
        const a = e.aName, b = e.bName;
        const sections = [];
        if (e.gray) sections.push('<span style="color:#a89a86;">（对方已删除，条目保留）</span>');
        // —— 手工段 ——
        const m = parts.manual;
        if (m) {
            const bi = !!m.bidirectional;
            const arrow = bi ? "↔" : "→";
            const fromN = m.from_id === e.aId ? a : b;
            const toN = m.from_id === e.aId ? b : a;
            const desc = m.description ? esc(m.description) : '<span style="color:#999">（无描述）</span>';
            let manual = `${esc(fromN)} ${arrow} ${desc} ${arrow} ${esc(toN)}`;
            const tc = cset.find(x => String(x.id) === String(m.to_id));
            if (tc) {
                const st = statesOf(tc).find(s => Number(s.id) === Number(m.to_state_id));
                if (st && Number(st.id) !== defaultStateOf(tc)) {
                    manual += `<br>指向状态：<span style="color:var(--brown);">${esc(st.name)}</span>`;
                }
            }
            if (m.hoverExtra) manual += `<br><span style="color:#a89a86;">${esc(m.hoverExtra)}</span>`;
            manual += `<br><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${m.color || "#8b7355"}"></span> 手工关系`;
            sections.push(manual);
        }
        // —— 档案好感段 ——
        const a2b = parts.a2b || [], b2a = parts.b2a || [];
        if (a2b.length || b2a.length) {
            const lines = [];
            // 双向（双方都有好感）：顶部给出合并摘要（分组相同单名，不同则分端标注）
            if (a2b.length && b2a.length) {
                const gA = [...new Set(a2b.map(r => r.rel_group))];
                const gB = [...new Set(b2a.map(r => r.rel_group))];
                const head = (gA.length === 1 && gB.length === 1 && gA[0] === gB[0])
                    ? `【${esc(gA[0])}】`
                    : `【${esc(a)}:${esc(gA.join("／"))} ／ ${esc(b)}:${esc(gB.join("／"))}】`;
                lines.push(`${esc(a)} ↔ ${head}↔ ${esc(b)}`);
            }
            a2b.forEach(r => {
                lines.push(affTipLine(`${esc(a)} → ${esc(b)}【${esc(r.rel_group || "其他")}】`,
                    withAffOwners(r, e.aId, e.bId), cset));
            });
            b2a.forEach(r => {
                lines.push(affTipLine(`${esc(b)} → ${esc(a)}【${esc(r.rel_group || "其他")}】`,
                    withAffOwners(r, e.bId, e.aId), cset));
            });
            sections.push((m ? "—— 档案好感 ——<br>" : "") + lines.join("<br>"));
        }
        return sections.join("<br>");
    }

    
    /** 节点 tooltip（角色名 + 状态 + 当前图谱中涉及的手工关系与档案好感） */
    function nodeTip(n, cset, visEdges) {
        const c = cset.find(x => String(x.id) === String(n.id));
        const name = c ? c.name : (n.name || ("#" + n.id));
        const status = c ? (STATUS_MAP[c.status] || STATUS_MAP.unknown) : STATUS_MAP.unknown;
        let stateLabel = "";
        if (c) {
            const sts = statesOf(c);
            const want = stateSel.has(c.id) ? Number(stateSel.get(c.id)) : defaultStateOf(c);
            const st = sts.find(s => Number(s.id) === want);
            if (st && Number(st.id) !== defaultStateOf(c)) stateLabel = ` · <span style="color:var(--brown);">${esc(st.name)}</span>`;
        }
        let html = `<b>${esc(name)}</b>（${esc(status)}）${stateLabel}`;
        const lines = [];
        visEdges.forEach(parts => {
            const e = parts.edge;
            const involved = String(e.aId) === String(n.id) || String(e.bId) === String(n.id);
            if (!involved) return;
            const otherName = String(e.aId) === String(n.id) ? e.bName : e.aName;
            // 手工部分
            const m = parts.manual;
            if (m) {
                const isFrom = String(m.from_id) === String(n.id);
                const bi = !!m.bidirectional;
                const desc = m.description ? esc(m.description) : '<span style="color:#999">（无描述）</span>';
                const otherM = String(m.from_id) === String(n.id)
                    ? (m.from_id === e.aId ? e.bName : e.aName)
                    : (m.from_id === e.aId ? e.aName : e.bName);
                const stOwner = isFrom
                    ? cset.find(x => String(x.id) === String(m.to_id))
                    : c;
                let stNote = "";
                if (stOwner) {
                    const st = statesOf(stOwner).find(s => Number(s.id) === Number(m.to_state_id));
                    if (st && Number(st.id) !== defaultStateOf(stOwner)) {
                        stNote = isFrom ? `（指向·${esc(st.name)}）` : `（指向本人·${esc(st.name)}）`;
                    }
                }
                if (bi) lines.push(`↔ ${desc} ${esc(otherM)}${stNote}`);
                else if (isFrom) lines.push(`→ ${desc} ${esc(otherM)}${stNote}`);
                else lines.push(`${esc(otherM)} ${desc} →${stNote}`);
            }
            // 档案好感部分（自身视角 →/←）
            const affLine = (rec, fromId) => {
                const out = String(fromId) === String(n.id);
                const other = out ? (fromId === e.aId ? e.bName : e.aName) : (fromId === e.aId ? e.aName : e.bName);
                const arrow = out ? "→" : "←";
                const note = rec.note ? `（${esc(rec.note)}）` : "";
                return `${arrow} ${esc(other)}【${esc(rec.rel_group || "其他")}】${rec.value} 分${note}`;
            };
            (parts.a2b || []).forEach(r => lines.push(affLine(r, e.aId)));
            (parts.b2a || []).forEach(r => lines.push(affLine(r, e.bId)));
        });
        if (lines.length) html += "<br>" + lines.join("<br>");
        return html;
    }

    /**
     * 构造图谱 option（通用：主图 / 选集 / 临时预览 / 分组图谱共用）
     * @param {Array} cset      参与绘制的角色数组
     * @param {Array} visParts  统一边可见部分（activeEdges 裁剪结果 [{edge,manual,a2b,b2a}]）
     * @param {Object|null} layMap 已保存布局映射；null 表示不恢复布局（临时预览）
     */
    /** 缩放档位上限：基础布局按 1/zMax 预留空间，保证滑杆任意档位（10%~150%）下
        以中心为锚缩放后全部节点仍在可视矩形内 */
    const REL_ZMAX = 1.5;
    /** 任意两节点的最小中心净距（安全间距）：节点视觉半径之和之外再留 16px，
        兼顾底部名字标签的呼吸感；网格排布与碰撞消解均以此为准 */
    const REL_MIN_GAP = 16;

    /**
     * 确定性碰撞消解：按「半径和 + REL_MIN_GAP」最小安全间距迭代推开重叠节点。
     * list: [{x, y, r}]（就地修改）；W/H 为中心原点坐标系下的钳制边界（全宽/全高）。
     * 每轮将每对重叠节点沿连线各推开重叠量的一半（完全重合时按索引确定性错开方向），
     * 随后钳制回边界；无重叠（单轮最大推移 < 0.1px）或达迭代上限即止。
     * 仅依赖输入坐标本身 → 同一输入永远得到同一输出（可复现、幂等）。
     * @returns {boolean} 是否发生过位置调整
     */
    function resolveOverlaps(list, W, H, maxIt) {
        let moved = false;
        for (let it = 0; it < (maxIt || 48); it++) {
            let maxPush = 0;
            for (let i = 0; i < list.length; i++) {
                const a = list[i];
                for (let j = i + 1; j < list.length; j++) {
                    const b = list[j];
                    const dx = b.x - a.x, dy = b.y - a.y;
                    const dMin = a.r + b.r + REL_MIN_GAP;
                    const d2 = dx * dx + dy * dy;
                    if (d2 >= (dMin - 0.5) * (dMin - 0.5)) continue;   // 0.5px 容差：留出干净收敛不动点，避免亚像素震荡
                    let d = Math.sqrt(d2), ux, uy;
                    if (d < 0.01) { ux = j % 2 ? 1 : -1; uy = i % 2 ? 0.5 : -0.5; }   // 完全重合：按索引确定性错开
                    else { ux = dx / d; uy = dy / d; }
                    const push = (dMin - d) / 2;
                    a.x -= ux * push; a.y -= uy * push;
                    b.x += ux * push; b.y += uy * push;
                    if (push > maxPush) maxPush = push;
                    moved = true;
                }
            }
            for (const p of list) {
                const hx = W / 2 - p.r, hy = H / 2 - p.r;
                if (hx > 0) p.x = Math.max(-hx, Math.min(hx, p.x));
                if (hy > 0) p.y = Math.max(-hy, Math.min(hy, p.y));
            }
            if (maxPush < 0.1) break;
        }
        return moved;
    }

    /**
     * 渲染后二次碰撞校验：等入场动画（600ms）结束后复查实例中节点实际渲染坐标，
     * 仍不满足安全间距则按消解结果就地微调写回（不改动缩放 / 中心 / 样式）。
     * 幂等：消解收敛后不再触发写回。兜底已保存布局恢复、数据更新、窗口缩放等
     * 一切「坐标在渲染前无法完全确定」的场景。
     */
    function verifyNoOverlap(inst, delay) {
        if (!inst) return;
        setTimeout(() => {
            try {
                if (inst.isDisposed && inst.isDisposed()) return;
                const data = ((inst.getOption().series || [])[0] || {}).data || [];
                if (data.length < 2) return;
                const cur = readLayout(inst);
                if (!Object.keys(cur).length) return;
                const W = Math.max(inst.getWidth() - 8, 100), H = Math.max(inst.getHeight() - 8, 100);
                const list = data.map(n => {
                    const p = cur[String(n.id)] || [0, 0];
                    return { id: String(n.id), x: p[0], y: p[1],
                             r: (n.symbolSize || 48) / 2 + ((n.itemStyle || {}).borderWidth || 0) / 2 };
                });
                resolveOverlaps(list, W, H, data.length > 400 ? 12 : 36);
                let patched = false;
                const newData = data.map((n, i) => {
                    const ox = cur[list[i].id] ? cur[list[i].id][0] : 0;
                    const oy = cur[list[i].id] ? cur[list[i].id][1] : 0;
                    if (Math.abs(list[i].x - ox) > 0.5 || Math.abs(list[i].y - oy) > 0.5) {
                        patched = true;
                        return Object.assign({}, n, { x: list[i].x, y: list[i].y });   // 浮点写回，理由同 buildOption
                    }
                    return n;
                });
                if (patched) inst.setOption({ series: [{ data: newData }] });
            } catch (_) { /* 校验失败静默：主流程已在 buildOption 内完成一次消解 */ }
        }, delay || 750);
    }

    /** 预载节点封面图（先占位后换图的驱动端）：
        逐 URL 去重后 new Image() 预热浏览器缓存，成功者记入 coverReady；
        本批次有新就绪图片时防抖 100ms 调用 onReady 一次性换图重绘（渲染走调用方的常规链路，
        缩放/布局/拖拽排布全保留）。失败 URL 记入 coverFailed 永久占位，不触发重绘。 */
    function preloadCovers(urls, onReady) {
        let readyN = 0;
        const kick = () => {
            if (!readyN) return;
            clearTimeout(coverSwapTimer);
            coverSwapTimer = setTimeout(() => {
                coverSwapTimer = null;
                if (readyN) { readyN = 0; onReady(); }
            }, 100);
        };
        urls.forEach(url => {
            if (coverReady.has(url) || coverFailed.has(url) || coverLoading.has(url)) return;
            coverLoading.add(url);
            const im = new Image();
            im.onload = () => { coverLoading.delete(url); coverReady.add(url); readyN++; kick(); };
            im.onerror = () => { coverLoading.delete(url); coverFailed.add(url); };
            im.src = url;
        });
    }

    function buildOption(cset, visParts, layMap, boxEl) {
        const el = boxEl || chartEl;
        const boxW = Math.max(el.clientWidth || 800, 320);
        const boxH = Math.max(el.clientHeight || 520, 240);
        /** 按 id 生成的确定性伪随机数（同一角色每次打开位置一致，不因重绘跳动） */
        const prand = (seed) => {
            let x = 0;
            const s = String(seed);
            for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) >>> 0;
            return x;
        };
        /* ---- 均匀矩形网格布局：节点铺满整个矩形区域（预留边距），非圆形排列 ----
           抗重叠自适应（修头像堆叠）：
           ① 节点直径随「可用面积 / 节点数」连续自适应缩小（26~56px，小图保持 56 原观感）；
           ② 格距不小于「最大视觉直径 + REL_MIN_GAP」，空间不足时布局区域逐级放宽
              （÷zMax 预留 → ÷1.2 → 全画布）——宁可最高档缩放下边缘节点需平移查看，
              也要优先保证任意两节点不重叠；
           ③ 抖动幅度随格距富余度自适应（拥挤时归零，从源头消除抖动导致的拉近重叠）；
           ④ 全部坐标（网格 / 已保存布局 / 底部灰显占位）构建完成后统一碰撞消解。 */
        const n0 = cset.length;
        const mX = 56, mTop = 52, mBot = 62;   // 留出节点半径与底部标签
        const fullW = boxW - 24, fullH = boxH - 16;
        /* 节点直径随「可用面积 / 节点数」连续自适应（圆填充估算，含 4% 边缘低效系数）：
           节点越多直径越小，确保当前容器内以最小安全间距装下全部节点（修头像堆叠核心）。
           以最宽候选区域（全画布）为基准估算：节点少时自然被上限 56 截断，观感不变；
           下限 26 保证极多节点时头像仍可辨识（配合滑杆放大查看） */
        const usableArea = Math.max((fullW - 2 * mX) * (fullH - mTop - mBot), 120 * 120);
        const symCover = Math.round(Math.max(26, Math.min(56,
            Math.sqrt(usableArea / (1.04 * Math.max(n0, 1))) - 4 - REL_MIN_GAP)));
        const symPlain = Math.round(Math.max(20, Math.min(42, symCover - 12)));   // 无封面首字圆仍小一号
        const dMax = symCover / 2 + 2;         // 最大视觉半径（半径 + 单侧描边外扩 2px）
        const cellMinW = dMax * 2 + REL_MIN_GAP;   // 最小格距（= 直径 + 4 + 16，与碰撞消解最小中心距同口径）
        const cellMinH = cellMinW + 8;             // 最小格高（额外留底部名字标签）
        /** 候选区域 (w,h) 能否以最小格距容纳全部节点 */
        const fits = (w, h) => {
            const aw = w - 2 * mX, ah = h - mTop - mBot;
            const c = Math.max(1, Math.floor(aw / cellMinW));
            return Math.ceil(n0 / c) * cellMinH <= ah;
        };
        // 候选布局区域从紧到宽，取第一个够用的；都不够则用最宽区域（后续碰撞消解兜底均摊）
        const cands = [[fullW / REL_ZMAX, fullH / REL_ZMAX], [fullW / 1.2, fullH / 1.2], [fullW, fullH]];
        let effW = cands[0][0], effH = cands[0][1];
        for (const [w, h] of cands) { effW = w; effH = h; if (fits(w, h)) break; }
        const availW = effW - 2 * mX, availH = Math.max(effH - mTop - mBot, 80);
        // 最优列数：按可用格数比例平衡纵横（使 cw/ch 尽量同时接近最小格距），并保证不超可用宽
        let cols = Math.max(1, Math.round(Math.sqrt(n0 * (availW / cellMinW) / Math.max(availH / cellMinH, 0.5))));
        cols = Math.max(1, Math.min(cols, Math.floor(availW / cellMinW) || 1));
        const rows = Math.ceil(n0 / cols);
        const cw = availW / cols, ch = availH / rows;
        // 抖动富余系数：格距恰为最小值时为 0（不抖动），超出最小值 0.6×dMax 后回到满幅 ±10%
        const jAmpX = Math.max(0, Math.min(1, (cw - cellMinW) / (0.6 * dMax)));
        const jAmpY = Math.max(0, Math.min(1, (ch - cellMinH) / (0.6 * dMax)));
        // 确定性洗牌格子顺序（避免相邻角色每次相同，同时保持可复现）
        const order = [];
        for (let i = 0; i < n0; i++) order.push(i);
        for (let i = n0 - 1; i > 0; i--) {
            const j = prand(i * 7919 + 13) % (i + 1);
            [order[i], order[j]] = [order[j], order[i]];
        }
        const cellOf = {};   // 节点 id → 格子序号
        cset.forEach((c, i) => { cellOf[String(c.id)] = order[i]; });
        /* 无头像角色：首字圆形占位——统一暖灰色（全站一致、非逐人异色），无描边，
           尺寸小于有封面节点（56→42），视觉退居次位不与封面头像争抢 */
        const AVATAR_COLOR = "#a39b8b";
        const initialOf = (nm) => { const t = (nm || "").trim(); return t ? t.charAt(0).toUpperCase() : "?"; };
        /* 先占位后换图：本批次未就绪的封面 URL 收集（渲染结束由调用方交给 preloadCovers 预载）；
           占位节点 symbolSize 一律按最终尺寸预留，换图只改形状/描边/标签——布局零抖动 */
        const pendingCovers = [];
        const nodes = cset.map(c => {
            const pos = layMap ? layMap[String(c.id)] : null;
            // 节点头像随「角色状态筛选」切换：所选状态有独立封面则用之，否则回退默认状态封面
            const sid = stateSel.get(c.id);
            let cover = c.cover;
            if (sid) {
                const st = (c.states || []).find(s => Number(s.id) === Number(sid));
                if (st && st.cover) cover = st.cover;
            }
            const hasCover = !!cover;   // 无封面 → 统一色首字圆形（替代灰色剪影）
            // 已预载成功的封面直接 image:// 渲染（内存缓存秒出）；未就绪先用首字圆形占位
            const coverUrl = hasCover ? imgUrl(cover) : "";
            const coverOk = hasCover && coverReady.has(coverUrl);
            if (hasCover && !coverOk) pendingCovers.push(coverUrl);
            const n = {
                id: String(c.id),
                name: c.name,
                symbol: coverOk ? "image://" + coverUrl : "circle",
                symbolSize: hasCover ? symCover : symPlain,   // 随数量级自适应缩小；无封面节点仍小一号
                itemStyle: coverOk ? {
                    borderColor: STATUS_COLOR[c.status] || STATUS_COLOR.unknown,
                    borderWidth: 4,
                    shadowBlur: 0,
                    shadowColor: "rgba(185,138,62,.75)",
                } : {
                    color: AVATAR_COLOR,
                    borderColor: "transparent",
                    borderWidth: 0,   // 无描边线条
                    shadowBlur: 0,
                },
                label: coverOk
                    ? { show: true, position: "bottom", ...nodeLabelStyle(12, "#4a3520"), formatter: c.name }
                    : {
                        show: true, position: "inside", color: "#fffdf6",
                        fontSize: 17, fontWeight: 600,
                        formatter: () => initialOf(c.name),
                    },
            };
            if (pos) {
                n.x = pos[0]; n.y = pos[1]; n.fixed = true;   // 恢复已保存的拖拽排布
            } else {
                // 格子中心 + 确定性抖动（幅度随格距富余度自适应，拥挤时为 0）：
                // 整体均匀铺满矩形，空间充裕时局部自然错落
                const k = cellOf[String(c.id)];
                const col = k % cols, row = Math.floor(k / cols);
                const jx = ((prand(c.id) % 200) / 1000 - 0.1) * jAmpX;
                const jy = ((prand(c.id + "#y") % 200) / 1000 - 0.1) * jAmpY;
                n.x = Math.round(-effW / 2 + mX + (col + 0.5 + jx) * cw);
                n.y = Math.round(-effH / 2 + mTop + (row + 0.5 + jy) * ch);
            }
            return n;
        });
        // 统一边 → ECharts 边：互向对仅一条线（手工方向优先）；灰显边虚线淡化
        const echartsEdges = [];
        const missingGray = new Map();   // 灰显边缺失端点 → 占位节点（角色已删除）
        visParts.forEach(p => {
            const e = p.edge;
            const m = p.manual;
            const src = m ? String(m.from_id) : String(e.aId);
            const tgt = m ? String(m.to_id) : String(e.bId);
            echartsEdges.push({
                source: src,
                target: tgt,
                lineStyle: e.gray
                    ? { color: "#b9b0a2", width: 1.5, opacity: 0.55, curveness: 0.12, type: "dashed" }
                    : { color: e.effColor, width: 2, opacity: 0.9, curveness: 0.12 },
                _parts: p,   // 悬停经 formatter 读取
            });
            if (e.gray) {
                [e.aId, e.bId].forEach((cid, i) => {
                    if (!cset.some(c => String(c.id) === String(cid)) && !missingGray.has(String(cid))) {
                        missingGray.set(String(cid), i === 0 ? e.aName : e.bName);
                    }
                });
            }
        });
        // 灰显边缺失端点的占位节点：沿画布底部排开（角色已删除，仅示意）
        const gNames = [...missingGray.entries()];
        gNames.forEach(([cid, nm], i) => {
            const step = (boxW - 2 * mX) / Math.max(gNames.length, 1);
            nodes.push({
                id: cid,
                name: nm,
                symbol: "circle",   // 已删除角色：灰调首字圆形（与正文节点的彩色首字同构，整体灰显）
                symbolSize: 48,
                itemStyle: { color: "#a89f92", borderColor: STATUS_COLOR.unknown, borderWidth: 3, opacity: 0.55 },
                label: { show: true, position: "bottom", ...nodeLabelStyle(11, "#8a7d6a"), formatter: nm,
                    // 已删除角色的名字放节点下方（弱化灰棕小字）：圆内不再放首字，避免与真实节点混淆
                    fontWeight: 400 },
                x: Math.round(-boxW / 2 + mX + step * (i + 0.5)),
                y: Math.round(boxH / 2 - 20),
                fixed: true,
            });
        });
        /* ---- 统一碰撞消解：网格坐标 / 已保存拖拽布局 / 底部灰显占位一视同仁，
           以「半径和 + REL_MIN_GAP」为最小中心间距迭代推开，边界钳制在画布内。
           幂等：已保存布局若无重叠则原样保留（用户手动排布不被无故打乱）；
           历史遗留的重叠布局（旧视口 / 旧版本保存）在此处自动散开。 */
        const rp = nodes.map(n => ({ x: n.x, y: n.y,
            r: (n.symbolSize || 48) / 2 + ((n.itemStyle || {}).borderWidth || 0) / 2 }));
        resolveOverlaps(rp, Math.max(boxW - 8, 100), Math.max(boxH - 8, 100), n0 > 400 ? 24 : 160);
        // 浮点写回（不取整）：取整会让成对节点损失最多 1px 间距、重新跌破安全阈值
        rp.forEach((p, i) => { nodes[i].x = p.x; nodes[i].y = p.y; });
        return {
            __coverUrls: pendingCovers,   // 先占位后换图：调用方渲染后交给 preloadCovers 预载
            animationDuration: 600,
            tooltip: {
                formatter: (p) => (p.dataType === "edge"
                    ? edgeTip(p.data._parts, cset)
                    : nodeTip(p.data, cset, visParts)),
            },
            series: [{
                type: "graph",
                layout: "none",      // 静态网格布局：坐标即最终位置，均匀铺满矩形且不漂移
                roam: "move",        // 平移浏览（拖拽空白处/触屏滑动）；缩放统一由滑杆控制并锚定中心
                draggable: true,     // 节点拖拽
                data: nodes,
                edges: echartsEdges,
            }],
        };
    }

    /** 渲染主图（按当前模式与选集） */
    function renderMain() {
        // 无角色：销毁实例并跳过（图表容器已由空状态隐藏）
        if (chars.length === 0) {
            if (chart) { chart.dispose(); chart = null; }
            return;
        }
        const base = activeChars();
        // 自定义选集不足 2 人：友好提示并回退到全部模式
        if (mode === "sel" && base.length < 2) {
            toast("自定义选集不足 2 名角色（角色可能已被移除），已切回全部角色网络图", "warn");
            applyMode("all");
            return;
        }
        if (typeof echarts === "undefined") {
            toast("图表库加载失败，请检查网络后刷新重试", "error");
            return;
        }
        if (!chart) {
            chart = echarts.init(chartEl);
            // 拖拽 / 平移结束后自动保存当前主图排布（按当前模式存到对应键；聚焦态不保存，避免污染完整布局）
            chart.getZr().on("mouseup", () => { if (!focusId) saveLayout(chart, layoutKey()); });
            // 滚轮缩放实时同步主图缩放控件状态
            bindZoomSync(chart, mainZoomState, document, "main");
            // 主题切换（html[data-theme] 变更）时重绘图谱：节点名称标签/描边色跟随主题 token
            if (window.MutationObserver) {
                new MutationObserver(() => renderMain()).observe(document.documentElement,
                    { attributes: true, attributeFilter: ["data-theme"] });
            }
        }
        const cset = focusId ? (focusCset(base) || base) : base;   // 聚焦态：TA + 邻居；角色已删等异常回退全集
        const visParts = activeEdges(cset);
        chartEl.classList.remove("hidden");
        // zoom/center 合并进首次 setOption（二段式会触发同款边界问题）。
        // 注意：单节点数据（聚焦零关系角色）下设置 center=[0,0] 会导致 ECharts graph
        // 视图 transform 异常、节点飞出画布（实测边界行为）——单节点时走默认视图即可
        const opt = buildOption(cset, visParts, focusId ? null : loadLayout(layoutKey()));
        if (cset.length > 1) {
            opt.series[0].zoom = mainZoomState.z / 100;   // 重绘后恢复当前缩放比例并锚定布局中心（节点始终铺满可视矩形、不逸出）
            opt.series[0].center = [0, 0];
        }
        chart.setOption(opt, true);   // true：整体替换，避免残留旧节点；聚焦态不恢复布局
        verifyNoOverlap(chart);       // 渲染后二次碰撞校验（兜底已保存布局 / 数据更新等场景）
        // 先占位后换图：未就绪封面后台预载，就绪后防抖重绘一次（走本函数常规链路，缩放/布局全保留）
        if ((opt.__coverUrls || []).length) preloadCovers(opt.__coverUrls, () => renderMain());
    }

    /**
     * 导出图谱为 PNG（保持当前可见布局 / 节点缩略图 / 连线颜色 / 文字标注，档案袋纸色底）
     * 画布分辨率跟随当前缩放倍率动态调整：放大导出分辨率同步提升，文字与节点细节更清晰
     * @param {object} zoomState 可选，当前缩放状态 {z}；不传时从实例读当前 zoom
     */
    function exportChart(inst, name, zoomState) {
        if (!inst) { toast("当前没有可导出的图谱", "warn"); return; }
        try {
            let z = zoomState ? clampZoom(zoomState.z) : 100;
            if (!zoomState) {
                const cur = (inst.getOption().series[0] || {}).zoom;
                if (cur != null) z = clampZoom(cur * 100);
            }
            const ratio = Math.max(2, Math.round(2 * z / 100 * 10) / 10);   // 100%→2 倍；150%→3 倍；下限 2 倍保证清晰
            const url = inst.getDataURL({ type: "png", pixelRatio: ratio, backgroundColor: relThemeColor("--paper", "#fbf7ec") });
            const a = document.createElement("a");
            a.href = url;
            a.download = safeName(name) + ".png";
            document.body.appendChild(a);
            a.click();
            a.remove();
            toast(`网络图已导出为 PNG 图片（缩放 ${z}%，分辨率 ${ratio} 倍）`);
        } catch (e) {
            toast("导出失败：" + (e && e.message ? e.message : "未知错误"), "error");
        }
    }

    /** 重置当前主图已保存排布并重新自动布局 */
    function resetLayout() {
        localStorage.removeItem(layoutKey());
        renderMain();
        toast("已重置当前图谱排布，可重新拖拽布局");
    }

    /* ====================================================================
       角色多选面板（自定义选集 / 全图子集预览共用，含搜索筛选）
       ==================================================================== */

    /**
     * 打开角色多选面板
     * @param {object} o { title, pre:[id], confirmText, onConfirm(ids:[number]) }
     * @returns {Promise} qmodal promise（可用于撤销面板时同步单选状态）
     */
    function openCharPicker(o) {
        const chosen = new Set((o.pre || []).map(String));
        const sorted = chars.slice().sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh"));
        return qmodal({
            title: o.title,
            xwide: true,
            html: `
                <div class="rel-pick-search">
                    <input class="inp" id="rel-pick-q" placeholder="搜索角色名称…">
                    <span class="rel-pick-count text-sm text-muted" id="rel-pick-cnt"></span>
                    <span class="rel-pick-ctl">
                        <button type="button" class="rel-pick-btn" id="rel-pick-all" title="勾选当前筛选结果中的全部角色">☑ 全选</button>
                        <button type="button" class="rel-pick-btn" id="rel-pick-none" title="取消全部勾选">☐ 全不选</button>
                    </span>
                </div>
                ${dimFilterHtml("pick")}
                <div class="rel-pick-list" id="rel-pick-list"></div>
                <p class="text-sm text-muted" style="margin:8px 2px 0;">至少勾选 <b>2 个</b>角色才能生成图谱；本操作仅为<b>视图筛选</b>，不会修改任何角色与关系数据。</p>`,
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                {
                    text: o.confirmText || "确认生成", value: 1, type: "primary",
                    validate: (panel) => {
                        if (chosen.size < 2) {
                            toast("请至少勾选 2 个角色才能生成图谱", "warn");
                            return false;
                        }
                        o.onConfirm(Array.from(chosen).map(Number));
                        return true;
                    },
                },
            ],
            onMount: (panel) => {
                const listBox = $("#rel-pick-list", panel);
                const qInp = $("#rel-pick-q", panel);
                const cntEl = $("#rel-pick-cnt", panel);
                let dimMatched = null;   // 四维合格角色 id 集（null = 未启用维度筛选）
                const dimsRoot = $("#pick-dims", panel);
                const msMap = new Map(sorted.map(c => [Number(c.id), (c.states || []).length]));
                const msOk = (x) => !dimMsOn(dimsRoot) || (msMap.get(Number(x.id)) || 0) > 1;
                const btnAll = $("#rel-pick-all", panel);
                const btnNone = $("#rel-pick-none", panel);
                let lastItems = [];   // 最近一次渲染的可见角色（同步按钮状态用）
                const updCnt = () => {
                    cntEl.textContent = "已选 " + chosen.size + " / " + sorted.length + " 人";
                };
                /* 全选/全不选按钮状态反馈：当前可见角色已全选 → 「全选」点亮金底；
                   当前可见角色全未选 → 「全不选」点亮深棕底 */
                const syncPickCtl = () => {
                    const vis = lastItems;
                    const allOn = vis.length > 0 && vis.every(x => chosen.has(String(x.id)));
                    const noneOn = vis.length > 0 && vis.every(x => !chosen.has(String(x.id)));
                    btnAll.classList.toggle("on-all", allOn);
                    btnNone.classList.toggle("on-none", noneOn);
                };
                const render = () => {
                    const kw = (qInp.value || "").trim().toLowerCase();
                    const items = sorted.filter(x =>
                        (!kw || (x.name || "").toLowerCase().includes(kw)) &&
                        (!dimMatched || dimMatched.has(Number(x.id))) && msOk(x));
                    // 已勾选角色置顶显示（勾选组/未勾选组各自保持名称序）——
                    // 重开面板编辑时已选角色优先可见，便于查看和调整
                    lastItems = items.filter(x => chosen.has(String(x.id)))
                        .concat(items.filter(x => !chosen.has(String(x.id))));
                    listBox.innerHTML = lastItems.map(c => `
                        <label class="rel-pick-item">
                            <input type="checkbox" class="rel-pick-chk" value="${c.id}" ${chosen.has(String(c.id)) ? "checked" : ""}>
                            <img class="rel-pick-cover" src="${imgUrl(c.cover)}" onerror="imgErr(this)" alt="">
                            <span style="flex:1;">${esc(c.name)}</span>
                            <span class="rel-pick-status" style="background:${STATUS_COLOR[c.status] || STATUS_COLOR.unknown};">${STATUS_MAP[c.status] || STATUS_MAP.unknown}</span>
                        </label>`).join("") || '<div class="text-muted" style="padding:12px;">没有匹配的角色</div>';
                    updCnt();
                    syncPickCtl();
                };
                qInp.addEventListener("input", render);
                bindDimFilter(dimsRoot, "pick", async (dims) => {
                    try {
                        dimMatched = await fetchDimMatched(dims, null);
                    } catch (e) {
                        dimMatched = null; toast("维度筛选失败，已恢复全量列表", "warn");
                    }
                    render();
                });
                // 「仅看多角色状态」勾选变化 → 立即重渲染（无需请求，states 随角色摘要已在本地）
                if (dimsRoot) dimsRoot.querySelector(".dim-ms-cb").addEventListener("change", render);
                // 勾选状态记入 chosen（搜索过滤重绘时不会丢失已选）
                listBox.addEventListener("change", (e) => {
                    const cb = e.target.closest(".rel-pick-chk");
                    if (!cb) return;
                    if (cb.checked) chosen.add(String(cb.value));
                    else chosen.delete(String(cb.value));
                    updCnt();
                    syncPickCtl();
                });
                // 全选：勾选当前搜索 / 维度筛选结果中的全部角色；全不选：清空全部勾选
                $("#rel-pick-all", panel).onclick = () => {
                    const kw = (qInp.value || "").trim().toLowerCase();
                    let n = 0;
                    sorted.forEach(x => {
                        if ((!kw || (x.name || "").toLowerCase().includes(kw)) &&
                            (!dimMatched || dimMatched.has(Number(x.id))) && msOk(x)) {
                            chosen.add(String(x.id)); n++;
                        }
                    });
                    render();
                    toast("已全选当前筛选结果（" + n + " 人，累计已选 " + chosen.size + " 人）", "ok");
                };
                $("#rel-pick-none", panel).onclick = () => {
                    const n = chosen.size;
                    chosen.clear();
                    render();
                    toast("已取消全部勾选（原已选 " + n + " 人）", "info");
                };
                render();
            },
        });
    }

    /** 打开自定义选集面板（确认后切换为选集模式并刷新图谱） */
    function openSelPanel() {
        return openCharPicker({
            title: "自定义选集 · 勾选参与图谱绘制的角色",
            pre: selIds,
            confirmText: "确认生成专属子图谱",
            onConfirm: (ids) => {
                selIds = ids;
                localStorage.setItem(KEYS.sel, JSON.stringify(ids));
                applyMode("sel");
            },
        });
    }

    /** 打开角色状态筛选面板：为当前图谱内各角色指定使用的角色状态
     *  （时间线 / 平行世界变体数据隔离；缺省=各角色默认状态；纯视图筛选不改数据） */
    function openStatePanel() {
        const cset = activeChars();
        if (!cset.length) { toast("当前图谱中没有角色", "warn"); return; }
        const sorted = cset.slice().sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh"));
        qmodal({
            title: "角色状态筛选",
            wide: true,
            html: `
                <p class="text-sm text-muted" style="margin:0 0 10px;">为当前图谱内的每个角色指定使用哪一套<b>角色状态</b>的人际关系数据渲染
                （少年时期 / 成年 / 黑化结局 / 平行世界A线…）。不同状态下的关系连线、好感数值<b>完全独立展示</b>；
                缺省为各角色<b>默认状态</b>。本操作仅影响图谱<b>展示</b>，不会改动数据库中的任何关系数据。</p>
                <div class="rel-pick-search">
                    <input class="inp" id="state-q" placeholder="搜索角色名称…">
                    <span class="rel-pick-count text-sm text-muted" id="state-cnt"></span>
                </div>
                ${dimFilterHtml("state")}
                <div class="rel-state-list" id="rel-state-list"></div>`,
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                {
                    text: "应用并刷新图谱", value: 1, type: "primary",
                    validate: (panel) => {
                        $$(".rel-state-row select", panel).forEach(sel => {
                            const cid = +sel.dataset.cid;
                            if (!sel.value) stateSel.delete(cid);
                            else stateSel.set(cid, +sel.value);
                        });
                        renderMain();
                        toast("已按所选角色状态刷新图谱（仅影响展示，不修改数据）");
                        return true;
                    },
                },
            ],
            onMount: (panel) => {
                const listBox = $("#rel-state-list", panel);
                const dimsRoot = $("#state-dims", panel);
                const qInp = $("#state-q", panel);
                const cntEl = $("#state-cnt", panel);
                const msMap = new Map(sorted.map(c => [Number(c.id), (c.states || []).length]));
                let dimMatched = null;   // 四维合格角色 id 集（null = 未启用维度筛选）
                const render = () => {
                    // 与子集预览 / 列表筛选同款：搜索词与四维筛选、多状态勾选叠加生效
                    const kw = (qInp.value || "").trim().toLowerCase();
                    const items = sorted.filter(c =>
                        (!kw || (c.name || "").toLowerCase().includes(kw)) &&
                        (!dimMatched || dimMatched.has(Number(c.id))) &&
                        (!dimMsOn(dimsRoot) || (msMap.get(Number(c.id)) || 0) > 1));
                    if (cntEl) cntEl.textContent = "显示 " + items.length + " / " + sorted.length + " 人";
                    listBox.innerHTML = (items.map(c => {
                        const sts = statesOf(c);
                        const cur = stateSel.has(c.id) ? Number(stateSel.get(c.id)) : defaultStateOf(c);
                        const def = defaultStateOf(c);
                        const opts = '<option value="">默认状态' + (sts.find(s => Number(s.id) === def) ?
                            "（" + esc((sts.find(s => Number(s.id) === def) || {}).name || "默认状态") + "）" : "") + "</option>" +
                            sts.map(s => `<option value="${s.id}" ${Number(s.id) === cur ? "selected" : ""}>${esc(s.name)}${Number(s.id) === def ? "（默认）" : ""}</option>`).join("");
                        return `<div class="rel-state-row">
                            <img class="rel-pick-cover" src="${imgUrl(c.cover)}" onerror="imgErr(this)" alt="">
                            <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(c.name)}</span>
                            <select class="inp inp-sm" data-cid="${c.id}" style="max-width:200px;">${opts}</select>
                        </div>`;
                    }).join("") || '<div class="text-muted" style="padding:12px;">没有匹配的角色</div>') +
                        (sorted.length - items.length > 0
                            ? `<div class="text-xs text-muted" style="padding:8px 4px;">已按筛选条件隐藏 ${sorted.length - items.length} 个角色（其状态指定保持不变）</div>`
                            : "");
                };
                qInp.addEventListener("input", render);
                bindDimFilter(dimsRoot, "state", async (dims) => {
                    try {
                        dimMatched = await fetchDimMatched(dims, null);
                    } catch (e) {
                        dimMatched = null; toast("维度筛选失败，已恢复全量列表", "warn");
                    }
                    render();
                });
                if (dimsRoot) dimsRoot.querySelector(".dim-ms-cb").addEventListener("change", render);
                render();
            },
        });
    }

    /* ====================================================================
       关系列表筛选：按角色（单个/多个）+ 四维维度组合过滤下方列表
       （查看所选角色的全部好感信息——TA 对别人 / 别人对 TA，由统一边天然双向呈现）
       ==================================================================== */

    const listFilter = { ids: new Set(), dims: { tags: [], groups: [], worlds: [], collections: [] } };   // 会话内有效

    /** 当前筛选是否启用（任一角色或维度条件存在） */
    function listFilterActive() {
        return listFilter.ids.size > 0 || Object.keys(listFilter.dims).some(k => listFilter.dims[k].length);
    }

    /** 计算筛选目标角色集：T = 显式所选角色 ∩ 维度合格集（各自为空则视为不限） */
    async function listFilterTargets() {
        let dimMatched = null;
        if (Object.keys(listFilter.dims).some(k => listFilter.dims[k].length)) {
            dimMatched = await fetchDimMatched(listFilter.dims, null);
        }
        if (listFilter.ids.size && dimMatched) {
            const t = new Set([...listFilter.ids].filter(id => dimMatched.has(id)));
            return t;
        }
        if (listFilter.ids.size) return new Set(listFilter.ids);
        return dimMatched;
    }

    /** 打开关系列表筛选面板：搜索 + 角色多选 + 四维筛选（与子集预览 / 状态筛选同款组件） */
    function openListFilterPanel() {
        const chosen = new Set([...listFilter.ids].map(String));
        const sorted = chars.slice().sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh"));
        return qmodal({
            title: "筛选关系列表",
            xwide: true,
            html: `
                <p class="text-sm text-muted" style="margin:0 0 10px;">按角色和 / 或维度筛选下方关系列表：选中角色后显示<b>这些角色的全部好感信息</b>（TA 对别人 / 别人对 TA 双向呈现，支持多选）；
                维度筛选用于缩小候选范围，可与角色选择<b>组合使用</b>。不选任何条件 = 显示全部。</p>
                <div class="rel-pick-search">
                    <input class="inp" id="rel-lf-q" placeholder="搜索角色名称…">
                    <span class="rel-pick-count text-sm text-muted" id="rel-lf-cnt"></span>
                    <span class="rel-pick-ctl">
                        <button type="button" class="rel-pick-btn" id="rel-lf-all" title="勾选当前筛选结果中的全部角色">☑ 全选</button>
                        <button type="button" class="rel-pick-btn" id="rel-lf-none" title="取消全部勾选">☐ 全不选</button>
                    </span>
                </div>
                ${dimFilterHtml("lf")}
                <div class="rel-pick-list" id="rel-lf-list"></div>`,
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                { text: "清除筛选（显示全部）", value: 2, type: "ghost" },
                {
                    text: "应用筛选", value: 1, type: "primary",
                    validate: async (panel) => {
                        listFilter.ids = new Set([...chosen].map(Number));
                        listFilter.dims = collectDims(panel, "lf");
                        await applyListFilter();
                        return true;
                    },
                },
            ],
            onMount: (panel) => {
                const listBox = $("#rel-lf-list", panel);
                const qInp = $("#rel-lf-q", panel);
                const cntEl = $("#rel-lf-cnt", panel);
                const dimsRoot = $("#lf-dims", panel);
                const msMap = new Map(sorted.map(c => [Number(c.id), (c.states || []).length]));
                const msOk = (x) => !dimMsOn(dimsRoot) || (msMap.get(Number(x.id)) || 0) > 1;
                let dimMatched = null;
                const btnAll = $("#rel-lf-all", panel);
                const btnNone = $("#rel-lf-none", panel);
                let lastItems = [];   // 最近一次渲染的可见角色（同步按钮状态用）
                const updCnt = () => {
                    cntEl.textContent = "已选 " + chosen.size + " 人";
                };
                /* 全选/全不选按钮状态反馈（与自定义选集弹窗同款） */
                const syncPickCtl = () => {
                    const vis = lastItems;
                    const allOn = vis.length > 0 && vis.every(x => chosen.has(String(x.id)));
                    const noneOn = vis.length > 0 && vis.every(x => !chosen.has(String(x.id)));
                    btnAll.classList.toggle("on-all", allOn);
                    btnNone.classList.toggle("on-none", noneOn);
                };
                const render = () => {
                    const kw = (qInp.value || "").trim().toLowerCase();
                    const items = sorted.filter(x =>
                        (!kw || (x.name || "").toLowerCase().includes(kw)) &&
                        (!dimMatched || dimMatched.has(Number(x.id))) && msOk(x));
                    // 已勾选角色置顶显示（与自定义选集弹窗同款逻辑）
                    lastItems = items.filter(x => chosen.has(String(x.id)))
                        .concat(items.filter(x => !chosen.has(String(x.id))));
                    listBox.innerHTML = lastItems.map(c => `
                        <label class="rel-pick-item">
                            <input type="checkbox" class="rel-pick-chk" value="${c.id}" ${chosen.has(String(c.id)) ? "checked" : ""}>
                            <img class="rel-pick-cover" src="${imgUrl(c.cover)}" onerror="imgErr(this)" alt="">
                            <span style="flex:1;">${esc(c.name)}</span>
                            <span class="rel-pick-status" style="background:${STATUS_COLOR[c.status] || STATUS_COLOR.unknown};">${STATUS_MAP[c.status] || STATUS_MAP.unknown}</span>
                        </label>`).join("") || '<div class="text-muted" style="padding:12px;">没有匹配的角色</div>';
                    updCnt();
                    syncPickCtl();
                };
                qInp.addEventListener("input", render);
                bindDimFilter(dimsRoot, "lf", async (dims) => {
                    try {
                        dimMatched = await fetchDimMatched(dims, null);
                    } catch (e) {
                        dimMatched = null; toast("维度筛选失败，已恢复全量列表", "warn");
                    }
                    render();
                });
                if (dimsRoot) dimsRoot.querySelector(".dim-ms-cb").addEventListener("change", render);
                listBox.addEventListener("change", (e) => {
                    const cb = e.target.closest(".rel-pick-chk");
                    if (!cb) return;
                    if (cb.checked) chosen.add(String(cb.value));
                    else chosen.delete(String(cb.value));
                    updCnt();
                    syncPickCtl();
                });
                // 全选：勾选当前搜索 / 维度筛选结果中的全部角色；全不选：清空全部勾选
                $("#rel-lf-all", panel).onclick = () => {
                    const kw = (qInp.value || "").trim().toLowerCase();
                    let n = 0;
                    sorted.forEach(x => {
                        if ((!kw || (x.name || "").toLowerCase().includes(kw)) &&
                            (!dimMatched || dimMatched.has(Number(x.id))) && msOk(x)) {
                            chosen.add(String(x.id)); n++;
                        }
                    });
                    render();
                    toast("已全选当前筛选结果（" + n + " 人，累计已选 " + chosen.size + " 人）", "ok");
                };
                $("#rel-lf-none", panel).onclick = () => {
                    const n = chosen.size;
                    chosen.clear();
                    render();
                    toast("已取消全部勾选（原已选 " + n + " 人）", "info");
                };
                render();
            },
        }).then(v => {
            if (v === 2) {   // 清除筛选
                listFilter.ids = new Set();
                listFilter.dims = { tags: [], groups: [], worlds: [], collections: [] };
                applyListFilter();
            }
        });
    }

    /** 应用列表筛选：重渲染列表并更新标题区摘要（异步：需后端判定维度合格集） */
    async function applyListFilter() {
        const targets = await listFilterTargets();
        renderList(targets);
        updateFilterTip(targets);
    }

    /** 标题区筛选摘要（含一键清除） */
    function updateFilterTip(targets) {
        const tip = $("#rel-list-filter-tip");
        if (!tip) return;
        if (!listFilterActive()) { tip.classList.add("hidden"); tip.innerHTML = ""; return; }
        const parts = [];
        if (listFilter.ids.size) parts.push("角色 " + listFilter.ids.size + " 个");
        DIM_DEFS.forEach(d => {
            if (listFilter.dims[d.key].length) parts.push(d.label.replace(/^\S+\s/, "") + " " + listFilter.dims[d.key].length + " 项");
        });
        const n = targets ? targets.size : chars.length;
        tip.innerHTML = `已筛选：${esc(parts.join(" · "))}（命中 ${n} 个角色）<button type="button" id="rel-filter-clear" title="清除筛选，显示全部">✕ 清除</button>`;
        tip.classList.remove("hidden");
        const clearBtn = $("#rel-filter-clear");
        if (clearBtn) clearBtn.onclick = () => {
            listFilter.ids = new Set();
            listFilter.dims = { tags: [], groups: [], worlds: [], collections: [] };
            applyListFilter();
        };
    }

    /* ====================================================================
       临时子集预览弹窗（全图快速截取 / 故事分组快捷生成共用）
       ==================================================================== */

    /**
     * 打开临时子集预览弹窗：仅含选中角色及其内部关系
     * 特点：布局不持久保存、独立于主图谱、关闭后主图谱不变
     * @param {Array} cset    角色数组（已过滤）
     * @param {string} title  弹窗标题（同时用作导出文件名）
     * @param {string} sub    说明文字
     */
    function openSubGraphModal(cset, title, sub) {
        const visParts = activeEdges(cset);
        const uid = "sub" + (++zoomUidSeq);
        const zoomState = { z: 100 };   // 预览弹窗独立缩放状态（默认 100%）
        openModal({
            title: title || "子集预览网络图",
            xwide: true,
            html: `
                <p class="text-sm text-muted" style="margin:0 0 10px;">${sub || esc("")}</p>
                <div class="flex items-center gap-2 mb-2" style="flex-wrap:wrap">
                    ${zoomBoxHTML(uid)}
                </div>
                <div class="rel-sub-chart" id="rel-sub-chart"></div>
                <div class="rel-hint" style="margin-top:10px;">提示：可拖拽节点、滚轮缩放、悬浮查看关系备注；上方缩放控件与滚轮状态实时同步，仅改变视图比例（10%-150%），导出 PNG 分辨率随缩放同步调整；本预览内的布局调整<b>不会保存</b>，关闭后主图谱保持不变。</div>`,
            onMount: (panel) => {
                const inst = echarts.init($("#rel-sub-chart", panel));
                // zoom 合并进首次 setOption；单节点数据不设 center/zoom（ECharts 边界行为，同 renderMain）
                const subChartEl = $("#rel-sub-chart", panel);
                const subOpt = buildOption(cset, visParts, null, subChartEl);   // layMap=null：不恢复、不持久布局；按弹窗容器尺寸计算网格
                if (cset.length > 1) subOpt.series[0].zoom = zoomState.z / 100;
                inst.setOption(subOpt, true);
                verifyNoOverlap(inst);   // 渲染后二次碰撞校验（同主图）
                // 先占位后换图（同主图）：预载就绪后按最新缩放状态重建 option 整体替换
                if ((subOpt.__coverUrls || []).length) {
                    preloadCovers(subOpt.__coverUrls, () => {
                        if (inst.isDisposed()) return;   // 弹窗已关闭则跳过
                        const o2 = buildOption(cset, visParts, null, subChartEl);
                        if (cset.length > 1) o2.series[0].zoom = zoomState.z / 100;
                        inst.setOption(o2, true);
                        verifyNoOverlap(inst);
                    });
                }
                bindZoom(panel, uid, () => inst, zoomState);
                bindZoomSync(inst, zoomState, panel, uid);
                const foot = $(".modal-foot", panel);
                const bExp = document.createElement("button");
                bExp.className = "btn";
                bExp.textContent = "导出 PNG";
                bExp.onclick = () => exportChart(inst, title || "子集预览网络图", zoomState);
                const bClose = document.createElement("button");
                bClose.className = "btn btn-outline";
                bClose.textContent = "关闭";
                bClose.onclick = () => {
                    const m = bClose.closest(".modal-mask");
                    if (m) closeModal(m);
                };
                foot.appendChild(bExp);
                foot.appendChild(bClose);
            },
        });
    }

    /* ====================================================================
       按故事分组快速生成图谱（第四种快捷入口，实时读取最新分组成员）
       ==================================================================== */

    async function openGroupPicker() {
        let groups = [];
        try {
            groups = await api("/api/groups");
        } catch (e) {
            toast(e.message, "error");
            return;
        }
        if (!groups || !groups.length) {
            toast("还没有可用故事分组，请先创建分组并把角色归入分组", "warn");
            return;
        }
        const sorted = groups.slice().sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh"));
        let chosen = null;      // 面板内当前选择的分组
        qmodal({
            title: "按故事分组快速生成图谱",
            xwide: true,
            html: `
                <div class="rel-pick-search">
                    <input class="inp" id="rel-grp-q" placeholder="搜索分组名称…">
                </div>
                <div class="rel-pick-list" id="rel-grp-list"></div>
                <p class="text-sm text-muted" style="margin:8px 2px 0;">选择任意故事分组后，将<b>实时读取该分组最新成员</b>并生成组内专属关系网络图；组外角色与连线自动屏蔽，不影响数据库数据。</p>`,
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                {
                    text: "生成专属图谱", value: 1, type: "primary",
                    validate: async () => {
                        if (!chosen) { toast("请先选择一个故事分组", "warn"); return false; }
                        let members = [];
                        try {
                            // 每次生成都实时取最新分组成员（角色新增/移出分组后自动同步）
                            members = await api("/api/characters?groups=" + chosen.id) || [];
                        } catch (e) {
                            toast(e.message, "error");
                            return false;
                        }
                        if (members.length < 2) {
                            toast("当前分组角色不足两人，无法生成关系图", "warn");
                            return false;
                        }
                        openSubGraphModal(
                            members,
                            "分组「" + chosen.name + "」关系网络图",
                            "当前展示故事分组「" + esc(chosen.name) + "」内部 " + members.length + " 个角色及其相互之间的关系（实时成员）。"
                        );
                        return true;
                    },
                },
            ],
            onMount: (panel) => {
                const listBox = $("#rel-grp-list", panel);
                const qInp = $("#rel-grp-q", panel);
                const render = () => {
                    const kw = (qInp.value || "").trim().toLowerCase();
                    const items = sorted.filter(g => !kw || (g.name || "").toLowerCase().includes(kw));
                    listBox.innerHTML = items.map(g => `
                        <label class="rel-pick-item">
                            <input type="radio" name="rel-grp-r" class="rel-grp-rad" value="${g.id}" ${chosen && String(chosen.id) === String(g.id) ? "checked" : ""}>
                            <span style="flex:1;">${esc(g.name)}</span>
                            <span class="rel-pick-status" style="background:${g.cnt < 2 ? "#b9b9b9" : "#3d8b5e"};">${g.cnt} 人</span>
                        </label>`).join("") || '<div class="text-muted" style="padding:12px;">没有匹配的分组</div>';
                };
                listBox.addEventListener("change", (e) => {
                    const rad = e.target.closest(".rel-grp-rad");
                    if (!rad) return;
                    chosen = sorted.find(g => String(g.id) === String(rad.value)) || null;
                });
                qInp.addEventListener("input", render);
                render();
            },
        });
    }

    /* ---------------- 关系列表渲染 ---------------- */

    /** 渲染关系列表：手工项在前（存量数据只读展示，仅可改连线颜色）；
        派生项（🔗 档案好感）按当前排序偏好排列（默认按配对键平铺 / 按好感分值升降序 + 名次序号），
        每条好感记录独立展示，支持就地编辑/删除（直接操作档案数据）。
        @param {Set<number>} [targets] 列表筛选目标角色集（提供时仅显示任一端命中的统一边——
        统一边天然双向聚合，故「TA 对别人 / 别人对 TA」全部涵盖） */
    function renderList(targets) {
        const visible = targets ? edges.filter(e => targets.has(Number(e.aId)) || targets.has(Number(e.bId))) : edges;
        const manualItem = (e) => {
            const m = e.manual;
            const isBi = !!m.bidirectional;
            const arrow = isBi ? "↔" : "→";
            const fromN = m.from_id === e.aId ? e.aName : e.bName;
            const toN = m.from_id === e.aId ? e.bName : e.aName;
            const desc = m.description || "";
            const stLabel = relStateLabel(m);
            const toStLabel = relToStateLabel(m);
            const grayNote = e.gray ? '<span class="rel-state-tag" title="对方角色已删除">对方已删除</span>' : "";
            // 灰显边（对方已删除）不挂链接，避免跳到 404
            const fromL = e.gray ? esc(fromN) : charLink(e.aId, fromN);
            const toL = e.gray ? esc(toN) : charLink(e.bId, toN);
            return `<div class="rel-line-item"${e.gray ? ' style="opacity:.55;"' : ""}>
                <input type="color" class="rel-color-input" data-rcolor="${m.id}" data-rtype="manual"
                       value="${esc(e.effColor)}" style="background:${e.effColor}"
                       title="点击修改连线颜色（实时同步到网络图与列表）">
                <span style="flex:1;">${fromL}${stLabel} ${arrow} ${toL}${toStLabel}${grayNote}<span class="text-muted">：${esc(desc)}</span></span>
            </div>`;
        };
        // 派生项先摊平为独立行（保留来源边与方向），再按排序偏好排序
        const derivedRows = [];
        visible.filter(e => e.derived).forEach(e => {
            (e.derived.a2b || []).forEach(r => derivedRows.push({ e, fromId: e.aId, toId: e.bId, r }));
            (e.derived.b2a || []).forEach(r => derivedRows.push({ e, fromId: e.bId, toId: e.aId, r }));
        });
        if (listSort !== "default") {
            const dir = listSort === "desc" ? -1 : 1;
            const otherName = (row) => (row.fromId === row.e.aId ? row.e.bName : row.e.aName) || "";
            derivedRows.sort((A, B) => {
                const d = ((Number(A.r.value) || 0) - (Number(B.r.value) || 0)) * dir;
                if (d) return d;
                return otherName(A).localeCompare(otherName(B), "zh");   // 同分按对方角色名稳定排列
            });
        }
        const rowHtml = (row, i) =>
            derivedItemHtml(row.e, row.fromId, row.toId, row.r, listSort === "default" ? 0 : i + 1);

        /* 分组渲染：type=按关系类型（恋人/家人…，手工存量单列一组）；pair=按角色配对 A-Z。
           折叠组复用 .edit-grp 卡片样式；组内条目保持排序后的相对顺序 */
        let html;
        if (listGroup === "none") {
            html = visible.filter(e => e.manual).map(manualItem).join("") +
                derivedRows.map((row, i) => rowHtml(row, i)).join("");
        } else {
            const groups = new Map();   // key → { label, items[] }
            const push = (key, label, s) => {
                if (!groups.has(key)) groups.set(key, { label, items: [] });
                groups.get(key).items.push(s);
            };
            if (listGroup === "type") {
                visible.filter(e => e.manual).forEach(e => push("manual", "✋ 手工存量关系", manualItem(e)));
                derivedRows.forEach((row, i) => {
                    const g = row.r.rel_group || "其他";
                    push("g:" + g, "【" + g + "】", rowHtml(row, i));
                });
            } else {   // pair：以「两个角色名按拼音序」为组键，组名 A — B
                const pairOf = (n1, n2) => {
                    const t = [n1 || "?", n2 || "?"].sort((a, b) => a.localeCompare(b, "zh"));
                    return { key: t[0] + "⇄" + t[1], label: t[0] + " — " + t[1] };
                };
                visible.filter(e => e.manual).forEach(e => {
                    const p = pairOf(e.aName, e.bName);
                    push(p.key, p.label, manualItem(e));
                });
                derivedRows.forEach((row, i) => {
                    const fromN = row.fromId === row.e.aId ? row.e.aName : row.e.bName;
                    const toN = row.fromId === row.e.aId ? row.e.bName : row.e.aName;
                    const p = pairOf(fromN, toN);
                    push(p.key, p.label, rowHtml(row, i));
                });
            }
            const keys = [...groups.keys()].sort((a, b) => groups.get(a).label.localeCompare(groups.get(b).label, "zh"));
            html = keys.map(k => {
                const g = groups.get(k);
                return '<details class="edit-grp rel-grp" open>' +
                    '<summary>' + esc(g.label) +
                    '<span class="edit-grp-tip">' + g.items.length + ' 条</span>' +
                    '<span class="chev">›</span></summary>' +
                    '<div class="edit-grp-body rel-grp-body">' + g.items.join("") + '</div></details>';
            }).join("");
        }
        listEl.innerHTML = html ||
            (listFilterActive()
                ? '<div class="text-muted" style="padding:12px;">没有符合当前筛选条件的关系条目（可点标题区「✕ 清除」恢复全部）</div>'
                : "");
    }

    /** 派生项（档案好感单条记录）列表 HTML：名次徽章（仅排序时）+ 🔗 徽章 + 双方 + 分组 + 好感值 + 备注 + 就地编辑/删除 */
    /** 角色名 → 档案详情深链（/relations 页无抽屉，走 /?open= 全页跳转，与世界观点位行为一致） */
    function charLink(cid, name) {
        return `<a class="rel-char-link" href="/?open=${cid}" title="打开「${esc(name || "?")}」的角色档案详情">${esc(name || "?")}</a>`;
    }

    /** 好感迷你双向条（P2-1）：-100~100，中点为 0；正向金棕向右、负向灰蓝向左；纯展示不改数据 */
    function affMeterHtml(v) {
        const n = Math.max(-100, Math.min(100, Number(v) || 0));
        const title = `好感度 ${n}（区间 -100~100）`;
        if (n === 0) return `<span class="aff-meter" title="${title}"><i class="aff-meter-zero"></i></span>`;
        const dir = n > 0 ? "left:50%;" : "right:50%;";
        const color = n > 0 ? "var(--gold)" : "#7d93a8";
        return `<span class="aff-meter" title="${title}"><i class="aff-meter-zero"></i>` +
            `<i style="${dir}width:${Math.abs(n) / 2}%;background:${color};"></i></span>`;
    }

    function derivedItemHtml(e, fromId, toId, r, rank) {
        const fromN = fromId === e.aId ? e.aName : e.bName;
        const toN = fromId === e.aId ? e.bName : e.aName;
        const bi = !!e.effBidirectional;
        const arrow = bi ? "↔" : "→";
        const note = r.note ? `<span class="text-muted">：${esc(r.note)}</span>` : '<span class="text-muted">：（无备注）</span>';
        const stLabel = affStateLabel(r, fromId);
        const toStLabel = affToStateLabel(r, toId);
        // 名次徽章：仅在按好感排序时显示（默认排序 rank=0 不渲染）
        const rankHtml = rank > 0
            ? `<span class="rel-rank-badge" title="按好感分值排序后的名次">${rank}</span>`
            : "";
        return `<div class="rel-line-item" data-aid="${r.aid}">
            <input type="color" class="rel-color-input" data-rcolor-pair="${e.pairKey}" data-rtype="derived"
                   value="${esc(e.effColor)}" style="background:${e.effColor}"
                   title="点击修改连线颜色（作用于该角色对的整体连线，实时同步网络图；右键恢复默认配色）">
            <span style="flex:1;">${rankHtml}🔗 <b>档案好感</b> ${charLink(fromId, fromN)}${stLabel} ${arrow} ${charLink(toId, toN)}${toStLabel}【${esc(r.rel_group || "其他")}】好感${affMeterHtml(r.value)}<b>${r.value}</b> 分${note}</span>
            <span class="rel-acts flex gap-2">
                <button class="btn btn-outline btn-xs inline-flex-item" data-edit-only data-act="aff-edit" data-aid="${r.aid}">编辑</button>
                <button class="btn btn-outline btn-xs inline-flex-item" data-edit-only data-act="aff-del" data-aid="${r.aid}">删除</button>
            </span>
        </div>`;
    }

    /* ---------------- 派生项（档案好感）就地增删改：直接操作 affections 源数据 ---------------- */

    /** 在统一边中按 aid 定位好感记录（返回 {edge, rec, fromId, toId}） */
    function findAff(aid) {
        for (const e of edges) {
            const d = e.derived || {};
            for (const r of (d.a2b || [])) if (r.aid === aid) return { edge: e, rec: r, fromId: e.aId, toId: e.bId };
            for (const r of (d.b2a || [])) if (r.aid === aid) return { edge: e, rec: r, fromId: e.bId, toId: e.aId };
        }
        return null;
    }

    /** 就地编辑派生项：好感度 / 备注 / 关系分组（PUT /api/affections/<aid>，即档案源数据） */
    function editAff(aid) {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        const hit = findAff(aid);
        if (!hit) { toast("未找到该好感记录", "error"); return; }
        const { rec, fromId, toId } = hit;
        const fromC = chars.find(x => String(x.id) === String(fromId));
        const toC = chars.find(x => String(x.id) === String(toId));
        let groups = window.affGroupNames ? window.affGroupNames() : [];
        if (rec.rel_group && !groups.includes(rec.rel_group)) {
            groups = [...groups, rec.rel_group];   // 历史遗留分组（词表外）纳入下拉，保证可回显
        }
        const ctxLine = `${esc(fromC ? fromC.name : "?")} → ${esc(toC ? toC.name : "?")}` +
            (rec.stateName ? `（状态：${esc(rec.stateName)}）` : "");
        qmodal({
            title: "编辑档案好感记录",
            html: `
                <p class="text-sm text-muted" style="margin:0 0 10px;">${ctxLine}<br>本操作直接修改角色档案中的人际关系数据（编辑抽屉下次打开即所见）。</p>
                <div class="flex gap-3 items-center mt-2" style="flex-wrap:wrap;">
                    <label class="lbl" style="margin:0;">好感度
                        <input id="qa-val" type="number" min="-100" max="100" class="inp inp-sm" style="width:110px" value="${rec.value}">
                    </label>
                    <label class="lbl" style="margin:0;">关系分组
                        <select id="qa-grp" class="inp inp-sm">${groups.map(g => `<option value="${esc(g)}"${g === (rec.rel_group || "其他") ? " selected" : ""}>${esc(g)}</option>`).join("")}</select>
                    </label>
                </div>
                <label class="lbl mt-3">备注</label>
                <input id="qa-note" class="inp mt-1" maxlength="120" value="${esc(rec.note || "")}" placeholder="可留空">`,
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                {
                    text: "保存修改", value: 1, type: "primary",
                    validate: async (panel) => {
                        const v = Number($("#qa-val", panel).value);
                        if (!Number.isFinite(v) || v < -100 || v > 100) {
                            toast("好感度仅允许 -100 至 100 的整数", "warn");
                            return false;
                        }
                        try {
                            await api("/api/affections/" + aid, {
                                method: "PUT",
                                body: { value: v, note: $("#qa-note", panel).value.trim(), rel_group: $("#qa-grp", panel).value },
                            }, "aff-edit-" + aid);
                            toast("已更新好感记录（档案数据同步生效）");
                            await loadAll();
                            return true;
                        } catch (e) {
                            toast(e.message, "error");
                            return false;
                        }
                    },
                },
            ],
        });
    }

    /** 就地删除派生项：删除档案中的这条好感记录（DELETE /api/affections/<aid>） */
    function delAff(aid) {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        const hit = findAff(aid);
        const who = hit ? `${hit.rec.rel_group || "其他"} ${hit.rec.value} 分` : "";
        qmodal({
            title: "删除档案好感记录",
            html: `<p>确定删除角色档案中的这条好感记录吗？（${esc(who)}）</p>
                   <p class="text-sm text-muted">删除后角色编辑抽屉中将不再显示该条人际关系；此操作不移入回收站。</p>`,
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                {
                    text: "删除", value: 1, type: "danger",
                    validate: async () => {
                        try {
                            await api("/api/affections/" + aid, { method: "DELETE" }, "aff-del-" + aid);
                            toast("好感记录已删除（档案数据同步生效）");
                            await loadAll();
                            return true;
                        } catch (e) {
                            toast(e.message, "error");
                            return false;
                        }
                    },
                },
            ],
        });
    }

    /** ＋ 添加好感记录：双下拉（起始角色+所属状态、目标角色+指向状态）+ 分组/好感度/备注
        （POST /api/affections 直接建档；目标角色下拉排除已软删除角色） */
    function openAffAdd() {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        const opts = charOptions("");
        const groups = window.affGroupNames ? window.affGroupNames() : [];
        qmodal({
            title: "添加好感记录",
            wide: true,
            html: `
                <div class="flex gap-3 items-center" style="flex-wrap:wrap;">
                    <div>
                        <label class="lbl">发起角色</label>
                        <select id="qaa-from" class="inp">${opts}</select>
                    </div>
                    <div id="qaa-from-state-box" class="hidden">
                        <label class="lbl">所属状态</label>
                        <select id="qaa-from-state" class="inp"></select>
                    </div>
                    <div>
                        <label class="lbl">目标角色</label>
                        <select id="qaa-to" class="inp">${opts}</select>
                    </div>
                    <div id="qaa-to-state-box" class="hidden">
                        <label class="lbl">指向状态</label>
                        <select id="qaa-to-state" class="inp"></select>
                    </div>
                </div>
                <div class="flex gap-3 items-center mt-3" style="flex-wrap:wrap;">
                    <label class="lbl" style="margin:0;">关系分组
                        <select id="qaa-grp" class="inp inp-sm">${groups.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join("")}</select>
                    </label>
                    <label class="lbl" style="margin:0;">好感度
                        <input id="qaa-val" type="number" min="-100" max="100" class="inp inp-sm" style="width:110px" value="50">
                    </label>
                </div>
                <label class="lbl mt-3">备注</label>
                <input id="qaa-note" class="inp mt-1" maxlength="120" placeholder="可留空">
                <p class="text-sm text-muted" style="margin:10px 2px 0;">创建后该记录归属角色档案（编辑抽屉下次打开即所见），并在网络图与本列表中即时出现。</p>`,
            onMount: (panel) => {
                const fSel = $("#qaa-from", panel), tSel = $("#qaa-to", panel);
                const fBox = $("#qaa-from-state-box", panel), fSt = $("#qaa-from-state", panel);
                const tBox = $("#qaa-to-state-box", panel), tSt = $("#qaa-to-state", panel);
                const syncSt = (selId, box, sel) => {
                    const c = chars.find(x => String(x.id) === String(selId));
                    const sts = (c && c.states && c.states.length) ? c.states : [];
                    box.classList.toggle("hidden", sts.length < 2);
                    if (sts.length >= 2) sel.innerHTML = stateOptionsOf(selId, defaultStateOf(c));
                };
                fSel.addEventListener("change", () => syncSt(fSel.value, fBox, fSt));
                tSel.addEventListener("change", () => syncSt(tSel.value, tBox, tSt));
                syncSt(fSel.value, fBox, fSt);
                syncSt(tSel.value, tBox, tSt);
            },
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                {
                    text: "创建好感记录", value: 1, type: "primary",
                    validate: async (panel) => {
                        const from = +$("#qaa-from", panel).value;
                        const to = +$("#qaa-to", panel).value;
                        if (!from || !to) { toast("请选择发起与目标角色", "warn"); return false; }
                        if (from === to) { toast("不能对自身建立好感记录", "warn"); return false; }
                        const v = Number($("#qaa-val", panel).value);
                        if (!Number.isFinite(v) || v < -100 || v > 100) {
                            toast("好感度仅允许 -100 至 100 的整数", "warn");
                            return false;
                        }
                        try {
                            await api("/api/affections", {
                                method: "POST",
                                body: {
                                    from_id: from, to_id: to,
                                    state_id: $("#qaa-from-state-box", panel).classList.contains("hidden") ? null : (+$("#qaa-from-state", panel).value || null),
                                    to_state_id: $("#qaa-to-state-box", panel).classList.contains("hidden") ? null : (+$("#qaa-to-state", panel).value || null),
                                    value: v,
                                    note: $("#qaa-note", panel).value.trim(),
                                    rel_group: $("#qaa-grp", panel).value,
                                },
                            }, "aff-add");
                            toast("好感记录已创建（网络图与列表即时更新）");
                            await loadAll();
                            return true;
                        } catch (e) {
                            toast(e.message, "error");
                            return false;
                        }
                    },
                },
            ],
        });
    }

    /* ---------------- 事件绑定与初始化 ---------------- */

    // 从本地恢复上次模式与选集（数据加载完成渲染时会校验有效性）
    mode = localStorage.getItem(KEYS.mode) === "sel" ? "sel" : "all";
    try {
        selIds = (JSON.parse(localStorage.getItem(KEYS.sel) || "[]") || []).map(Number).filter(Number.isFinite);
    } catch (_) { selIds = []; }

    // 角色状态筛选按钮（浏览/编辑模式均可用）
    btnState.addEventListener("click", openStatePanel);
    // 只看 TA 的关系（聚焦态点击 = 清除聚焦；非聚焦态打开单角色选择弹窗）
    btnFocus.addEventListener("click", () => { if (focusId) clearFocus(); else openFocusPicker(); });
    // 关系列表筛选按钮（浏览/编辑模式均可用：纯视图筛选，不改数据）
    $("#rel-list-filter").addEventListener("click", openListFilterPanel);
    // 关系列表排序下拉（浏览/编辑模式均可用：纯视图排序，不改数据；与筛选叠加，先过滤后排序）
    if (listSortSel) {
        listSortSel.value = listSort;
        listSortSel.addEventListener("change", () => {
            listSort = listSortSel.value === "desc" || listSortSel.value === "asc" ? listSortSel.value : "default";
            try { localStorage.setItem(KEYS.sort, listSort); } catch (_) {}
            if (listFilterActive()) applyListFilter().catch(() => renderList());
            else renderList();
        });
    }
    // 关系列表分组分段按钮（不分组 / 按关系 / 按角色 A-Z，三选一常显可见；偏好持久化）
    const listGroupSeg = $("#rel-list-group");
    if (listGroupSeg) {
        const segBtns = $$(".rel-seg-btn", listGroupSeg);
        const syncGroupSeg = () => segBtns.forEach(b => b.classList.toggle("on", b.dataset.group === listGroup));
        syncGroupSeg();   // 恢复本地保存的分组偏好高亮
        listGroupSeg.addEventListener("click", (e) => {
            const btn = e.target.closest(".rel-seg-btn");
            if (!btn || btn.dataset.group === listGroup) return;
            listGroup = ["type", "pair"].includes(btn.dataset.group) ? btn.dataset.group : "none";
            try { localStorage.setItem(KEYS.group, listGroup); } catch (_) {}
            syncGroupSeg();
            if (listFilterActive()) applyListFilter().catch(() => renderList());
            else renderList();
        });
    }
    // 返回顶部浮动按钮：滚动超过 300px 显示，平滑回顶（仅本页，不与 ？帮助按钮重叠）
    const backtopBtn = $("#rel-backtop");
    if (backtopBtn) {
        const syncBacktop = () => backtopBtn.classList.toggle("show", window.scrollY > 300);
        window.addEventListener("scroll", syncBacktop, { passive: true });
        syncBacktop();
        backtopBtn.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
    }

    // 列表按钮事件委托（派生项就地编辑/删除；手工项为存量只读展示，无写入口）
    listEl.addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-act]");
        if (!btn) return;
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        const act = btn.dataset.act;
        if (act === "aff-edit") editAff(+btn.dataset.aid);
        else if (act === "aff-del") delAff(+btn.dataset.aid);
    });
    // ＋ 添加好感记录（档案好感直接建档，网络图/列表即时更新）
    btnAffAdd.addEventListener("click", openAffAdd);

    /* ---- 行内改色：列表行首取色器 → 实时同步网络图连线颜色 ----
       统一写入 pairKey 级颜色覆盖（settings.rel_edge_colors，作用于该角色对整体连线；
       手工项与派生项一致，同对多条好感记录共享一条连线颜色，天然无错位）；右键恢复默认 */
    listEl.addEventListener("change", async (e) => {
        const inp = e.target.closest("input.rel-color-input");
        if (!inp) return;
        const color = inp.value;
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); location.reload(); return; }
        try {
            // 统一写入 pairKey 级覆盖：行内操作永远最高优先（手工/派生/混合线一致，互不压制）；
            // relations.color 保留为编辑弹窗中的"默认色"语义，不受行内改色影响
            const pairKey = inp.dataset.rcolorPair ||
                (edges.find(x => x.manual && x.manual.id === +inp.dataset.rcolor) || {}).pairKey;
            if (!pairKey) { toast("未找到对应关系", "error"); return; }
            await api("/api/relations/edge-colors", {
                method: "PUT",
                body: { pairKey, color },
            }, "rel-color");
            toast("连线颜色已更新并同步到网络图（该角色对整体生效）");
            await loadAll();   // 网络图 / 列表 / 悬停统一刷新，保证无遗漏无错位
        } catch (err) {
            toast(err.message, "error");
            await loadAll();   // 失败回滚显示
        }
    });
    // 派生项右键：恢复默认配色（清除 pairKey 覆盖）
    listEl.addEventListener("contextmenu", async (e) => {
        const inp = e.target.closest("input.rel-color-input[data-rtype='derived']");
        if (!inp) return;
        e.preventDefault();
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        try {
            await api("/api/relations/edge-colors", {
                method: "PUT",
                body: { pairKey: inp.dataset.rcolorPair, color: null },
            }, "rel-color");
            toast("已恢复默认连线颜色");
            await loadAll();
        } catch (err) { toast(err.message, "error"); }
    });

    // 模式单选切换：全部直接生效；自定义选集先弹出角色选择面板
    modeRadios.forEach(r => r.addEventListener("change", () => {
        const v = r.value;
        if (v === mode) { syncModeUI(); return; }
        if (v === "all") { applyMode("all"); return; }
        // 【自定义选集网络图】入口前置校验：系统仅 1 个角色时给出友好提示，不进入选择面板。
        // 其余图谱入口（全角色 / 按故事分组 / 全图子集临时预览）校验逻辑保持不变。
        if (chars.length === 1) {
            syncModeUI();   // 先恢复单选状态回实际模式（不切换选集）
            qmodal({
                title: "暂时无法生成选集图谱",
                html:
                    '<div class="warn-box mb-3">⚠️ 当前系统中仅有 <b>1</b> 个角色，至少需要 <b>2</b> 个角色才能够生成分选集网络图。</div>' +
                    '<p class="text-sm text-muted" style="margin:0;">前往角色档案创建新角色后，即可回到本页使用该功能。</p>',
                buttons: [
                    { text: "关闭", value: 0, type: "ghost" },
                    { text: "前往角色档案创建新角色", value: 1, type: "primary" },
                ],
            }).then(v => {
                if (v === 1) location.href = "/?new=1";
            });
            return;
        }
        openSelPanel().finally(() => syncModeUI());   // 取消选择时把单选恢复回实际模式
    }));

    // 重选选集角色（仅选集模式；「生成子图」临时预览已移除——与自定义选集网络图功能重叠，
    // 选角色面板与子集渲染管线完全共用，持久化选集模式为其超集）
    btnSel.addEventListener("click", () => {
        if (chars.length < 2) { toast("当前角色不足 2 人，无法使用选集图谱", "warn"); return; }
        openSelPanel();
    });

    // 按故事分组快速生成图谱
    btnGrp.addEventListener("click", openGroupPicker);

    // 主图缩放控件绑定（图表实例懒创建：getInst 动态取；滚轮同步在 renderMain 初始化时挂载）
    bindZoom(document, "main", () => chart, mainZoomState);

    // 导出当前主图 PNG（全部 / 选集两模式通用，分辨率随当前缩放倍率）
    btnExport.addEventListener("click", () => {
        exportChart(chart, mode === "all" ? "全部角色关系网络图" : "自定义选集网络图", mainZoomState);
    });

    // 重置当前主图排布
    btnReset.addEventListener("click", resetLayout);

    // R-N1 链路查询入口
    const btnPath = $("#rel-btn-path");
    if (btnPath) btnPath.addEventListener("click", openPathFinder);

    // 窗口尺寸变化时自适应重绘
    // 窗口缩放：容器尺寸变化后重校验节点间距（视口变小时把越界 / 重叠节点拉回安全区域）
    let relRsTimer = null;
    window.addEventListener("resize", () => {
        clearTimeout(relRsTimer);
        relRsTimer = setTimeout(() => {
            if (!chart) return;
            chart.resize();
            verifyNoOverlap(chart, 120);
        }, 250);
    });

    /* ================= R-N1 关系链路查询（BFS 最短路径，深度可调 + 保护上限） ================= */
    function openPathFinder() {
        const opts = chars.map(c =>
            '<option value="' + c.id + '">' + escapeHtml(c.name || "未命名角色") + "</option>").join("");
        let savedDepth = parseInt(localStorage.getItem("oc_path_depth") || "6", 10);
        if (!Number.isFinite(savedDepth) || savedDepth < 0) savedDepth = 6;
        qmodal({
            title: "🔗 关系链路查询",
            html:
                '<div class="text-xs text-muted mb-2">查询两名角色之间的最短关系链（只要存在可达路径即可找到；' +
                '同跳数优先经过手工关系边）。深度可调，超长链路内置节点数 / 耗时双保护。</div>' +
                '<div class="flex gap-2 items-center mb-2" style="flex-wrap:wrap">' +
                    '<select id="rp-a" class="inp inp-sm" style="max-width:200px">' + opts + "</select>" +
                    '<span class="text-muted">→</span>' +
                    '<select id="rp-b" class="inp inp-sm" style="max-width:200px">' + opts + "</select>" +
                    '<select id="rp-depth" class="inp inp-sm" style="width:auto" title="搜索深度上限；「不限」自动搜到连通为止（内置保护）">' +
                        '<option value="4">≤4 跳</option><option value="6">≤6 跳</option>' +
                        '<option value="8">≤8 跳</option><option value="12">≤12 跳</option>' +
                        '<option value="0">不限（自动）</option></select>' +
                '</div>' +
                '<button type="button" class="btn btn-outline btn-sm" id="rp-go">查询链路</button>' +
                '<div id="rp-result" class="mt-3"></div>',
            wide: true,
            buttons: [{ text: "关闭", value: 0, type: "ghost" }],
            onMount: (panel) => {
                $("#rp-depth", panel).value = String(savedDepth);
                $("#rp-go", panel).onclick = () => {
                    const a = $("#rp-a", panel).value, bq = $("#rp-b", panel).value;
                    const depth = parseInt($("#rp-depth", panel).value, 10) || 0;   // 0 = 不限
                    localStorage.setItem("oc_path_depth", String(depth));
                    const resEl = $("#rp-result", panel);
                    if (a === bq) { resEl.innerHTML = '<div class="text-sm text-muted">请选择两个不同的角色</div>'; return; }
                    resEl.innerHTML = '<div class="text-sm text-muted">正在搜索关系链路…</div>';
                    // 异步分片执行，避免大图深层搜索短暂阻塞弹窗交互
                    setTimeout(() => {
                        try {
                            const path = bfsPath(String(a), String(bq), depth > 0 ? depth : Infinity);
                            const st = bfsPath.lastStats || {};
                            if (!path) {
                                resEl.innerHTML = '<div class="warn-box">' + escapeHtml(bfsPath.lastReason ||
                                    "未找到可达的关系链路。") + "</div>";
                                return;
                            }
                            window.__rpResult = path;
                            const guardNote = st.truncated
                                ? '<div class="text-xs text-muted" style="color:#a8443a">⚠ 已触及保护上限（探索 ' +
                                  st.visited + ' 个角色 / ' + st.depth + ' 跳），返回的是当前上限内的最短链路</div>'
                                : "";
                            resEl.innerHTML =
                                '<div class="rp-chain">' +
                                    path.nodes.map((nid, i) => {
                                        const c = chars.find(x => String(x.id) === nid);
                                        const cov = c ? (c.cover || c.cover_eff || "") : "";
                                        const nm = c ? (c.name || "?") : nid;
                                        const hop = i < path.hops.length
                                            ? '<span class="rp-hop" title="' + escapeHtml(path.hops[i].label) + '">—' +
                                              escapeHtml(path.hops[i].label) + '—</span>'
                                            : "";
                                        return '<span class="rp-node">' +
                                            (cov ? '<img src="' + imgUrl(cov) + '" onerror="imgErr(this)" alt="">' : "") +
                                            '<span>' + escapeHtml(nm) + "</span></span>" + hop;
                                    }).join("") +
                                '</div>' +
                                '<div class="text-xs text-muted mt-2">共 ' + path.hops.length + ' 跳' +
                                '（来源：' + path.hops.map(h => h.label).join(" → ") +
                                '；探索 ' + st.visited + ' 个角色）</div>' + guardNote +
                                '<button type="button" class="btn btn-outline btn-sm mt-2" id="rp-hl">在图中高亮</button>' +
                                '<button type="button" class="btn btn-outline btn-sm mt-2 hidden" id="rp-clear">清除高亮</button>';
                            $("#rp-hl", resEl).onclick = () => {
                                applyPathHighlight(path);
                                $("#rp-hl", resEl).classList.add("hidden");
                                $("#rp-clear", resEl).classList.remove("hidden");
                            };
                            $("#rp-clear", resEl).onclick = () => {
                                renderMain();
                                $("#rp-clear", resEl).classList.add("hidden");
                                $("#rp-hl", resEl).classList.remove("hidden");
                            };
                        } catch (e) {
                            resEl.innerHTML = "";
                            toast("链路查询失败：" + (e.message || e), "error");
                        }
                    }, 30);
                };
            },
        });
    }

    /** BFS 最短路径：邻接表来自 unified 全量边（不随视图筛选裁剪）；返回 {nodes, hops} 或 null。
        maxHops 传 Infinity 表示不限深度（向后兼容：传数字即按该深度截断，旧调用方式不变）。
        保护机制：探索节点数 / 耗时双上限，超限即停并把截断状态记入 bfsPath.lastStats；
        环路由 visited 集合天然防消（prev 即 visited，已访问节点不再入队）；
        不可达原因（孤立节点 / 不连通 / 截断）写入 bfsPath.lastReason 供 UI 精确提示 */
    function bfsPath(srcId, dstId, maxHops) {
        const BFS_MAX_NODES = 20000;   // 探索节点上限（当前规模远达不到，防御性保护）
        const BFS_TIME_MS = 1500;      // 单次查询时间预算（ms）
        bfsPath.lastStats = { visited: 0, depth: 0, truncated: false };
        bfsPath.lastReason = "";
        const adj = new Map();
        edges.forEach(e => {
            if (e.gray) return;
            const a = String(e.aId), b = String(e.bId);
            const label = e.manual ? "手工关系" : "好感派生";
            const w = e.manual ? 0 : 1;   // 同跳数优先手工关系边（0 排前）
            if (!adj.has(a)) adj.set(a, []);
            if (!adj.has(b)) adj.set(b, []);
            adj.get(a).push({ to: b, label, w });
            adj.get(b).push({ to: a, label, w });
        });
        // 孤立节点精确提示：起点 / 终点在关系图中没有任何边
        if (!adj.has(srcId) && !adj.has(dstId)) {
            bfsPath.lastReason = "两个角色在当前关系数据中都没有任何关系边（孤立节点），无法构成链路。";
            return null;
        }
        if (!adj.has(srcId)) {
            bfsPath.lastReason = "起点角色在当前关系数据中没有任何关系边（孤立节点），请先为其建立好感或手工关系。";
            return null;
        }
        if (!adj.has(dstId)) {
            bfsPath.lastReason = "终点角色在当前关系数据中没有任何关系边（孤立节点），请先为其建立好感或手工关系。";
            return null;
        }
        const deadline = Date.now() + BFS_TIME_MS;
        const prev = new Map([[srcId, null]]);   // prev 即 visited：环路天然被跳过
        let frontier = [srcId];
        let d = 0;
        for (; d < maxHops && !prev.has(dstId); d++) {
            const next = [];
            for (const cur of frontier) {
                for (const nv of (adj.get(cur) || [])) {
                    if (prev.has(nv.to)) continue;   // 环路 / 重复节点跳过
                    prev.set(nv.to, { node: cur, label: nv.label, w: nv.w });
                    next.push(nv.to);
                }
            }
            frontier = next;
            bfsPath.lastStats.visited = prev.size;
            bfsPath.lastStats.depth = d + 1;
            // 保护上限：节点数 / 耗时超限即停止扩展（截断标记供 UI 提示）
            if (prev.size >= BFS_MAX_NODES || Date.now() > deadline) {
                bfsPath.lastStats.truncated = true;
                if (!prev.has(dstId)) {
                    bfsPath.lastReason = "关系网络规模较大，搜索已在保护上限处截断（探索 " +
                        prev.size + " 个角色）。可尝试调低深度上限后重试。";
                    return null;
                }
                break;
            }
            if (!frontier.length) break;   // 连通分量遍历完毕仍未见终点 → 不连通
        }
        if (!prev.has(dstId)) {
            bfsPath.lastReason = maxHops === Infinity
                ? "两角色在当前关系数据中不连通（已完整搜索 " + prev.size + " 个角色，无任何可达路径）。"
                : "未找到 ≤" + maxHops + " 跳的关系链路（已探索 " + prev.size +
                  " 个角色）。可调大深度上限重试；若仍找不到则两角色不连通。";
            return null;
        }
        const nodes = [dstId], hops = [];
        let cur = dstId;
        while (prev.get(cur)) {
            const p = prev.get(cur);
            hops.unshift({ label: p.label, w: p.w });
            nodes.unshift(p.node);
            cur = p.node;
        }
        // 同跳数优先手工边：逐跳在同层候选中已由 w 排序保证（BFS 首达即最短，层级内先入队者胜）
        return { nodes, hops };
    }

    /** 把链路路径在主图上高亮：命中节点加光晕放大、命中边加粗变色，其余降透明度 */
    function applyPathHighlight(path) {
        if (!chart) return;
        const nodeSet = new Set(path.nodes);
        const edgeSet = new Set();
        for (let i = 0; i < path.nodes.length - 1; i++) {
            edgeSet.add(path.nodes[i] + ">" + path.nodes[i + 1]);
            edgeSet.add(path.nodes[i + 1] + ">" + path.nodes[i]);
        }
        const opt = chart.getOption();
        const sr = (opt.series || [])[0];
        if (!sr) return;
        sr.data = (sr.data || []).map(n => {
            const on = nodeSet.has(String(n.id));
            const base = n.itemStyle || {};
            return { ...n,
                symbolSize: on ? 68 : 56,
                itemStyle: { ...base, opacity: on ? 1 : 0.12, borderWidth: on ? 6 : (base.borderWidth || 4),
                    shadowBlur: on ? 22 : 0, shadowColor: "rgba(185,138,62,.85)" },
                label: { ...(n.label || {}), opacity: on ? 1 : 0.22, fontWeight: on ? 700 : 400 } };
        });
        const edgeList = sr.edges || sr.links || [];   // 主图边存于 edges 键（links 为空别名，直读会拿到空数组）
        const newEdges = edgeList.map(l => {
            const on = edgeSet.has(String(l.source) + ">" + String(l.target));
            const base = l.lineStyle || {};
            return { ...l,
                lineStyle: { ...base, width: on ? 5.5 : (base.width || 2), opacity: on ? 1 : 0.06,
                    color: on ? "#b98a3e" : (base.color || "#8b7355") } };
        });
        chart.setOption({ series: [{ data: sr.data, edges: newEdges }] });
        toast("已高亮链路（点「清除高亮」恢复原图）", "ok");
        // 工具行「清除高亮」按钮与链路弹窗内的按钮功能一致，高亮时同步显示
        const tBtn = $("#rel-btn-clearhl");
        if (tBtn) {
            tBtn.classList.remove("hidden");
            tBtn.onclick = () => {
                renderMain();
                tBtn.classList.add("hidden");
            };
        }
    }

    // 首次加载
    loadAll();
})();