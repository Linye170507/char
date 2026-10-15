/* ====================================================================
   affections.js —— 好感统计页面脚本（/affections）
   --------------------------------------------------------------------
   能力：
     · 好感度排行榜四榜：最受欢迎角色 / 最高好感对 / 最冷关系 / 单恋错付
     · 好感度热力矩阵（HTML 表格）：行=发起角色 列=目标角色，
       数值块背景随数值冷→暖渐变、空白块统一纸色，可导出 PNG
     · 悬浮单元格展开各状态记录明细；点击角色名 / 表头跳转档案详情
   数据源：GET /api/affections（单向好感度条目，双端角色信息）
   ⚠ 说明：单向好感度独立于人物关系网络图（relations），本页仅做
     统计展示，不含任何数据修改。
   依赖：common.js 全局能力（$、api、toast、escapeHtml、imgUrl、
         AFF_DEFAULT_BINS、window.commonReady、window.JUMP 等）
   ==================================================================== */

"use strict";

(async () => {
    await window.commonReady;

    /* ---------------- 便捷别名 ---------------- */
    const esc = escapeHtml;

    /* ---------------- 状态 ---------------- */
    let items = [];                        // 全部好感度条目（GET /api/affections）
    let allChars = [];                     // 全部角色档案（GET /api/characters，筛选全集=系统所有角色）
    let bins = AFF_DEFAULT_BINS;           // 区间标签配置（后端返回，覆盖默认）
    let selIds = new Set();                // 筛选：所选角色 id（字符串；空=统计全部角色）
    const FILTER_KEY = "oc_aff_filter_ids"; // localStorage：筛选记忆（本地保存，不进数据库）

    /* ---------------- DOM 引用 ---------------- */
    const loadingEl = $("#af-stats-loading");
    const emptyEl = $("#af-stats-empty");
    const bodyEl = $("#af-stats-body");
    const overviewEl = $("#af-overview");        // 全局概览卡片（置于页面最上方，随数据加载显示）
    const filterCardEl = $(".af-filter-card");   // 对比范围卡片（置于页面顶部，随数据加载显示）
    const rankPopEl = $("#af-rank-pop");
    const rankHotEl = $("#af-rank-hot");
    const rankColdEl = $("#af-rank-cold");
    const matrixEl = $("#af-matrix");
    const btnExport = $("#af-btn-export");
    const filterChipsEl = $("#af-filter-chips");
    const filterHintEl = $("#af-filter-hint");
    const filterClearBtn = $("#af-filter-clear");
    const btnExportRank = $("#af-btn-export-rank");
    const rankFormatSel = $("#af-rank-format");
    const rankScopeSel = $("#af-rank-scope");
    const rankUnreqEl = $("#af-rank-unreq");
    const matrixSortSel = $("#af-matrix-sort");

    /* ---------------- 工具函数 ---------------- */

    /** 数值 → 区间标签（使用后端下发的自定义区间） */
    const binOf = (v) => {
        v = parseInt(v, 10) || 0;
        for (const b of bins) {
            if (v >= (b.min || 0) && v <= (b.max || 0)) return b;
        }
        return { label: "未知", min: 0, max: 0, color: "#8b7355" };
    };

    /** 颜色是否标准 #RRGGBB（是则可加透明度，否则纯色白字兜底） */
    const hexA = (c) => /^#[0-9a-fA-F]{6}$/.test(c || "");

    /** 区间标签徽章（与角色详情页同款样式） */
    const badge = (b) =>
        `<span class="aff-badge" style="background:${b.color}${hexA(b.color) ? "26" : ""};color:${hexA(b.color) ? b.color : "#fff"};border-color:${b.color}${hexA(b.color) ? "55" : ""}">${esc(b.label)}</span>`;

    /** 头像缩略图（缺失时默认占位图） */
    const thumb = (p) => `<img class="aff-thumb" src="${p ? imgUrl(p) : DEFAULT_IMG}" onerror="imgErr(this)">`;

    /** 导出文件名净化：去除 Windows 非法字符 */
const safeName = (s) => window.safeFileName(s, "好感度热力矩阵");

    /** 数值取整（空值默认 50，与后端一致） */
    const valOf = (v) => parseInt(v, 10) || 0;

    /** 跳转角色详情（首页弹开该角色抽屉） */
    function jumpChar(cid) {
        if (cid && window.JUMP && window.JUMP.openChar) window.JUMP.openChar(cid);
    }

    /** 有效条目：双端角色均存在且未删除（无效死链不参与统计） */
    function aliveItems() {
        return items.filter(a => a.from_name != null && a.to_name != null
                              && !a.from_deleted && !a.to_deleted);
    }

    /** 当前筛选范围内的条目：未勾选=全部；勾选后仅保留双端都在所选角色内的记录（所选角色之间对比） */
    function scopeItems() {
        const alive = aliveItems();
        if (!selIds.size) return alive;
        return alive.filter(a => selIds.has(String(a.from_id)) && selIds.has(String(a.to_id)));
    }

    /** 参与筛选的角色全集 = 系统全部角色（含暂无好感记录的角色，与角色总数完全对应），按名称排序 */
    function scopeChars() {
        return allChars
            .filter(c => !c.deleted)
            .map(c => ({ id: c.id, name: c.name, cover: c.cover || (c.cover_eff || "") }))
            .sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh"));
    }

    /* ---------------- 角色筛选（默认全部；勾选后仅对比所选，本地记忆） ---------------- */

    /* —— 来源筛选（按故事分组 / 世界观资料 / 合集故事缩小可选角色范围）：
       三类集合复用 GET /api/characters 的现成筛选参数（groups/worlds/collections），零后端改动；
       条目列表懒加载并缓存（GET 接口浏览模式可用）。筛选仅收窄 chip 候选显示，
       「全选筛选结果」才把范围角色整体写入对比范围（替换当前已选）。 —— */
    const AF_FLT_SOURCES = {
        groups: { label: "按故事分组", listUrl: "/api/groups", nameKey: "name" },
        worlds: { label: "按世界观资料", listUrl: "/api/world", nameKey: "title" },
        collections: { label: "按合集故事", listUrl: "/api/collections", nameKey: "name" },
    };
    let fltScopeIds = null;      // 当前来源命中的角色 id 集（字符串；null=未启用来源筛选）
    let fltScopeName = "";       // 命中条目名（提示用）
    const fltListCache = {};     // type → [{id, name}]（会话内缓存）

    async function loadFltItems(type) {
        if (!fltListCache[type]) {
            const meta = AF_FLT_SOURCES[type];
            const list = await api(meta.listUrl).catch(() => []);
            fltListCache[type] = (Array.isArray(list) ? list : [])
                .map(x => ({ id: x.id, name: (x[meta.nameKey] || "").trim() || "未命名" }));
        }
        return fltListCache[type];
    }

    function renderFilter() {
        const inScope = (c) => !fltScopeIds || fltScopeIds.has(String(c.id));
        const chars = scopeChars().filter(inScope);
        filterChipsEl.innerHTML = chars.map(c =>
            `<button type="button" class="af-filter-chip${selIds.has(String(c.id)) ? " on" : ""}" data-cid="${c.id}" ` +
            `title="${selIds.has(String(c.id)) ? "已选入对比范围，点击移除" : "点击选入对比范围"}">` +
            (c.cover
                ? `<img src="${imgUrl(c.cover)}" onerror="imgErr(this)" alt="">`
                : `<span class="af-filter-ph">${esc((c.name || "?")[0])}</span>`) +
            `<span>${esc(c.name || "未命名")}</span></button>`).join("") ||
            '<span class="text-xs text-muted">' + (fltScopeIds
                ? "该来源下暂无角色"
                : "暂无可筛选的角色") + "</span>";
        const selPart = !selIds.size ? ""
            : selIds.size === 1 ? "已选 1 名角色：排行榜与矩阵需要至少 2 名角色才能对比"
            : `已选 ${selIds.size} 名角色：仅统计所选角色之间的好感数据`;
        filterHintEl.textContent = fltScopeIds
            ? `已按「${fltScopeName}」筛选出 ${chars.length} 名角色${selPart ? " · " + selPart : ""}`
            : (selPart || `当前统计全部 ${chars.length} 名角色`);
        // 「全选筛选结果」仅在来源筛选启用且候选 ≥2 名时出现（对比至少需要 2 名角色）
        const allBtn = $("#af-flt-all");
        allBtn.classList.toggle("hidden", !fltScopeIds || chars.length < 2);
        if (fltScopeIds) allBtn.textContent = `全选筛选结果（${chars.length}）`;
    }

    /** 重置来源筛选（下拉复位 + 恢复全量候选显示） */
    function resetFltScope() {
        fltScopeIds = null;
        fltScopeName = "";
        $("#af-flt-type").value = "";
        const itemSel = $("#af-flt-item");
        itemSel.innerHTML = '<option value="">先选来源类型</option>';
        itemSel.disabled = true;
        $("#af-flt-all").classList.add("hidden");
        $("#af-flt-off").classList.add("hidden");
    }

    function applyFilter() {
        try { localStorage.setItem(FILTER_KEY, JSON.stringify([...selIds])); } catch (_) { /* 忽略 */ }
        renderFilter();
        renderRanks();
        renderMatrix();
    }

    /* ---------------- 排行榜计算 ---------------- */

    /** 最受欢迎角色：按录入人次排序（同一人对同一角色不同状态分别计次），并列时平均分高者优先 */
    function computePop() {
        const map = new Map();
        scopeItems().forEach(a => {
            const key = String(a.to_id);
            let m = map.get(key);
            if (!m) { m = { id: a.to_id, name: a.to_name, cover: a.to_cover, cnt: 0, people: new Set(), sum: 0, states: new Set() }; map.set(key, m); }
            m.cnt += 1;
            m.people.add(String(a.from_id));   // 去重人数（同人多状态只算 1 人）
            m.sum += valOf(a.value);
            if (a.to_state_name) m.states.add(a.to_state_name);   // 记录指向的非默认状态集合
        });
        return Array.from(map.values())
            .map(m => ({ ...m, people: m.people.size, avg: Math.round((m.sum / m.cnt) * 10) / 10,
                         state: m.states.size === 1 ? [...m.states][0] : null }))
            .sort((x, y) => (y.cnt - x.cnt) || (y.avg - x.avg))
            .slice(0, 12);
    }

    /** 最高好感对 / 最冷关系（每条状态记录独立参与排名，含指向状态标注） */
    function computePairs() {
        const arr = scopeItems().map(a => ({
            from_id: a.from_id, from_name: a.from_name, from_cover: a.from_cover,
            to_id: a.to_id, to_name: a.to_name, to_cover: a.to_cover,
            from_state_name: a.from_state_name || null,
            to_state_name: a.to_state_name || null,
            value: valOf(a.value),
        }));
        return {
            hot: arr.slice().sort((x, y) => y.value - x.value).slice(0, 12),
            cold: arr.slice().sort((x, y) => x.value - y.value).slice(0, 12),
        };
    }

    /* ---------------- 榜单渲染 ---------------- */

    /** 角色名（可点击跳转） */
    function nameLink(id, name) {
        return `<span class="aff-name aff-link" data-goto="${id}" title="点击查看该角色详细档案">${esc(name)}</span>`;
    }

    /** 最受欢迎榜单行：名次 + 头像 + 名字 + 状态徽标（记录均指向同一非默认状态时）+ 均分徽章 + 说明
     *  ⚠ 行/名次/箭头类名必须用 af- 前缀（.af-rank-row/.af-rank-no），与 style.css 对应 */
    function popRow(m, i) {
        const b = binOf(m.avg);
        const meta = m.people === m.cnt
            ? `${m.cnt} 人录入 · 均分 ${m.avg}`
            : `${m.people} 人录入 ${m.cnt} 条 · 均分 ${m.avg}`;
        const stn = m.state
            ? `<span class="aff-state-badge" title="录入该角色好感度的记录均指向这套状态">${esc(m.state)}</span>` : "";
        return `<div class="af-rank-row">` +
            `<span class="af-rank-no no${i + 1}">${i + 1}</span>` +
            thumb(m.cover) +
            `<span style="flex:1;min-width:0;">${nameLink(m.id, m.name)}${stn}` +
            `<span class="aff-rank-meta">${meta}</span></span>` +
            badge(b) +
            "</div>";
    }

    /** 好感对榜单行：A ❤ B + 数值 + 区间徽章（双方名字均可点击；双方状态非默认时各附状态徽标） */
    function pairRow(p, i) {
        const b = binOf(p.value);
        const fst = p.from_state_name
            ? `<span class="aff-state-badge" title="发起方录入这条记录所用状态">${esc(p.from_state_name)}</span>` : "";
        const stn = p.to_state_name
            ? `<span class="aff-state-badge" title="这条记录指向该角色的这套状态">${esc(p.to_state_name)}</span>` : "";
        return `<div class="af-rank-row">` +
            `<span class="af-rank-no no${i + 1}">${i + 1}</span>` +
            thumb(p.from_cover) +
            `<span style="flex:1;min-width:0;">${nameLink(p.from_id, p.from_name)}${fst}` +
            `<span class="af-pair-arrow">→</span>${nameLink(p.to_id, p.to_name)}${stn}</span>` +
            `<span class="aff-num-big" style="color:${b.color}">${p.value}</span>` +
            badge(b) +
            "</div>";
    }

    /** 单恋 / 错付（A-O2）：按 (from,to) 与 (to,from) 双向对齐求差；
        单向无回应必入榜；双向差值 ≥20 入榜；同差值按付出值降序 */
    function computeUnrequited() {
        const give = new Map(), resp = new Map();
        scopeItems().forEach(a => {
            const gk = a.from_id + ">" + a.to_id;
            const v = valOf(a.value);
            const cur = give.get(gk);
            if (!cur || v > cur.value) {
                give.set(gk, { from_id: a.from_id, from_name: a.from_name, from_cover: a.from_cover,
                               to_id: a.to_id, to_name: a.to_name, to_cover: a.to_cover, value: v });
            }
        });
        give.forEach((g, k) => {
            const rk = g.to_id + ">" + g.from_id;
            const r = respMapGet(rk);
            if (r !== null) resp.set(k, r);
        });
        function respMapGet(rk) {
            let best = null;
            scopeItems().forEach(a => {
                if (a.from_id + ">" + a.to_id === rk) {
                    const v = valOf(a.value);
                    if (!best || v > best) best = v;
                }
            });
            return best;
        }
        const rows = [];
        give.forEach((g, k) => {
            const respV = resp.has(k) ? resp.get(k) : null;
            const diff = respV === null ? g.value : g.value - respV;
            if (respV === null || diff >= 20) {
                rows.push({ ...g, resp: respV, diff });
            }
        });
        return rows.sort((x, y) => (y.diff - x.diff) || (y.value - x.value)).slice(0, 12);
    }

    function unreqRow(u, i) {
        const b = binOf(u.value);
        const respTxt = "回应 " + (u.resp === null ? 0 : u.resp);
        return `<div class="af-rank-row">` +
            `<span class="af-rank-no no${i + 1}">${i + 1}</span>` +
            thumb(u.from_cover) +
            `<span style="flex:1;min-width:0;">${nameLink(u.from_id, u.from_name)}` +
            `<span class="aff-rank-meta">→ ${nameLink(u.to_id, u.to_name)}：付出 ${u.value} / ${respTxt} / 差值 ${u.diff}</span></span>` +
            badge(b) +
            "</div>";
    }

    function renderRanks() {
        const emptyMsg = selIds.size
            ? '<div class="af-rank-empty">所选角色之间暂无好感度记录</div>'
            : '<div class="af-rank-empty">暂无有效好感度记录</div>';
        const pop = computePop();
        const { hot, cold } = computePairs();
        const unreq = computeUnrequited();
        rankPopEl.innerHTML = pop.map(popRow).join("") || emptyMsg;
        rankHotEl.innerHTML = hot.map(pairRow).join("") || emptyMsg;
        rankColdEl.innerHTML = cold.map(pairRow).join("") || emptyMsg;
        rankUnreqEl.innerHTML = unreq.map(unreqRow).join("") || emptyMsg;
        renderOverview();
    }

    /* ---------------- 全局概览卡片：先给数字结论再看明细（随对比范围联动刷新） ---------------- */
    function renderOverview() {
        const el = (id) => document.getElementById(id);
        if (!el("af-ov-chars")) return;
        const items = scopeItems();
        const nChars = selIds.size ? selIds.size : scopeChars().length;

        // 关系总数与平均好感度（空值默认 50 的口径与后端一致）
        let sum = 0;
        let cold = null;
        items.forEach(a => {
            const v = valOf(a.value);
            sum += v;
            if (!cold || v < cold.v) cold = { v, from: a.from_name || "?", to: a.to_name || "?" };
        });
        const avg = items.length ? Math.round(sum / items.length * 10) / 10 : 0;

        el("af-ov-chars").textContent = nChars;
        el("af-ov-chars-cap").textContent = selIds.size ? "当前统计所选角色" : "当前统计全部角色";
        el("af-ov-rels").textContent = items.length;
        el("af-ov-avg").textContent = (avg > 0 ? "+" : "") + avg;
        el("af-ov-avg-cap").textContent = items.length
            ? (avg > 10 ? "整体明显偏正向" : avg > 0 ? "整体偏正向" : avg < -10 ? "整体明显偏负向" : avg < 0 ? "整体偏负向" : "整体中性")
            : "暂无好感记录";
        el("af-ov-cold").textContent = cold ? cold.v : "--";
        el("af-ov-cold-cap").textContent = cold ? (cold.from + " → " + cold.to) : "--";
    }

    /* ---------------- 热力矩阵 ---------------- */

    /** 颜色插值：#RRGGBB 之间线性过渡（用于生成冷→暖平滑渐变） */
    function hexLerp(c1, c2, t) {
        const p = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
        const [r1, g1, b1] = p(c1), [r2, g2, b2] = p(c2);
        const mix = (a, b) => Math.round(a + (b - a) * t);
        const to2 = (n) => n.toString(16).padStart(2, "0");
        return "#" + to2(mix(r1, r2)) + to2(mix(g1, g2)) + to2(mix(b1, b2));
    }

    /** 以区间锚点色为基准生成平滑渐变色带（冷→暖，插值加密到 ≥14 档，色条与格子共用同一渐变） */
    function smoothPalette(anchors) {
        const cols = (anchors && anchors.length >= 2) ? anchors : ["#5b88a5", "#8a9b6e", "#d9a13f", "#c96a4e"];
        const seg = Math.max(3, Math.ceil(14 / (cols.length - 1)));   // 每对锚点之间插入的过渡档数
        const out = [];
        for (let i = 0; i < cols.length - 1; i++) {
            for (let s = 0; s < seg; s++) out.push(hexLerp(cols[i], cols[i + 1], s / seg));
        }
        out.push(cols[cols.length - 1]);
        return out;
    }

    /* —— 矩阵自适应尺寸（视口优先）：
       按角色数与当前视口计算格子/间距/标签尺寸，优先把全部行列装进约一屏高度（视口 78%）；
       格子低于最小可识别阈值（4.5px，色块仍可辨冷暖）→ 先降级紧凑标签与 1px 间距再算；
       仍放不下（角色数超出视口承载上限）→ 锁定 12px 可读尺寸，交由 .afm-scroll 滚动。
       尺寸以 CSS 变量注入 #af-matrix：导出 PNG 克隆 .afm-wrap 脱离本容器后变量
       自动回落默认 36×30，导出图始终清晰，不受屏幕压缩影响。 —— */
    const AFM_MIN_CELL = 4.5;    // 最小可识别阈值（px）：低于则不再压缩（4.5px 色块仍可辨冷暖）
    const AFM_SCROLL_CELL = 12;  // 超出承载上限后的可读格子尺寸
    const AFM_MAX_CELL = 56;     // 角色很少时的单格上限（撑满有度）
    let lastMatrixNames = null;  // 最近一次矩阵的行列名（resize 重算用）

    /** 名字显示宽度估算：CJK 字符计 1 个字宽，其余（字母/数字）计 0.62 */
    function afmNameW(s, fs) {
        return [...(s || "")].reduce((w, ch) =>
            w + (/[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 1 : 0.62), 0) * fs;
    }

    /** 给定标签字号与间距，计算行头宽 / 列头高 / 正方形格边 */
    function computeAfmLayout(names, n, labFs, gap, availW, availH) {
        const rowHeadW = Math.ceil(Math.max(60, ...names.map(s => afmNameW(s, labFs)))) + 16;
        const maxLen = Math.max(2, ...names.map(s => [...(s || "")].length));
        const colH = Math.min(96, Math.max(30, Math.ceil(maxLen * labFs * 1.15) + 8));
        const cell = Math.min(
            (availW - rowHeadW - (n + 1) * gap) / n,
            (availH - colH - (n + 1) * gap) / n,
            AFM_MAX_CELL);
        return { rowHeadW, colH, cell: Math.floor(cell * 10) / 10 };
    }

    /** 计算并注入矩阵尺寸变量；返回 { cell, scrollMode } 供渲染（数值显隐 / 滚动提示）使用 */
    function applyMatrixLayout(names) {
        const n = names.length;
        const availW = Math.max(220, matrixEl.clientWidth - 30);   // wrap padding 14×2 + 边框 2
        // 视口完整展示口径：矩阵模块多在页面下方（top 不可靠），统一按视口高的 84% 作为
        // 可用高度上限——用户滚到矩阵处时一屏看全，无需在矩阵内部滚动/缩放
        const availH = Math.max(380, Math.round(window.innerHeight * 0.84));
        let labFs = 11.5, gap = 2, scrollMode = false;
        let L = computeAfmLayout(names, n, labFs, gap, availW, availH);
        if (L.cell < AFM_MIN_CELL) {
            L = computeAfmLayout(names, n, 10, 1, availW, availH);   // 紧凑标签 + 1px 间距
            labFs = 10; gap = 1;
        }
        if (L.cell < AFM_MIN_CELL) {
            L = computeAfmLayout(names, n, labFs = 11.5, gap = 2, availW, availH);
            L.cell = AFM_SCROLL_CELL; scrollMode = true;             // 超限：锁定可读尺寸，滚动查看
        }
        const st = matrixEl.style;
        st.setProperty("--afm-gap", gap + "px");
        st.setProperty("--afm-rowhead", L.rowHeadW + "px");
        st.setProperty("--afm-colh", L.colH + "px");
        st.setProperty("--afm-labfs", labFs + "px");
        st.setProperty("--afm-cellw", L.cell + "px");
        st.setProperty("--afm-cellh", L.cell + "px");
        st.setProperty("--afm-numfs", (L.cell >= 22 ? 11 : 9) + "px");
        return { cell: L.cell, scrollMode };
    }

    // 窗口尺寸变化：防抖重算（纯 CSS 变量更新，无需重渲染 DOM）
    let afmRzT = 0;
    window.addEventListener("resize", () => {
        if (!lastMatrixNames) return;
        clearTimeout(afmRzT);
        afmRzT = setTimeout(() => applyMatrixLayout(lastMatrixNames), 150);
    });

    /** 渲染热力矩阵（行=发起，列=目标；HTML 表格实现，数值块背景冷暖渐变，空白块统一默认纸色） */
    function renderMatrix() {
        const arr = scopeItems();
        if (!arr.length) {
            matrixEl.innerHTML = selIds.size
                ? '<div class="af-rank-empty" style="padding:40px 0;text-align:center;">所选角色之间暂无好感度记录</div>'
                : "";
            return;
        }
        // 收集参与矩阵的角色（出现在任一端即可）。
        // 原始序 = 角色档案模块的展示顺序（/api/characters 已按 置顶→自定义排序→创建先后 返回，
        // 与首页「≡ 调整顺序」弹窗保存的顺序完全一致），确保矩阵行列与角色档案两处顺序对应；
        // 仅出现在好感记录、不在档案全集的异常角色排在末尾（按名称兜底）
        const all = new Map();
        arr.forEach(a => {
            if (!all.has(String(a.from_id))) all.set(String(a.from_id), { id: a.from_id, name: a.from_name, cover: a.from_cover });
            if (!all.has(String(a.to_id))) all.set(String(a.to_id), { id: a.to_id, name: a.to_name, cover: a.to_cover });
        });
        const archIdx = new Map((allChars || []).map((c, i) => [String(c.id), i]));
        const charList0 = Array.from(all.values()).sort((a, b) => {
            const ia = archIdx.has(String(a.id)) ? archIdx.get(String(a.id)) : Number.MAX_SAFE_INTEGER;
            const ib = archIdx.has(String(b.id)) ? archIdx.get(String(b.id)) : Number.MAX_SAFE_INTEGER;
            return ia !== ib ? ia - ib : (a.name || "").localeCompare(b.name || "", "zh");
        });
        let charList = charList0;
        let idIdx = new Map(charList.map((c, i) => [String(c.id), i]));
        // 聚合：同一 (发起, 目标) 对的多条状态记录取均分，悬浮明细展开各状态记录
        const cellMap = new Map();   // key: from|to → {sum, cnt, list:[{st, value, note}]}
        arr.forEach(a => {
            const key = String(a.from_id) + "|" + String(a.to_id);
            let cell = cellMap.get(key);
            if (!cell) { cell = { sum: 0, cnt: 0, list: [] }; cellMap.set(key, cell); }
            cell.sum += valOf(a.value);
            cell.cnt += 1;
            cell.list.push({
                st: a.to_state_name || "默认状态",
                value: valOf(a.value),
                note: a.note || "",
            });
        });
        let cells = new Map();       // key: row|col → 数值（均分）
        cellMap.forEach((cell, key) => {
            const [f, t] = key.split("|");
            cells.set(idIdx.get(f) + "|" + idIdx.get(t), Math.round((cell.sum / cell.cnt) * 10) / 10);
        });
        /* —— 排序模式（A-O3）：原始序（角色档案顺序）/ 聚类序 / 名称序。
              聚类序 = 好感向量余弦相似度贪心最近邻串联；无记录按 0 计但相似度打 0.5 折；
              仅重排展示，不改任何数据；≤3 角色退化为原始序。 —— */
        const mode = matrixSortSel ? matrixSortSel.value : "orig";
        if (mode === "cluster" && charList.length >= 4) {
            const N = charList.length;
            const has = (i, j) => cells.has(i + "|" + j) || cells.has(j + "|" + i);
            const val = (i, j) => cells.has(i + "|" + j) ? cells.get(i + "|" + j)
                : (cells.has(j + "|" + i) ? cells.get(j + "|" + i) : 0);
            const cosine = (i, j) => {
                let dot = 0, ni = 0, nj = 0;
                for (let t = 0; t < N; t++) {
                    if (t === i || t === j) continue;
                    const w = (has(i, t) && has(j, t)) ? 1 : 0.5;
                    const a = val(i, t), b = val(j, t);
                    dot += w * a * b; ni += w * a * a; nj += w * b * b;
                }
                return (ni && nj) ? dot / (Math.sqrt(ni) * Math.sqrt(nj)) : 0;
            };
            const means = charList.map((_, i) => {
                let s = 0, c = 0;
                for (let t = 0; t < N; t++) if (t !== i && has(i, t)) { s += val(i, t); c++; }
                return c ? s / c : null;
            });
            const overall = (() => {
                const ms = means.filter(m => m !== null);
                return ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 0;
            })();
            let start = 0, bestD = Infinity;
            means.forEach((m, i) => {
                const d = m === null ? Infinity : Math.abs(m - overall);
                if (d < bestD) { bestD = d; start = i; }
            });
            const order = [start];
            const rest = new Set(charList.map((_, i) => i).filter(i => i !== start));
            while (rest.size) {
                const last = order[order.length - 1];
                let pick = null, bestS = -Infinity;
                rest.forEach(i => {
                    const sv = cosine(last, i);
                    if (sv > bestS) { bestS = sv; pick = i; }
                });
                order.push(pick); rest.delete(pick);
            }
            const pos = new Map(order.map((oi, ni) => [oi, ni]));
            charList = order.map(i => charList0[i]);
            const newCells = new Map();
            cells.forEach((v, key) => {
                const [r, c] = key.split("|").map(Number);
                newCells.set(pos.get(r) + "|" + pos.get(c), v);
            });
            cells = newCells;
        } else if (mode === "name") {
            charList = charList.slice().sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh"));
            idIdx = new Map(charList.map((c, i) => [String(c.id), i]));
            const newCells = new Map();
            cells.forEach((v, key) => {
                const [r, c] = key.split("|").map(Number);
                newCells.set(idIdx.get(charList0[r].id) + "|" + idIdx.get(charList0[c].id), v);
            });
            cells = newCells;
        }
        const n = charList.length;
        const names = charList.map(c => c.name);
        lastMatrixNames = names;
        const afmLayout = applyMatrixLayout(names);   // 注入自适应尺寸变量（视口优先，超限才滚动）

        // 冷→暖平滑渐变：以区间配置锚点色（低值冷→高值暖）插值加密；色条与格子共用同一色带
        const anchors = bins.length ? bins.map(b => b.color) : ["#5b88a5", "#8a9b6e", "#d9a13f", "#c96a4e"];
        const palette = smoothPalette(anchors);
        // 色带范围跟随区间配置的整体上下限（默认 -100 ~ 100，自定义区间同样适配）
        const vMin = Math.min(...bins.map(b => Number(b.min) || 0), 0);
        const vMax = Math.max(...bins.map(b => Number(b.max) || 0), 100);
        const showNum = n <= 24 && afmLayout.cell >= 22;   // 角色多或格子压缩后隐藏格内数值，保持可读

        const cellStyle = (v) => {
            const bg = valueColor(v, palette, vMin, vMax);
            return "background:" + bg + ";color:" + textOn(bg) + ";";
        };
        let html = '<div class="afm-wrap">' +
            '<div class="afm-legend">' +
                '<span class="afm-legend-txt">' + vMin + ' 冷</span>' +
                '<div class="afm-legend-bar" style="background:linear-gradient(90deg,' + palette.join(",") + ')"></div>' +
                '<span class="afm-legend-txt">' + vMax + ' 暖</span>' +
                '<span class="afm-legend-empty">' + (afmLayout.scrollMode
                    ? "□ 空白 = 暂无记录 · 当前 " + n + " 名角色超出视口承载，已启用滚动查看"
                    : "□ 空白 = 暂无记录") + "</span>" +
            "</div>" +
            '<div class="afm-scroll"><table class="afm-table"><thead><tr>' +
                '<th class="afm-corner"></th>' +
                charList.map(c => '<th class="afm-col-head" data-goto="' + c.id + '" title="点击查看「' +
                    esc(c.name || "?") + '」档案"><span class="afm-col-txt">' +
                    esc(c.name || "?") + "</span></th>").join("") +
            "</tr></thead><tbody>";
        for (let r = 0; r < n; r++) {
            html += '<tr><th class="afm-row-head" data-goto="' + charList[r].id + '" title="查看「' +
                esc(names[r]) + '」档案">' + esc(names[r] || "?") + "</th>";
            for (let c = 0; c < n; c++) {
                const key = r + "|" + c;
                if (cells.has(key)) {
                    const v = cells.get(key);
                    html += '<td class="afm-cell" data-r="' + r + '" data-c="' + c + '" data-v="' + v +
                        '" style="' + cellStyle(v) + '">' + (showNum ? v : "") + "</td>";
                } else {
                    html += '<td class="afm-cell afm-empty"></td>';
                }
            }
            html += "</tr>";
        }
        html += "</tbody></table></div></div>";
        matrixEl.innerHTML = html;
    }

    /** 数值 → 渐变色：在色带上按 (v-vMin)/(vMax-vMin) 定位并相邻档位细分插值，保证平滑过渡 */
    function valueColor(v, palette, vMin, vMax) {
        const t = vMax > vMin ? (v - vMin) / (vMax - vMin) : 0.5;
        const pos = Math.min(1, Math.max(0, t)) * (palette.length - 1);
        const i = Math.floor(pos);
        if (i >= palette.length - 1) return palette[palette.length - 1];
        return hexLerp(palette[i], palette[i + 1], pos - i);
    }

    /** 背景色上的可读文字色：比较与黑/白的对比率取大者（WCAG 对比度优先） */
    function textOn(bgHex) {
        const L = relLum(bgHex);
        return ((L + 0.05) / 0.0568) >= (1.05 / (L + 0.05)) ? "#1b1208" : "#ffffff";
    }

    /** 相对亮度（WCAG 定义，0~1）：用于对比度判定 */
    function relLum(c) {
        const lin = (x) => {
            x /= 255;
            return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * lin(parseInt(c.slice(1, 3), 16)) +
               0.7152 * lin(parseInt(c.slice(3, 5), 16)) +
               0.0722 * lin(parseInt(c.slice(5, 7), 16));
    }

    /* ---------------- 矩阵悬浮明细（轻量 tooltip，跟随鼠标） ---------------- */

    const afmTip = document.createElement("div");
    afmTip.className = "afm-tip";
    afmTip.style.display = "none";
    document.body.appendChild(afmTip);

    /** 单元格明细内容：A→B 好感度均分 N（标签），多条状态记录逐行展开 */
    function cellTipHtml(rName, cName, v) {
        const b = binOf(v);
        let html = esc(rName) + " → " + esc(cName) + "<br>" +
            "好感度均分 <b>" + v + "</b>（" + esc(b.label) + "）";
        const cell = cellMapFor(rName, cName);
        if (cell && cell.cnt > 1) {
            html += '<div class="afm-tip-sub">共 ' + cell.cnt + " 条状态记录：</div>";
            cell.list.forEach(it => {
                html += "<div>· " + esc(it.st) + "：<b>" + it.value + "</b>" +
                    (it.note ? '<span class="afm-tip-note">（' + esc(it.note) + "）</span>" : "") + "</div>";
            });
        }
        return html;
    }

    /** 重新计算 (发起,目标) 聚合（tooltip 展示时复算，避免渲染期状态外泄） */
    function cellMapFor(rName, cName) {
        const rs = scopeItems().filter(a => a.from_name === rName && a.to_name === cName);
        if (!rs.length) return null;
        const cell = { sum: 0, cnt: 0, list: [] };
        rs.forEach(a => {
            cell.sum += valOf(a.value);
            cell.cnt += 1;
            cell.list.push({ st: a.to_state_name || "默认状态", value: valOf(a.value), note: a.note || "" });
        });
        return cell;
    }

    function hideAfmTip() {
        afmTip.style.display = "none";
    }

    matrixEl.addEventListener("mouseover", (e) => {
        const td = e.target.closest(".afm-cell:not(.afm-empty)");
        if (!td) { hideAfmTip(); return; }
        const tr = td.parentNode;
        const rName = $(".afm-row-head", tr).textContent;
        const cIdx = +td.dataset.c;
        const cName = matrixEl.querySelectorAll(".afm-col-head")[cIdx].textContent;
        afmTip.innerHTML = cellTipHtml(rName, cName, parseFloat(td.dataset.v));
        afmTip.style.display = "block";
        moveAfmTip(e);
    });
    matrixEl.addEventListener("mousemove", (e) => {
        if (afmTip.style.display === "block") moveAfmTip(e);
    });
    matrixEl.addEventListener("mouseout", (e) => {
        if (e.target.closest(".afm-cell")) hideAfmTip();
    });

    /** tooltip 定位（跟随鼠标，视口边缘自动内收） */
    function moveAfmTip(e) {
        const pad = 14;
        const w = afmTip.offsetWidth, h = afmTip.offsetHeight;
        let x = e.clientX + pad, y = e.clientY + pad;
        if (x + w > window.innerWidth - 8) x = e.clientX - w - pad;
        if (y + h > window.innerHeight - 8) y = e.clientY - h - pad;
        afmTip.style.left = Math.max(8, x) + "px";
        afmTip.style.top = Math.max(8, y) + "px";
    }

    /** 矩阵交互：点击格子/表头 → 跳转对应角色档案详情（格子=目标角色，行头=发起角色） */
    matrixEl.addEventListener("click", (e) => {
        const head = e.target.closest(".afm-row-head, .afm-col-head");
        if (head) { jumpChar(+head.dataset.goto); return; }
        const td = e.target.closest(".afm-cell:not(.afm-empty)");
        if (!td) return;
        const cIdx = +td.dataset.c;
        const cHead = matrixEl.querySelectorAll(".afm-col-head")[cIdx];
        if (cHead) jumpChar(+cHead.dataset.goto);
    });

    /** 导出矩阵 PNG（html2canvas 截取当前表格布局，档案袋纸色底）
     *  竖排列头改走「逐字 block 竖排 + 字号自适应」克隆版再截图：
     *  html2canvas 对 CSS writing-mode: vertical-rl 支持不足，直接截屏
     *  会导致多字名字被压缩/截断成单字，克隆版可保证所有名字完整呈现 */
    async function exportChart() {
        const wrap = matrixEl.querySelector(".afm-wrap");
        if (!wrap) { toast("当前没有可导出的矩阵", "warn"); return; }
        if (typeof html2canvas === "undefined") {
            toast("截图组件加载失败，请按 Ctrl+F5 强制刷新后重试", "error");
            return;
        }
        toast("正在生成矩阵图片…");
        try {
            // 克隆矩阵供导出改造（不动页面显示布局）
            const clone = wrap.cloneNode(true);
            const COL_H = 88;   // 列头文字可用高度（垫高块 + 名字总高恒等于此值）
            const LH = 1.25;    // 竖排每字行高（略舒展，多字名不粘连）
            clone.querySelectorAll(".afm-col-txt").forEach((el) => {
                const name = (el.textContent || "").trim();
                const chars = [...name];
                // 字号自适应：字符数 × 字号 × 行高 ≤ 可用高度，超长名等比缩小（下限 8px 保证可读）
                const fs = Math.max(8, Math.min(11.5,
                    Math.floor((COL_H / (Math.max(1, chars.length) * LH)) * 10) / 10));
                // 顶部垫高块把名字整体压到单元格底部（贴近矩阵上缘，整体呈现在可见区内），
                // 纯 block 流布局，不依赖 html2canvas 支持不稳的 vertical-align / overflow
                const spacerH = Math.max(0, COL_H - Math.ceil(chars.length * fs * LH));
                el.innerHTML = '<span class="v-spacer" style="height:' + spacerH + 'px"></span>'
                    + chars.map((ch) => '<span class="v-char">' + esc(ch) + "</span>").join("");
                el.style.fontSize = fs + "px";
                el.style.lineHeight = LH;
            });
            clone.classList.add("afm-export");
            // 离屏挂载，保持与原布局同宽，供 html2canvas 正常计算
            clone.style.position = "absolute";
            clone.style.left = "-99999px";
            clone.style.top = "0";
            clone.style.width = wrap.offsetWidth + "px";
            document.body.appendChild(clone);
            let canvas;
            try {
                canvas = await html2canvas(clone, {
                    backgroundColor: themeVar("--paper", "#fbf7ec"),   // 底色随主题（克隆内文字均为主题 token，保持同套配色自洽）
                    scale: 2,                     // 2 倍采样，保证文字清晰
                    useCORS: true,
                });
            } finally {
                clone.remove();
            }
            const a = document.createElement("a");
            a.href = canvas.toDataURL("image/png");
            a.download = safeName((window.SETTINGS && window.SETTINGS.system_name || "档案集") + " 好感度热力矩阵") + ".png";
            document.body.appendChild(a);
            a.click();
            a.remove();
            toast("矩阵已导出为 PNG 图片");
        } catch (e) {
            toast("导出失败：" + (e && e.message ? e.message : "未知错误"), "error");
        }
    }

    /** 导出排行榜图片（PNG / JPG 由下拉选择）
     *  ⚠ html2canvas 对 flex 布局支持不可靠：直接截取页面排行榜会把 flex 行的
     *  子项（名次/头像/名字）当作块级竖排堆叠，名字被下一行覆盖。与热力矩阵导出
     *  同思路：在内存里重建一份「纯 block + 绝对定位 + 显式行高」的导出专用 DOM
     *  （html2canvas 最可靠的渲染模式），数据取自与页面同源的统计函数
     *  （含当前筛选范围），离屏挂载截图后即焚，不影响页面任何元素。 */
    async function exportRank() {
        const gridEl = document.querySelector(".af-rank-grid");
        if (!gridEl) { toast("当前没有可导出的排行榜", "warn"); return; }
        if (typeof html2canvas === "undefined") {
            toast("截图组件加载失败，请按 Ctrl+F5 强制刷新后重试", "error");
            return;
        }
        const fmt = (rankFormatSel && rankFormatSel.value) === "jpg" ? "jpg" : "png";
        const scope = (rankScopeSel && rankScopeSel.value) || "all";
        toast("正在生成排行榜图片…");
        try {
            // ---- 数据与页面同源（含当前筛选范围），标题/副标题取自页面卡片头 ----
            const pop = computePop();
            const { hot, cold } = computePairs();
            const unreq = computeUnrequited();
            if (!pop.length && !hot.length && !cold.length && !unreq.length) {
                toast("暂无可导出的排行榜数据", "warn");
                return;
            }
            // 四榜口径说明已并入页头「？」提示，页面与导出图均不再显示副标题
            const heads = [...gridEl.querySelectorAll(".af-rank-head")].map((h) => ({
                title: ((h.childNodes[0] && h.childNodes[0].textContent) || "").trim(),
            }));

            // ---- 布局常量（与 style.css 的 .afx-* 导出样式保持一致） ----
            const CARD_W = 380;                        // 单卡宽度
            const GAP = 16;                            // 卡间距
            const PAD_T = 14, HEAD_H = 34, GAP_H = 4, PAD_B = 14;
            const ROW_H = 46;                          // 行高
            const TXT_X = 72;                          // 行内文字列起始 x（名次 22 + 头像 36 + 间距）
            const NAME_W = CARD_W - 28 - TXT_X - 114;  // 名字可用宽（28=行左右边距，114=数值+徽章槽）

            // 长名自适应缩字号（只缩不放、不裁剪不溢出，下限 10px）
            const mcv = document.createElement("canvas").getContext("2d");
            const fitFont = (text, base) => {
                let fs = base;
                mcv.font = "600 " + fs + "px sans-serif";
                while (fs > 10 && mcv.measureText(text).width * 1.06 > NAME_W) {
                    fs -= 0.5;
                    mcv.font = "600 " + fs + "px sans-serif";
                }
                return fs;
            };

            // 名次/徽章先输出空壳占位（data-*），挂载前由 fxExport canvas 位图替换：
            // html2canvas 对 CJK 文字基线有 1-2px 系统性度量偏差（名次数字在圆内、徽章文字
            // 在胶囊内轻微错位），位图被 html2canvas 1:1 复制 + 墨迹自校准居中，彻底根治
            const noAbs = (i) => '<span class="fx-no" data-n="' + (i + 1) + '"></span>';
            const imgAbs = (p) => '<img class="afx-thumb" src="' + imgUrl(p || DEFAULT_IMG) + '" onerror="imgErr(this)">';
            const valAbs = (b, v) => '<span class="afx-val" style="color:' + b.color + '">' + esc(String(v)) + "</span>";
            const badgeAbs = (b) => '<span class="afx-bdg"><span class="fx-bbadge" data-t="' + esc(b.label) +
                '" data-c="' + (b.color || "#8b7355") + '" data-hex="' + (hexA(b.color) ? 1 : 0) + '"></span></span>';

            // 状态徽标宽度：与 fxExport 位图胶囊实际渲染严格一致（另留 6px 右侧间距）
            const badgeW = (txt) => window.fxExport.pillWidth(txt, { fs: 10.5, padX: 7, weight: 400 }) + 6;
            // 最受欢迎榜：名字 + 状态徽标（名字正下方）+ 录入说明（说明随徽标右移，放不下时缩字号）
            const popRows = pop.map((m, i) => {
                const b = binOf(m.avg);
                const meta = m.people === m.cnt
                    ? m.cnt + " 人录入 · 均分 " + m.avg
                    : m.people + " 人录入 " + m.cnt + " 条 · 均分 " + m.avg;
                const stn = m.state ? '<span class="fx-sbadge" data-t="' + esc(m.state) + '"></span>' : "";
                let metaLeft = TXT_X, metaFs = 11.5;
                if (stn) {
                    metaLeft = TXT_X + badgeW(m.state);
                    mcv.font = "11.5px sans-serif";
                    while (metaFs > 9 && metaLeft + mcv.measureText(meta).width > NAME_W + TXT_X) {
                        metaFs -= 0.5;
                        mcv.font = metaFs + "px sans-serif";
                    }
                }
                return '<div class="afx-row">' + noAbs(i) + imgAbs(m.cover) +
                    '<span class="afx-name" style="top:5px;font-size:' + fitFont(m.name || "?", 13) + 'px;">' + esc(m.name || "?") + "</span>" +
                    (stn ? '<span class="afx-stn" style="left:' + TXT_X + 'px;">' + stn + "</span>" : "") +
                    '<span class="afx-meta" style="left:' + metaLeft + 'px;top:' + (stn ? "25px" : "23px") +
                    ";font-size:" + metaFs + 'px;">' + esc(meta) + "</span>" +
                    valAbs(b, m.avg) + badgeAbs(b) + "</div>";
            });
            // 好感对榜：A → B；双方状态非默认时徽标分别落在 A/B 名字正下方（B 的 x = A 名宽 + 箭头实测宽）
            const pairRows = (list) => list.map((p, i) => {
                const b = binOf(p.value);
                const fst = p.from_state_name || "";
                const tst = p.to_state_name || "";
                const fname = p.from_name || "?", tname = p.to_name || "?";
                const fs = fitFont(fname + " → " + tname, 13);
                mcv.font = "600 " + fs + "px sans-serif";
                const aW = mcv.measureText(fname).width;
                mcv.font = "12px sans-serif";
                const arW = mcv.measureText("→").width + 12;   // .afx-arrow 12px 字宽 + 左右 margin 6
                const hasSt = !!(fst || tst);
                const sb = (t) => '<span class="fx-sbadge" data-t="' + esc(t) + '"></span>';
                return '<div class="afx-row">' + noAbs(i) + imgAbs(p.from_cover) +
                    '<span class="afx-name" style="top:' + (hasSt ? "5px" : "15px") + ';font-size:' + fs + 'px;">' +
                    esc(fname) + '<span class="afx-arrow">→</span>' + esc(tname) + "</span>" +
                    (fst ? '<span class="afx-stn" style="left:' + TXT_X + 'px;">' + sb(fst) + "</span>" : "") +
                    (tst ? '<span class="afx-stn" style="left:' + Math.round(TXT_X + aW + arW) + 'px;">' + sb(tst) + "</span>" : "") +
                    valAbs(b, p.value) + badgeAbs(b) + "</div>";
            });
            // 单恋 / 错付榜：与好感对榜同构——第一行「付出方 → 回应方」，第二行明细说明。
            // 原实现把「→ 回应方：」塞进说明行且名字行(top:15px)/说明行(top:23px)纵向重叠，
            // 说明行超宽(需 ~230px > 可用 166px)溢出压到数值/徽标槽，导出图第四榜相互压叠
            const unreqRows = unreq.map((u, i) => {
                const b = binOf(u.value);
                const fname = u.from_name || "?", tname = u.to_name || "?";
                const fs = fitFont(fname + " → " + tname, 13);
                const meta = "付出 " + u.value + " / 回应 " + (u.resp === null ? 0 : u.resp) +
                    " / 差值 " + u.diff;
                let metaFs = 11.5;
                mcv.font = "11.5px sans-serif";
                while (metaFs > 9 && mcv.measureText(meta).width > NAME_W) {
                    metaFs -= 0.5;
                    mcv.font = metaFs + "px sans-serif";
                }
                return '<div class="afx-row">' + noAbs(i) + imgAbs(u.from_cover) +
                    '<span class="afx-name" style="top:5px;font-size:' + fs + 'px;">' +
                    esc(fname) + '<span class="afx-arrow">→</span>' + esc(tname) + "</span>" +
                    '<span class="afx-meta" style="left:' + TXT_X + 'px;top:23px;font-size:' + metaFs + 'px;">' +
                    esc(meta) + "</span>" +
                    valAbs(b, u.value) + badgeAbs(b) + "</div>";
            });
            const emptyRow = () => '<div class="afx-empty"><span>' +
                esc(selIds.size ? "所选角色之间暂无好感度记录" : "暂无有效好感度记录") + "</span></div>";
            const asRows = (list) => list.length ? list : [emptyRow()];

            // ---- 组装四卡：全部绝对定位，html2canvas 逐元素按坐标绘制，无任何 flex/裁剪依赖 ----
            // 导出范围：all = 四榜横向拼一张图；单选 = 仅导出该榜单
            const NOTE_H = 18;   // 排序依据说明行高（10.5px 字号 + 4px 下边距）
            const cardH = (rows, note) =>
                PAD_T + HEAD_H + (note ? NOTE_H : 0) + GAP_H + rows.length * ROW_H + PAD_B;
            const defs = [
                // 最受欢迎榜排序键是录入条数、主视觉是大号均分——导出图显著标注排序依据，避免误读
                { key: "pop",   head: heads[0], rows: asRows(popRows),
                  note: "排序依据：按录入条数降序（并列时均分高者优先），均分为参考值" },
                { key: "hot",   head: heads[1], rows: asRows(pairRows(hot)) },
                { key: "cold",  head: heads[2], rows: asRows(pairRows(cold)) },
                { key: "unreq", head: heads[3], rows: asRows(unreqRows) },
            ];
            const cards = scope === "all" ? defs : defs.filter(c => c.key === scope);
            if (!cards.length) { toast("该榜单暂无数据", "warn"); return; }
            let html = "";
            cards.forEach((c, idx) => {
                const head = c.head || { title: "排行榜" };
                html += '<div class="afx-card" style="left:' + (idx * (CARD_W + GAP)) +
                    "px;width:" + CARD_W + "px;height:" + cardH(c.rows, c.note) + 'px">' +
                    '<div class="afx-head"><span class="afx-title">' + esc(head.title) +
                    "</span></div>" +
                    (c.note ? '<div class="afx-note">' + esc(c.note) + "</div>" : "") +
                    c.rows.join("") + "</div>";
            });
            const root = document.createElement("div");
            root.className = "afx-root";
            root.style.width = (CARD_W * cards.length + GAP * (cards.length - 1)) + "px";
            root.style.height = Math.max(...cards.map((c) => cardH(c.rows, c.note))) + "px";
            root.innerHTML = html;
            // ---- 名次圆 / 状态徽标 / 区间徽章 → fxExport canvas 位图（挂载截图前替换） ----
            const fx = window.fxExport;
            root.querySelectorAll(".fx-no").forEach((el) => {
                const n = +el.dataset.n;
                const s = { 1: ["#e9c46a", "#5c4413"], 2: ["#c9cdd4", "#4a5158"], 3: ["#d9a97c", "#5c3414"] }[n] || ["#ece7dc", "#7a5c3a"];
                const cv = fx.circle(String(n), { d: 22, bg: s[0], color: s[1], fs: 12, weight: 800 });
                cv.style.cssText = "position:absolute;left:0;top:12px;width:22px;height:22px;";
                el.replaceWith(cv);
            });
            root.querySelectorAll(".fx-sbadge").forEach((el) => {
                el.replaceWith(fx.pill(el.dataset.t, {
                    fs: 10.5, weight: 400, padX: 7, h: 22,
                    color: "#7a5c3a", bg: "rgba(185,138,62,.12)", border: "rgba(185,138,62,.3)",
                }));
            });
            root.querySelectorAll(".fx-bbadge").forEach((el) => {
                const hex = el.dataset.hex === "1", c = el.dataset.c || "#8b7355";
                el.replaceWith(fx.pill(el.dataset.t, {
                    fs: 11, weight: 600, padX: 8, h: 19,
                    color: hex ? c : "#fff", bg: hex ? c + "26" : c, border: hex ? c + "55" : "transparent",
                }));
            });
            document.body.appendChild(root);
            let canvas;
            try {
                canvas = await html2canvas(root, {
                    backgroundColor: themeVar("--paper", "#fbf7ec"),   // 底色随主题（卡片底/文字均为主题 token）
                    scale: 2,                     // 2 倍采样，保证文字清晰
                    useCORS: true,
                });
            } finally {
                root.remove();
            }
            const mime = fmt === "jpg" ? "image/jpeg" : "image/png";
            const url = canvas.toDataURL(mime, fmt === "jpg" ? 0.92 : undefined);
            const a = document.createElement("a");
            a.href = url;
            const scopeName = { all: "好感度排行榜", pop: "排行榜_最受欢迎角色", hot: "排行榜_最高好感对",
                                cold: "排行榜_最冷关系", unreq: "排行榜_单恋错付" }[scope] || "好感度排行榜";
            a.download = safeName((window.SETTINGS && window.SETTINGS.system_name || "档案集") + " " + scopeName) + "." + fmt;
            document.body.appendChild(a);
            a.click();
            a.remove();
            toast((scope === "all" ? "四榜" : "单个榜单") + "已导出为 " + fmt.toUpperCase() + " 图片");
        } catch (e) {
            toast("导出失败：" + (e && e.message ? e.message : "未知错误"), "error");
        }
    }

    /* ---------------- 页面装配 ---------------- */

    async function loadAll() {
        try {
            // 好感条目 + 全部角色并行拉取：筛选全集必须覆盖系统中所有角色（与角色总数完全对应），
            // 而非仅出现在好感记录双端的角色
            const [r, cs] = await Promise.all([
                api("/api/affections"),
                api("/api/characters").catch(() => []),
            ]);
            items = r.items || [];
            allChars = Array.isArray(cs) ? cs : [];
            if (Array.isArray(r.bins) && r.bins.length) bins = r.bins;
        } catch (e) {
            loadingEl.classList.add("hidden");
            toast(e.message, "error");
            return;
        }
        loadingEl.classList.add("hidden");
        const valid = aliveItems().length;
        if (!valid) {
            // 全部为无效死链（指向已删除角色）或无任何数据
            emptyEl.classList.remove("hidden");
            emptyEl.querySelector(".empty-main").textContent = items.length
                ? "当前好感度记录均指向已删除的角色"
                : "暂无好感度数据";
            emptyEl.querySelector(".empty-sub").textContent = items.length
                ? "被关联角色删除后条目会置为无效；可在角色编辑弹窗的人际关系栏目中点击「清理无效关联」一键移除，或在回收站恢复角色后自动生效。"
                : "在角色档案编辑页面的人际关系栏目中，为角色添加认识对象与好感度后，这里将生成统计";
            bodyEl.classList.add("hidden");
            overviewEl.classList.add("hidden");      // 空态下不显示顶部概览卡片
            filterCardEl.classList.add("hidden");   // 空态下不显示顶部对比范围框
            return;
        }
        emptyEl.classList.add("hidden");
        bodyEl.classList.remove("hidden");
        overviewEl.classList.remove("hidden");      // 数据就绪后显示顶部概览卡片
        filterCardEl.classList.remove("hidden");   // 数据就绪后显示顶部对比范围框
        // 恢复上次筛选记忆（仅保留仍存在的角色 id）
        try {
            const saved = JSON.parse(localStorage.getItem(FILTER_KEY) || "[]");
            if (Array.isArray(saved)) {
                const valid = new Set(scopeChars().map(c => String(c.id)));
                selIds = new Set(saved.map(String).filter(x => valid.has(x)));
            }
        } catch (_) { selIds = new Set(); }
        renderFilter();
        renderRanks();
        renderMatrix();
    }

    /* ---------------- 事件绑定与初始化 ---------------- */

    // 榜单角色名点击跳转（事件委托）
    [rankPopEl, rankHotEl, rankColdEl, rankUnreqEl].forEach(el => {
        el.addEventListener("click", (e) => {
            const n = e.target.closest(".aff-link");
            if (n) jumpChar(+n.dataset.goto);
        });
    });

    // 矩阵排序切换（A-O3）：淡出淡入过渡，数值不变形
    if (matrixSortSel) {
        matrixSortSel.addEventListener("change", () => {
            matrixEl.classList.add("matrix-fading");
            setTimeout(() => {
                renderMatrix();
                requestAnimationFrame(() => matrixEl.classList.remove("matrix-fading"));
            }, 160);
        });
    }

    /* ================= 视图切换（排行矩阵 / 分组面板 / 流向图） ================= */
    const viewBtns = $$(".af-view-btn");
    const views = { matrix: $("#af-view-matrix"), groups: $("#af-view-groups"), sankey: $("#af-view-sankey") };
    let groupsLoaded = false;
    let sankeyShown = false;
    viewBtns.forEach(btn => {
        btn.addEventListener("click", () => {
            const v = btn.dataset.view;
            viewBtns.forEach(x => {
                const on = x === btn;
                x.classList.toggle("on", on);
                x.classList.toggle("btn-outline", !on);
            });
            Object.entries(views).forEach(([k, el]) => el.classList.toggle("hidden", k !== v));
            if (v === "groups" && !groupsLoaded) { renderGroupPanels(); groupsLoaded = true; }
            if (v === "sankey") {
                sankeyShown = true;
                renderSankey();
            }
        });
    });

    /* ================= 分组维度聚合面板（A-O1） ================= */
    async function renderGroupPanels() {
        const box = $("#af-group-panels");
        box.innerHTML = '<div class="loading-tip">分组指标加载中…</div>';
        try {
            const r = await api("/api/affections/group-stats");
            if (!r.groups.length) {
                box.innerHTML = '<div class="empty-tip"><div class="empty-icon">🧩</div>' +
                    '<div class="empty-main">暂无故事分组</div>' +
                    '<div class="empty-sub">在首页为角色加入故事分组后，这里将生成组内好感氛围指标</div></div>';
                return;
            }
            box.innerHTML = r.groups.map(g => {
                const metric = (label, val, tip) =>
                    '<div class="afg-metric" title="' + escapeHtml(tip || "") + '"><div class="afg-metric-v">' + val + '</div><div class="afg-metric-l">' + label + '</div></div>';
                const topRows = (g.top_pairs || []).map((p, i) =>
                    '<div class="af-rank-row"><span class="af-rank-no no' + (i + 1) + '">' + (i + 1) + '</span>' +
                    '<span style="flex:1;min-width:0;"><span class="aff-name">' + escapeHtml(p.a) +
                    ' ❤ ' + escapeHtml(p.b) + '</span>' +
                    '<span class="aff-rank-meta">均分 ' + p.avg + ' · ' + p.n + ' 条</span></span>' +
                    '<span class="aff-badge" style="background:rgba(185,138,62,.14);color:#6b5433;border-color:rgba(185,138,62,.35)">' +
                    p.avg + '</span></div>').join("") ||
                    '<div class="af-rank-empty">组内暂无好感记录</div>';
                const lonelyHtml = (g.lonely || []).length
                    ? '<div class="afg-lonely text-xs text-muted">🫥 组内零好感记录：' +
                      g.lonely.map(escapeHtml).join("、") + '</div>'
                    : '<div class="afg-lonely text-xs text-muted">🫥 组内暂无零好感记录成员</div>';
                return '<div class="paper afg-card">' +
                    '<div class="af-rank-head">🧩 ' + escapeHtml(g.name) +
                    '<span class="af-rank-sub">' + g.member_count + ' 名成员（默认状态）</span></div>' +
                    '<div class="afg-metrics">' +
                        metric("组内平均好感", g.avg_inner === null ? "—" : g.avg_inner, "组内好感记录均值") +
                        metric("互好对数", g.mutual_pairs, "双向均有记录的对数") +
                        metric("组内记录", g.record_count, "双端都在组内的记录数") +
                        metric("跨组连边", g.cross_count, "一端在组内、另一端在别组的记录数（已计入对方分组）") +
                    '</div>' +
                    '<div class="af-rank-list">' + topRows + '</div>' + lonelyHtml +
                    '</div>';
            }).join("");
        } catch (e) {
            box.innerHTML = '<div class="text-sm text-muted">加载失败：' + escapeHtml(e.message) + '</div>';
        }
    }

    /* ================= 好感流向 Sankey（R-N3） ================= */
    let sankeyChart = null;
    let sankeyFocus = null;   // 下钻角色名（null=全量）
    const sankeyN = $("#af-sankey-n");
    const sankeyNv = $("#af-sankey-nv");
    const sankeyReset = $("#af-sankey-reset");

    /** 读取主题 token 颜色（html[data-theme] 上的 CSS 变量）。
        节点/标签原硬编码浅色主题深棕，暗夜蓝/赛博柔光深底下几乎不可见——统一随主题。 */
    function themeVar(name, fallback) {
        const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        return v || fallback;
    }

    function sankeyData() {
        const arr = scopeItems()
            .filter(a => !sankeyFocus || a.from_name === sankeyFocus || a.to_name === sankeyFocus)
            .slice()
            .sort((x, y) => Math.abs(valOf(y.value)) - Math.abs(valOf(x.value)));
        // Sankey 要求 DAG：按 |value| 降序贪心选边，跳过会成环的边（并查集判连通即可：
        // 有向环 => 加入 u→v 时 v 已可达 u；小数据量直接沿出边 DFS 检查）
        const adj = new Map();
        const reachable = (from, to) => {
            if (from === to) return true;
            const seen = new Set([from]);
            const stack = [from];
            while (stack.length) {
                const cur = stack.pop();
                for (const nx of (adj.get(cur) || [])) {
                    if (nx === to) return true;
                    if (!seen.has(nx)) { seen.add(nx); stack.push(nx); }
                }
            }
            return false;
        };
        const nodes = [], seen = new Set();
        const links = [];
        for (const a of arr) {
            if (links.length >= (+(sankeyN && sankeyN.value) || 20)) break;
            if (a.from_name === a.to_name) continue;
            if (reachable(a.to_name, a.from_name)) continue;   // 会成环 → 跳过
            let outs = adj.get(a.from_name);
            if (!outs) { outs = []; adj.set(a.from_name, outs); }
            outs.push(a.to_name);   // 原地追加（原 spread 写法整体 O(E²) 复制）
            [a.from_name, a.to_name].forEach(nm => {
                if (nm && !seen.has(nm)) { seen.add(nm); nodes.push({ name: nm }); }
            });
            links.push({ source: a.from_name, target: a.to_name, value: Math.abs(valOf(a.value)),
                         raw: valOf(a.value), note: a.note || "", group: a.rel_group || "" });
        }
        return { nodes, links };
    }

    function renderSankey() {
        if (typeof echarts === "undefined") {
            $("#af-sankey").innerHTML = '<div class="text-sm text-muted">图表组件（ECharts）未加载，请检查网络后刷新重试</div>';
            return;
        }
        const dom = $("#af-sankey");
        sankeyChart = echarts.getInstanceByDom(dom) || echarts.init(dom);
        const { nodes, links } = sankeyData();
        if (!links.length) {
            sankeyChart.dispose();
            sankeyChart = null;
            dom.innerHTML = '<div class="empty-tip" style="padding:60px 0;">' +
                '<div class="empty-icon">🌊</div><div class="empty-main">暂无可展示的流向数据</div>' +
                '<div class="empty-sub">当前筛选范围内没有好感记录</div></div>';
            return;
        }
        sankeyChart.setOption({
            tooltip: { formatter: (p) => p.dataType === "edge"
                ? escapeHtml(p.data.source + " → " + p.data.target + "：" + p.data.raw +
                    (p.data.note ? "（" + p.data.note + "）" : ""))
                : escapeHtml(p.name) },
            series: [{
                type: "sankey", layoutIterations: links.length > 1200 ? 8 : links.length > 300 ? 16 : 32,   // 布局迭代随规模降级：大边数保帧率，小边数保精度
                nodeAlign: "justify",
                emphasis: { focus: "adjacency" },
                data: nodes,
                links: links,
                lineStyle: { color: "gradient", curveness: 0.5, opacity: 0.45 },
                itemStyle: { color: themeVar("--brown", "#8a7a4e"), borderColor: themeVar("--brown-d", "#5c4f3b") },
                label: {
                    color: themeVar("--ink", "#4d3f2e"),
                    textBorderColor: themeVar("--paper", "#fbf7ec"),   // 画布同色描边光晕，任意底图上边缘干净
                    textBorderWidth: 3,
                    fontSize: 12,
                },
                nodeGap: 10,
            }],
        }, true);
    }
    if (sankeyN) {
        let sankeyNT = 0;
        sankeyN.addEventListener("input", () => {
            sankeyNv.textContent = sankeyN.value + " 条";
            clearTimeout(sankeyNT);   // 滑杆拖动防抖 150ms：拖动过程只更新数字，松手后才重算布局重绘
            sankeyNT = setTimeout(() => { if (sankeyShown) renderSankey(); }, 150);
        });
        sankeyReset.addEventListener("click", () => {
            sankeyFocus = null;
            sankeyReset.classList.add("hidden");
            renderSankey();
        });
    }
    function bindSankeyEvents() {
        if (!sankeyChart) return;
        sankeyChart.off("click");
        sankeyChart.on("click", (p) => {
            if (p.dataType !== "node") return;
            sankeyFocus = p.name;
            if (sankeyReset) sankeyReset.classList.remove("hidden");
            renderSankey();
        });
    }
    window.addEventListener("resize", () => { if (sankeyChart && sankeyShown) sankeyChart.resize(); });
    // 主题切换（html[data-theme] 变更）时重绘流向图：节点/标签色跟随主题 token
    if (window.MutationObserver) {
        new MutationObserver(() => { if (sankeyShown && sankeyChart) renderSankey(); })
            .observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }
    // Sankey 点击事件绑定：首次渲染后挂接（ECharts 实例复用）
    const _origRenderSankey = renderSankey;
    renderSankey = function () { _origRenderSankey(); bindSankeyEvents(); };

    // 角色筛选 chips：点击选入 / 移除对比范围（本地记忆并即时重算三榜与矩阵）
    filterChipsEl.addEventListener("click", (e) => {
        const chip = e.target.closest(".af-filter-chip");
        if (!chip) return;
        const cid = String(chip.dataset.cid);
        if (selIds.has(cid)) selIds.delete(cid); else selIds.add(cid);
        applyFilter();
    });

    // 清空筛选 → 恢复显示全部角色（同时复位来源筛选）
    filterClearBtn.addEventListener("click", () => {
        if (!selIds.size && !fltScopeIds) return;
        selIds = new Set();
        resetFltScope();
        applyFilter();
        toast("已恢复统计全部角色");
    });

    /* —— 来源筛选事件：类型切换 → 懒加载条目下拉；条目选中 → 拉取命中角色收窄候选 —— */
    $("#af-flt-type").addEventListener("change", async (e) => {
        const type = e.target.value;
        const itemSel = $("#af-flt-item");
        fltScopeIds = null;
        fltScopeName = "";
        $("#af-flt-all").classList.add("hidden");
        $("#af-flt-off").classList.toggle("hidden", !type);
        if (!type) {
            itemSel.innerHTML = '<option value="">先选来源类型</option>';
            itemSel.disabled = true;
            renderFilter();
            return;
        }
        itemSel.disabled = true;
        itemSel.innerHTML = '<option value="">加载中…</option>';
        try {
            const items = await loadFltItems(type);
            itemSel.innerHTML = '<option value="">选择' + AF_FLT_SOURCES[type].label.replace("按", "") + "…</option>" +
                items.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
            itemSel.disabled = !items.length;
            if (!items.length) itemSel.innerHTML = '<option value="">暂无可选条目</option>';
        } catch (_) {
            itemSel.innerHTML = '<option value="">加载失败</option>';
        }
        renderFilter();
    });
    $("#af-flt-item").addEventListener("change", async (e) => {
        const type = $("#af-flt-type").value;
        const id = e.target.value;
        if (!type || !id) { fltScopeIds = null; fltScopeName = ""; renderFilter(); return; }
        try {
            const list = await api("/api/characters?" + type + "=" + encodeURIComponent(id));
            fltScopeIds = new Set((Array.isArray(list) ? list : []).map(c => String(c.id)));
            fltScopeName = e.target.selectedOptions[0] ? e.target.selectedOptions[0].textContent : "";
        } catch (_) { fltScopeIds = new Set(); fltScopeName = ""; }
        $("#af-flt-off").classList.remove("hidden");
        renderFilter();
    });
    // 全选筛选结果 → 范围角色整体替换当前对比范围
    $("#af-flt-all").addEventListener("click", () => {
        if (!fltScopeIds || fltScopeIds.size < 2) { toast("该来源下候选不足 2 名角色，无法对比", "warn"); return; }
        selIds = new Set(fltScopeIds);
        applyFilter();
        toast(`已选入「${fltScopeName}」的 ${selIds.size} 名角色`);
    });
    // ✕ 取消筛选 → 下拉复位 + 恢复全量候选（已选角色保留）
    $("#af-flt-off").addEventListener("click", () => {
        resetFltScope();
        renderFilter();
    });

    // 导出矩阵 PNG / 排行榜图片（PNG/JPG 由下拉选择）
    btnExport.addEventListener("click", exportChart);
    btnExportRank.addEventListener("click", exportRank);

    // 首次加载
    loadAll();
})();