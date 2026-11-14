"use strict";
/* ============================================================================
   app.edit.js —— 首页编辑功能包（自 app.js 拆分，原文搬移未改动逻辑）
   包含：§六 标签/分组维护 · §十二 编辑弹窗（核心编辑器） · §十三 删除档案
         §十四 批量操作 · §十六A 拖拽排序
   加载策略：编辑模式下随首帧急加载（index.html 按服务端 edit_mode 条件输出）；
   浏览模式下首次点击编辑入口时由 app.js 动态注入。
   运行方式：本文件仅注册 window.OC.editFactory 工厂，由 app.js 在宿主状态
   （st/editCtx 等）就绪后调用工厂实例化——不可直接在此引用宿主绑定。
   宿主能力经工厂参数 H 注入：const 值一次性解构（对象共享引用）；
   editCtx 为跨模块重绑定的 let，经 H.editCtx getter/setter 活引用访问。
   ============================================================================ */
window.OC = window.OC || { };
window.OC.editFactory = function (H) {
    const {
        API_CHARS,
        KEY_groupSort,
        KEY_tagSort,
        galleryEl,
        batchBar,
        batchCountEl,
        st,
        esc,
        affMergeOrder,
        hasFilters,
        tagStyle,
        render,
        renderGroupStack,
        loadMeta,
        loadData,
        chipsFoldHeight,
        openChar,
        closeDrawer,
        branchList,
    } = H;

    /* ================= 六、标签 / 分组维护（编辑模式） ================= */

    /** 标签管理弹窗：新建 / 重命名 / 删除 / 自定义排序（拼音/使用量/拖拽排序切换、搜索、超长折叠） */
    function openTagManager() {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        let sortMode = localStorage.getItem(KEY_tagSort) || "pinyin";
        let expanded = false;
        let pendingOrder = st.tags.map(t => t.id);   // 自定义排序暂存（完整 id 序列，保存前不落库）
        let orderDirty = false;
        /** 100 色预设池选色弹窗：10 色相族 × 10 档明暗，点击色块即回调应用 */
        function openTagPalette(onPick) {
            openModal({
                title: "选择标签颜色",
                html: '<div class="tag-palette">' +
                    window.TAG_COLOR_PALETTE100.map(c =>
                        `<button type="button" class="tp-swatch" data-c="${c}" style="background:${c}" title="${c}"></button>`).join("") +
                    '</div>',
                onMount(panel) {
                    $$(".tp-swatch", panel).forEach(sw => sw.onclick = () => {
                        closeModal();
                        onPick(sw.dataset.c);
                    });
                },
            });
        }
        const mask = openModal({
            title: "标签管理", wide: true,
            html: '<div class="flex items-center gap-2 mb-2">' +
                  '<input class="inp inp-sm" id="tag-mgr-search" placeholder="搜索标签名称…" style="flex:1">' +
                  '<select class="inp inp-sm" id="tag-mgr-sort" style="width:170px">' +
                  '<option value="pinyin">拼音首字母排序</option>' +
                  '<option value="usage">使用量排序（高→低）</option>' +
                  '<option value="created_asc">创建时间排序（早→新）</option>' +
                  '<option value="created_desc">创建时间排序（新→早）</option>' +
                  '<option value="custom">自定义排序（拖拽）</option>' +
                  '</select></div>' +
                  '<div class="mgr-tip">💡 <span><b>支持自定义排序</b>：切换到「自定义排序（拖拽）」后，按住 <span class="drag-handle" title="拖动调整顺序">⠿</span> 手柄拖动整行，或用 ▲▼ 微调顺序；点击底部「保存排序」后各页面同步生效。</span></div>' +
                  '<div id="tag-mgr-preview"></div>' +
                  '<div id="tag-grp-bar" class="tag-grp-bar"></div>' +
                  '<div id="tag-mgr-list"></div>' +
                  '<div class="warn-box mt-3">删除标签会自动解除与所有角色的关联，但不删除角色本身。</div>',
            onMount(panel) {
                const list = $("#tag-mgr-list", panel);
                const search = $("#tag-mgr-search", panel);
                const sortSel = $("#tag-mgr-sort", panel);
                sortSel.value = sortMode;
                /* 标签颜色实时预览：以迷你角色卡片模拟首页卡片效果，随取色变化即时刷新 */
                const previewBox = $("#tag-mgr-preview", panel);
                const renderTagPreview = (tid, color, name) => {
                    const t = tid ? (st.tags.find(x => x.id === tid) || null) : null;
                    const tname = name !== undefined ? name : (t ? t.name : "新标签");
                    const tcolor = color || (t ? t.color : "") || "#8b7355";
                    // 模拟一张已挂多个标签的角色卡片（当前编辑标签置于首位并高亮）
                    const samples = st.tags.slice(0, 3);
                    if (tid) samples.splice(0, samples.length);
                    const pills = [tid, ...samples.map(x => x.id)].filter((v, i, a) => a.indexOf(v) === i).slice(0, 4)
                        .map(id => {
                            const tt = st.tags.find(x => x.id === id);
                            const cc = id === tid ? tcolor : (tt ? tt.color : "#8b7355");
                            const nn = id === tid ? tname : (tt ? tt.name : "");
                            return `<span class="tag-pill" style="${tagStyle(cc)}">${esc(nn)}</span>`;
                        }).join("");
                    previewBox.innerHTML =
                        '<div class="tm-preview-head">🎨 角色卡片预览<span class="text-xs text-muted">（颜色改动即时反映在下方卡片标签上）</span></div>' +
                        '<div class="tm-card"><div class="tm-cover"></div><div class="tm-body">' +
                        '<div class="tm-name">示例角色</div>' +
                        `<div class="tm-tags">${pills || '<span class="text-xs text-muted">暂无标签</span>'}</div>` +
                        "</div></div>";
                };
                const bindColorInput = (row) => {
                    const ci = $("[data-tcolor]", row);
                    if (!ci) return;
                    ci.addEventListener("input", () => {
                        const id = row.dataset.tsave ? +row.dataset.tsave : null;
                        renderTagPreview(id, ci.value, row.dataset.tsave ? undefined : $("[data-tname]", row).value);
                    });
                };

                /* ---- 颜色分组：自由分组 + 命名 + 一键相近配色（RGB 同色相、明度饱和度递变） ---- */
                /** 生成 n 个 RGB 相近的成组颜色：随机基础色相 + 明度/饱和度阶梯递变（组内仍可区分） */
                function groupSchemeColors(n) {
                    const tones = [[45, 32], [45, 45], [45, 58], [45, 72], [45, 85],
                                   [65, 38], [65, 50], [65, 64], [80, 55], [30, 60]];
                    const base = Math.random() * 360;
                    const out = [];
                    for (let i = 0; i < n; i++) {
                        const [s, l] = tones[i % tones.length];
                        out.push(window.hslToHex((base + Math.floor(i / tones.length) * 10) % 360, s, l));
                    }
                    return out;
                }
                /** 分组命名弹窗（新建 / 重命名共用） */
                const openGrpNameModal = (oldName, onOk) => {
                    let maskRef = null;
                    const submit = () => {
                        const inp = $("#tg-name-inp", maskRef);
                        const v = inp.value.trim();
                        if (!v) { toast("分组名称不能为空", "warn"); return; }
                        closeModal(maskRef);
                        onOk(v);
                    };
                    maskRef = openModal({
                        title: oldName ? "重命名分组" : "新建颜色分组",
                        html: '<input class="inp" id="tg-name-inp" placeholder="分组名称（最多 30 字）" maxlength="30" value="' + esc(oldName) + '">',
                        onMount(panel) {
                            const inp = $("#tg-name-inp", panel);
                            setTimeout(() => inp.focus(), 50);
                            $(".modal-foot", panel).innerHTML = '<button class="btn btn-sm" id="tg-name-ok">确定</button>';
                            $("#tg-name-ok", panel).onclick = submit;
                            inp.addEventListener("keydown", e => { if (e.key === "Enter") submit(); });
                        },
                    });
                };
                /** 为分组应用相近配色：随机基础色相 → 组内标签统一色相、明度饱和度阶梯分布 */
                const applyGroupScheme = (g) => {
                    const members = st.tags.filter(t => t.color_group === g);
                    if (!members.length) { toast("该分组暂无标签，请先在下方各行选择归属", "warn"); return; }
                    const colors = groupSchemeColors(members.length);
                    const map = {};
                    members.forEach((t, i) => { map[t.id] = colors[i]; });
                    api("/api/tags/color-group", { method: "POST", body: { action: "apply", from: g, colors: map } })
                        .then(() => { toast("已为分组「" + g + "」应用相近配色（统一色相、明度饱和度阶梯递变）", "ok"); return loadMeta(); })
                        .then(() => { renderGrpBar(); renderRows(); })
                        .catch(e => toast(e.message, "error"));
                };
                /** 取消相近配色：组内标签重新分配互相区分度高的随机色（分组保留，可随时再次应用） */
                const cancelGroupScheme = (g) => {
                    const members = st.tags.filter(t => t.color_group === g);
                    if (!members.length) { toast("该分组暂无标签", "warn"); return; }
                    qmodal({
                        title: "取消相近配色",
                        html: "<p>将为分组「" + esc(g) + "」内的 " + members.length + " 个标签重新分配互相区分度高的随机颜色，分组本身保留，可随时再次应用相近配色。</p>",
                        buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "确定", value: 1 }],
                    }).then(v => {
                        if (v !== 1) return;
                        let others = st.tags.filter(t => t.color_group !== g).map(t => t.color);
                        let chain = Promise.resolve();
                        members.forEach(t => {
                            chain = chain.then(() => {
                                const c = pickTagColorFree(others);
                                others = others.concat([c]);
                                return api("/api/tags/" + t.id, { method: "PUT", body: { name: t.name, color: c, color_group: g } });
                            });
                        });
                        chain.then(() => loadMeta())
                            .then(() => { renderGrpBar(); renderRows(); toast("已取消相近配色，组内标签恢复互相区分的随机颜色", "ok"); })
                            .catch(e => toast(e.message, "error"));
                    });
                };
                /** 分组管理条：列出全部分组（重命名 / 应用相近色 / 取消配色）+ 新建入口 */
                const grpBar = $("#tag-grp-bar", panel);
                let grpRegistry = [];   // 分组登记表（含暂无标签归属的空分组）
                let expandedGrp = null; // 当前展开成员列表的分组（null = 全部收起）
                /** 展开面板：分组内全部标签（跟随主列表排序方式与搜索关键词，保证状态同步） */
                const renderGrpTagList = (g) => {
                    const kw = sortMode === "custom" ? "" : search.value.trim();
                    let members = st.tags.filter(t => t.color_group === g);
                    if (sortMode === "usage") members.sort((a, b) => (b.cnt || 0) - (a.cnt || 0) || a.name.localeCompare(b.name, "zh-CN"));
                    else if (sortMode === "created_asc") members.sort((a, b) => a.id - b.id);
                    else if (sortMode === "created_desc") members.sort((a, b) => b.id - a.id);
                    else members.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
                    if (kw) members = members.filter(t => t.name.includes(kw));
                    return '<div class="tg-grp-tags">' +
                        '<div class="flex items-center gap-2" style="margin-bottom:6px">' +
                        '<span class="text-xs" style="font-weight:700;color:var(--brown-d)">📂 「' + esc(g) + '」共 ' + st.tags.filter(t => t.color_group === g).length + ' 个标签</span>' +
                        (kw ? '<span class="text-xs text-muted">（已按搜索词「' + esc(kw) + '」过滤）</span>' : '') +
                        '<span style="flex:1"></span>' +
                        '<button type="button" class="btn btn-outline btn-xs" data-tg-toggle="' + esc(g) + '">▲ 收起</button>' +
                        '</div>' +
                        (members.length
                            ? '<div class="tg-tag-list">' + members.map(t =>
                                `<button type="button" class="tg-tag-item" data-tid="${t.id}" title="点击定位到下方列表该标签所在行，并展开其包含的全部角色">` +
                                `<i class="tg-dot" style="background:${esc(t.color || "#8b7355")}"></i>${esc(t.name)}` +
                                `<i class="tg-cnt">${t.cnt || 0}</i></button>`).join("") + '</div>'
                            : '<div class="text-xs text-muted">无匹配的标签</div>') +
                        '</div>';
                };
                const memCache = new Map();   // 标签 → 角色成员缓存（会话内复用，编辑归属后由 renderRows 重新拉取的 cnt 仍准确）
                /**
                 * 定位标签：平滑滚动到该标签所在行并自动展开其角色列表。
                 * · 触发条件：点击颜色分组展开面板中的标签名称；
                 * · 折叠列表超出前 20 条时自动展开全部，再执行定位；
                 * · 搜索关键词过滤导致目标行不可见时，自动清空关键词后重试；
                 * · 定位精度：目标行顶部对齐可视区顶部（scrollIntoView block:start 平滑滚动），
                 *   并以 2 秒高亮描边标记当前标签，随后自动消退。
                 */
                const locateTag = (tid) => {
                    const t = st.tags.find(x => x.id === tid);
                    if (!t) return;
                    let row = null;
                    const findRow = () => [...list.querySelectorAll(":scope > .flex")].find(r => {
                        const inp = r.querySelector("[data-tname]");
                        return inp && inp.value === t.name;
                    });
                    if (!expanded) { expanded = true; renderRows(); }         // 折叠时先展开全部
                    row = findRow();
                    if (!row && search.value.trim()) { search.value = ""; renderRows(); renderGrpBar(); row = findRow(); }   // 被搜索词过滤 → 清空重试
                    if (!row) { toast("未在列表中找到标签「" + t.name + "」", "warn"); return; }
                    row.scrollIntoView({ behavior: "smooth", block: "start" });
                    row.classList.remove("row-locate");
                    void row.offsetWidth;                                     // 重启动画
                    row.classList.add("row-locate");
                    setTimeout(() => row.classList.remove("row-locate"), 2000);
                    const memBtn = row.querySelector("[data-mem]");           // 自动展开角色列表
                    const next = row.nextElementSibling;
                    if (memBtn && !(next && next.classList.contains("tag-members"))) memBtn.click();
                };
                const reloadGrpRegistry = () => api("/api/tags/color-group")
                    .then(d => {
                        grpRegistry = (d && d.groups) || [];
                        renderGrpBar();
                        renderRows();   // 登记表变化后同步刷新行内分组下拉选项
                    })
                    .catch(() => {});
                const renderGrpBar = () => {
                    const groups = [...new Set([...grpRegistry, ...st.tags.map(t => t.color_group).filter(Boolean)])]
                        .sort((a, b) => a.localeCompare(b, "zh-CN"));
                    const n = g => st.tags.filter(t => t.color_group === g).length;
                    if (expandedGrp && !groups.includes(expandedGrp)) expandedGrp = null;   // 分组被解散/重命名后自动收起
                    grpBar.innerHTML =
                        '<div class="flex items-center gap-2 flex-wrap">' +
                        '<span class="text-xs" style="font-weight:700;color:var(--brown-d)">🎨 颜色分组</span>' +
                        (groups.length ? groups.map(g =>
                            '<span class="tg-chip' + (expandedGrp === g ? " tg-open" : "") + '" data-g="' + esc(g) + '">' +
                            '<button type="button" class="tg-name" data-tg-toggle="' + esc(g) + '" title="点击展开 / 收起该分组的全部标签">' +
                            (expandedGrp === g ? "📂" : "📁") + esc(g) + '·' + n(g) + '</button>' +
                            '<button type="button" class="tg-act" data-tg-rename="' + esc(g) + '" title="重命名分组（组内标签自动跟随）">✏️</button>' +
                            '<button type="button" class="tg-act" data-tg-scheme="' + esc(g) + '" title="为组内全部标签应用 RGB 相近的成组配色（统一色相、明度阶梯递变）">🌈 相近色</button>' +
                            '<button type="button" class="tg-act" data-tg-off="' + esc(g) + '" title="取消相近配色：组内标签改回互相区分度高的随机色（分组保留）">↩ 取消配色</button>' +
                            '</span>').join("") : '<span class="text-xs text-muted">尚未创建分组</span>') +
                        '<button type="button" class="btn btn-outline btn-xs" id="tg-new">＋ 新建分组</button>' +
                        '<span class="text-xs text-muted">在下方各行「分组」下拉中选择归属；未分组 ' + st.tags.filter(t => !t.color_group).length + ' 个</span>' +
                        '</div>' +
                        // 展开面板：当前展开分组的全部标签（跟随主列表排序方式与搜索关键词）
                        (expandedGrp ? renderGrpTagList(expandedGrp) : "");
                    $("#tg-new", grpBar).onclick = () => openGrpNameModal("", (name) => {
                        api("/api/tags/color-group", { method: "POST", body: { action: "create", name } })
                            .then(() => { toast("分组「" + name + "」已创建，可在下方各行选择归属", "ok"); return loadMeta(); })
                            .then(() => { renderRows(); reloadGrpRegistry(); })
                            .catch(e => toast(e.message, "error"));
                    });
                    $$("[data-tg-rename]", grpBar).forEach(b => b.onclick = () => {
                        const g = b.dataset.tgRename;
                        openGrpNameModal(g, (name) => {
                            api("/api/tags/color-group", { method: "POST", body: { action: "rename", from: g, to: name } })
                                .then(() => { toast("分组已重命名为「" + name + "」", "ok"); return loadMeta(); })
                                .then(() => { renderRows(); reloadGrpRegistry(); })
                                .catch(e => toast(e.message, "error"));
                        });
                    });
                    $$("[data-tg-scheme]", grpBar).forEach(b => b.onclick = () => applyGroupScheme(b.dataset.tgScheme));
                    $$("[data-tg-off]", grpBar).forEach(b => b.onclick = () => cancelGroupScheme(b.dataset.tgOff));
                    // 点击分组名称：展开 / 收起该分组的标签列表（再次点击收起）
                    $$("[data-tg-toggle]", grpBar).forEach(b => b.onclick = () => {
                        const g = b.dataset.tgToggle;
                        expandedGrp = expandedGrp === g ? null : g;
                        renderGrpBar();
                    });
                    // 点击分组面板中的标签名称：平滑滚动定位到该标签所在行并展开其角色列表
                    $$(".tg-tag-item[data-tid]", grpBar).forEach(b => b.onclick = () => locateTag(+b.dataset.tid));
                };
                // 搜索关键词变化时，展开面板同步过滤（主列表由 search.oninput 重渲染触发 renderGrpBar）

                /* 自定义排序：从 DOM 行序回写暂存序列并标记未保存 */
                const stageOrderChange = () => {
                    pendingOrder = $$(".mgr-row", list).map(r => +r.dataset.id);
                    orderDirty = true;
                    renderFoot();
                };
                const renderRows = () => {
                    const custom = sortMode === "custom";
                    search.disabled = custom;
                    search.placeholder = custom ? "自定义排序模式下不可搜索" : "搜索标签名称…";
                    let arr = st.tags.slice();
                    if (custom) {
                        const idMap = {};
                        st.tags.forEach(t => { idMap[t.id] = t; });
                        arr = pendingOrder.map(id => idMap[id]).filter(Boolean);
                        st.tags.forEach(t => { if (!pendingOrder.includes(t.id)) arr.push(t); });  // 补挂新建标签
                    } else if (sortMode === "usage") {
                        arr.sort((a, b) => (b.cnt || 0) - (a.cnt || 0) || a.name.localeCompare(b.name, "zh-CN"));
                    } else if (sortMode === "created_asc") {
                        arr.sort((a, b) => a.id - b.id);   // id 即创建顺序（AUTOINCREMENT）
                    } else if (sortMode === "created_desc") {
                        arr.sort((a, b) => b.id - a.id);
                    } else {
                        arr.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
                    }
                    const kw = custom ? "" : search.value.trim();
                    if (kw) arr = arr.filter(t => t.name.includes(kw));
                    const FOLD_N = 20;
                    const folded = !custom && !kw && arr.length > FOLD_N && !expanded;
                    const show = folded ? arr.slice(0, FOLD_N) : arr;
                    // 颜色分组下拉选项（登记表分组 + 标签实际归属，取并集）
                    const grpOpts = [...new Set([...grpRegistry, ...st.tags.map(t => t.color_group).filter(Boolean)])]
                        .sort((a, b) => a.localeCompare(b, "zh-CN"));
                    const grpSel = t =>
                        `<select class="inp inp-sm" data-tgrp style="width:106px" title="颜色分组：同组可一键应用 RGB 相近配色">` +
                        `<option value=""${t.color_group ? "" : " selected"}>未分组</option>` +
                        grpOpts.map(g => `<option value="${esc(g)}"${t.color_group === g ? " selected" : ""}>📁${esc(g)}</option>`).join("") +
                        `</select>`;
                    const rows = show.map(t =>
                        custom ?
                        `<div class="flex items-center gap-2 mb-2 mgr-row" data-id="${t.id}">` +
                        `<span class="drag-handle" data-drag title="按住拖动调整顺序（触屏可用右侧上下按钮）">⠿</span>` +
                        `<input class="inp" value="${esc(t.name)}" data-tname style="flex:1">` +
                        `<button type="button" class="btn btn-outline btn-xs" data-mem="${t.id}" style="width:96px" title="展开 / 收起该标签下的全部角色（点击角色名可打开其档案）">${t.cnt || 0} 名角色 ▾</button>` +
                        grpSel(t) +
                        `<input type="color" value="${esc(t.color || "#8b7355")}" data-tcolor style="width:44px;height:34px;border:none;background:none;cursor:pointer">` +
                        `<button class="btn btn-outline btn-xs" data-trand="${t.id}" title="随机更换颜色（全 RGB 空间生成，自动避开相近色调，立即保存）">🎲</button>` +
                        `<button class="btn btn-outline btn-xs" data-tpal="${t.id}" title="从 100 色预设池中选择颜色（立即保存）">🎨</button>` +
                        `<button class="btn btn-outline btn-xs" data-tup title="上移一位">▲</button>` +
                        `<button class="btn btn-outline btn-xs" data-tdown title="下移一位">▼</button>` +
                        `<button class="btn btn-outline btn-xs" data-tsave="${t.id}">保存</button>` +
                        `<button class="btn btn-danger btn-xs" data-tdel="${t.id}">删除</button></div>` :
                        `<div class="flex items-center gap-2 mb-2">` +
                        `<input class="inp" value="${esc(t.name)}" data-tname style="flex:1">` +
                        `<button type="button" class="btn btn-outline btn-xs" data-mem="${t.id}" style="width:96px" title="展开 / 收起该标签下的全部角色（点击角色名可打开其档案）">${t.cnt || 0} 名角色 ▾</button>` +
                        grpSel(t) +
                        `<input type="color" value="${esc(t.color || "#8b7355")}" data-tcolor style="width:44px;height:34px;border:none;background:none;cursor:pointer">` +
                        `<button class="btn btn-outline btn-xs" data-trand="${t.id}" title="随机更换颜色（全 RGB 空间生成，自动避开相近色调，立即保存）">🎲</button>` +
                        `<button class="btn btn-outline btn-xs" data-tpal="${t.id}" title="从 100 色预设池中选择颜色（立即保存）">🎨</button>` +
                        `<button class="btn btn-outline btn-xs" data-tsave="${t.id}">保存</button>` +
                        `<button class="btn btn-danger btn-xs" data-tdel="${t.id}">删除</button></div>`).join("");
                    list.innerHTML = rows ||
                        '<div class="text-sm text-muted mb-2">暂无标签</div>';
                    // 标签颜色实时预览：绑定每一行取色器（含新建行）
                    $$("[data-tcolor]", list).forEach(ci => bindColorInput(ci.closest(".mgr-row") || ci.closest(".flex")));
                    // 颜色分组下拉：切换归属立即保存（仅变更分组，名称/颜色等其他属性不变）
                    $$("[data-tgrp]", list).forEach(sel => {
                        sel.addEventListener("change", () => {
                            const row = sel.closest(".flex");
                            const tid = +row.querySelector("[data-trand]").dataset.trand;
                            const t = st.tags.find(x => x.id === tid);
                            if (!t) return;
                            api("/api/tags/" + tid, { method: "PUT", body: { name: t.name, color: t.color, color_group: sel.value } })
                                .then(() => {
                                    toast(sel.value ? "已将「" + t.name + "」移入分组「" + sel.value + "」" : "已将「" + t.name + "」移出分组", "ok");
                                    return loadMeta();
                                })
                                .then(() => { renderGrpBar(); renderRows(); })
                                .catch(e => toast(e.message, "error"));
                        });
                    });
                    // 「N 名角色」展开/收起：在行下方展开该标签的全部角色（点击角色名打开其档案）
                    $$("#tag-mgr-list [data-mem]", list).forEach(b => b.onclick = async () => {
                        const tid = +b.dataset.mem;
                        const row = b.closest(".flex");
                        const next = row.nextElementSibling;
                        if (next && next.classList.contains("tag-members")) {   // 已展开 → 收起
                            next.remove();
                            b.innerHTML = b.textContent.replace("▲", "▾");
                            return;
                        }
                        b.innerHTML = b.textContent.replace("▾", "▲");
                        const strip = document.createElement("div");
                        strip.className = "tag-members";
                        strip.innerHTML = '<span class="text-xs text-muted">正在加载角色…</span>';
                        row.insertAdjacentElement("afterend", strip);
                        try {
                            let members = memCache.get(tid);
                            if (!members) { members = await api("/api/tags/" + tid + "/characters"); memCache.set(tid, members); }
                            strip.innerHTML = members.length
                                ? '<span class="text-xs text-muted" style="margin-right:4px">共 ' + members.length + ' 个角色：</span>' +
                                  members.map(m => `<button type="button" class="tag-member-chip" data-cid="${m.id}" title="点击打开该角色档案">${esc(m.name)}</button>`).join("")
                                : '<span class="text-xs text-muted">暂无角色使用该标签</span>';
                            $$(".tag-member-chip", strip).forEach(cb => cb.onclick = () => {
                                closeModal(mask);        // 关闭标签管理
                                openChar(+cb.dataset.cid);   // 打开角色详情抽屉（完整信息）
                            });
                        } catch (e) {
                            strip.innerHTML = '<span class="text-xs text-muted">加载失败：' + esc(e.message || "未知错误") + '</span>';
                        }
                    });
                    renderGrpBar();
                    if (folded) {
                        list.insertAdjacentHTML("beforeend",
                            `<div class="text-center mt-1"><button class="btn btn-outline btn-xs" id="tag-mgr-more">展开全部列表（共 ${arr.length} 条）</button></div>`);
                        $("#tag-mgr-more", list).onclick = () => { expanded = true; renderRows(); };
                    } else if (arr.length > FOLD_N) {
                        list.insertAdjacentHTML("beforeend",
                            `<div class="text-center mt-1"><button class="btn btn-outline btn-xs" id="tag-mgr-more">收起列表</button></div>`);
                        $("#tag-mgr-more", list).onclick = () => { expanded = false; renderRows(); };
                    }
                    $$("[data-tsave]", list).forEach(b => b.onclick = () => {
                        const row = b.closest(".flex");
                        const name = $("[data-tname]", row).value.trim();
                        if (!name) { toast("标签名不能为空", "warn"); return; }
                        api("/api/tags/" + b.dataset.tsave, { method: "PUT", body: { name, color: $("[data-tcolor]", row).value } })
                            .then(() => { toast("标签已更新", "ok"); return loadMeta(); }).then(() => renderRows())
                            .catch(e => toast(e.message, "error"));
                    });
                    $$("[data-tdel]", list).forEach(b => b.onclick = () => qmodal({
                        title: "删除确认",
                        html: "<p>确定删除该标签吗？将解除与全部角色的关联。</p>",
                        buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "删除", value: 1, type: "danger" }],
                    }).then(v => {
                        if (v !== 1) return;
                        api("/api/tags/" + b.dataset.tdel, { method: "DELETE" })
                            .then(() => { toast("标签已删除", "ok"); return loadMeta(); })
                            .then(() => { pendingOrder = pendingOrder.filter(id => id !== +b.dataset.tdel); renderRows(); })
                            .catch(e => toast(e.message, "error"));
                    }));
                    /* 随机换色：在全 RGB 色彩空间内生成与其他标签区分度足够的随机色并立即保存（名称等其他属性不变） */
                    $$("[data-trand]", list).forEach(b => b.onclick = () => {
                        const tid = +b.dataset.trand;
                        const t = st.tags.find(x => x.id === tid);
                        if (!t) return;
                        const c = pickTagColorFree(st.tags.filter(x => x.id !== tid).map(x => x.color));
                        const row = b.closest(".flex");
                        const ci = $("[data-tcolor]", row);
                        if (ci) ci.value = c;               // 行内取色器即时反映新色
                        renderTagPreview(tid, c, undefined);
                        api("/api/tags/" + tid, { method: "PUT", body: { name: t.name, color: c } })
                            .then(() => { toast("已为「" + t.name + "」随机更换颜色（" + c + "）", "ok"); return loadMeta(); })
                            .then(() => renderRows())
                            .catch(e => toast(e.message, "error"));
                    });
                    /* 从 100 色预设池中自由选色（点击色块即应用并保存，名称等其他属性不变） */
                    $$("[data-tpal]", list).forEach(b => b.onclick = () => {
                        const tid = +b.dataset.tpal;
                        const t = st.tags.find(x => x.id === tid);
                        if (!t) return;
                        const row = b.closest(".flex");
                        openTagPalette((c) => {
                            const ci = $("[data-tcolor]", row);
                            if (ci) ci.value = c;
                            renderTagPreview(tid, c, undefined);
                            api("/api/tags/" + tid, { method: "PUT", body: { name: t.name, color: c } })
                                .then(() => { toast("已将「" + t.name + "」颜色更新为 " + c, "ok"); return loadMeta(); })
                                .then(() => renderRows())
                                .catch(e => toast(e.message, "error"));
                        });
                    });
                    if (custom) {
                        $$("[data-tup]", list).forEach(b => b.onclick = () => {
                            const row = b.closest(".mgr-row");
                            const prev = row.previousElementSibling;
                            if (prev && prev.classList.contains("mgr-row")) { list.insertBefore(row, prev); stageOrderChange(); }
                        });
                        $$("[data-tdown]", list).forEach(b => b.onclick = () => {
                            const row = b.closest(".mgr-row");
                            const next = row.nextElementSibling;
                            if (next && next.classList.contains("mgr-row")) { list.insertBefore(next, row); stageOrderChange(); }
                        });
                    }
                };
                /* 底部操作区：自定义排序模式提供 保存 / 放弃 / 恢复默认 */
                const renderFoot = () => {
                    const foot = $(".modal-foot", panel.parentNode);
                    if (sortMode === "custom") {
                        foot.innerHTML =
                            '<button class="btn btn-gold btn-sm" id="tag-sort-save"' + (orderDirty ? "" : " disabled") + '>保存排序</button>' +
                            '<button class="btn btn-outline btn-sm" id="tag-sort-cancel"' + (orderDirty ? "" : " disabled") + '>放弃修改</button>' +
                            '<button class="btn btn-outline btn-sm" id="tag-sort-reset" title="清除自定义顺序，恢复按名称排序">恢复默认排序</button>' +
                            '<button class="btn btn-sm" id="tag-new-btn">＋ 新建标签</button>';
                        $("#tag-sort-save", foot).onclick = () => {
                            if (!orderDirty) return;
                            api("/api/tags/reorder", { method: "POST", body: { ids: pendingOrder } })
                                .then(() => { toast("标签排序已保存，各页面同步生效", "ok"); return loadMeta(); })
                                .then(() => { pendingOrder = st.tags.map(t => t.id); orderDirty = false; renderRows(); })
                                .catch(e => toast(e.message, "error"));
                        };
                        $("#tag-sort-cancel", foot).onclick = () => {
                            if (!orderDirty) return;
                            pendingOrder = st.tags.map(t => t.id);
                            orderDirty = false;
                            renderRows();
                            toast("已放弃未保存的排序修改", "info");
                        };
                        $("#tag-sort-reset", foot).onclick = () => qmodal({
                            title: "恢复默认排序",
                            html: "<p>确定清除全部标签的自定义排序吗？</p><p class='text-sm text-muted'>恢复后各页面将按标签名称顺序展示；未保存的拖拽修改也会一并放弃。</p>",
                            buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "恢复默认", value: 1, type: "danger" }],
                        }).then(v => {
                            if (v !== 1) return;
                            api("/api/tags/reorder", { method: "POST", body: { reset: true } })
                                .then(() => { toast("已恢复标签默认排序", "ok"); return loadMeta(); })
                                .then(() => { pendingOrder = st.tags.map(t => t.id); orderDirty = false; renderRows(); })
                                .catch(e => toast(e.message, "error"));
                        });
                    } else {
                        foot.innerHTML = '<button class="btn btn-sm" id="tag-new-btn">＋ 新建标签</button>';
                    }
                    $("#tag-new-btn", foot).onclick = () => {
                        const row = document.createElement("div");
                        row.className = "flex items-center gap-2 mt-2";
                        // 初始色即自动分配：全 RGB 空间生成、与现有标签保持高区分度（无感知完成，无需用户操作）
                        row.innerHTML = '<input class="inp" placeholder="新标签名" data-tname style="flex:1">' +
                            '<input type="color" value="' + pickTagColorFree(st.tags.map(t => t.color)) + '" data-tcolor style="width:44px;height:34px;border:none;background:none;cursor:pointer">' +
                            '<button class="btn btn-outline btn-xs" data-troll title="换一个随机颜色（全 RGB 空间生成，自动避开相近色调）">🎲</button>' +
                            '<button class="btn btn-outline btn-xs" data-tpal-new title="从 100 色预设池中选择颜色">🎨</button>' +
                            '<button class="btn btn-gold btn-xs" data-tadd>添加</button>';
                        const first = list.firstElementChild;
                        list.insertBefore(row, first);
                        expanded = true;
                        $("[data-troll]", row).onclick = () => {
                            $("[data-tcolor]", row).value = pickTagColorFree(st.tags.map(t => t.color));
                            renderTagPreview(null, $("[data-tcolor]", row).value, $("[data-tname]", row).value);
                        };
                        $("[data-tpal-new]", row).onclick = () => {
                            openTagPalette((c) => {
                                $("[data-tcolor]", row).value = c;
                                renderTagPreview(null, c, $("[data-tname]", row).value);
                            });
                        };
                        $("[data-tadd]", row).onclick = () => {
                            const name = $("[data-tname]", row).value.trim();
                            if (!name) { toast("标签名不能为空", "warn"); return; }
                            api("/api/tags", { method: "POST", body: { name, color: $("[data-tcolor]", row).value } })
                                .then(() => { toast("标签已创建", "ok"); return loadMeta(); }).then(() => renderRows())
                                .catch(e => toast(e.message, "error"));
                        };
                    };
                };
                renderRows();
                renderFoot();
                reloadGrpRegistry();   // 加载颜色分组登记表（含空分组）
                /* 自定义排序拖拽：仅拖拽手柄可发起；拖动中行节点实时跟随（DOM 移动，不丢输入内容） */
                let dragEl = null;
                list.addEventListener("mousedown", e => {
                    const h = e.target.closest("[data-drag]");
                    if (!h) return;
                    const row = h.closest(".mgr-row");
                    if (row) row.draggable = true;
                });
                list.addEventListener("dragstart", e => {
                    const row = e.target.closest && e.target.closest(".mgr-row");
                    if (!row || sortMode !== "custom") { e.preventDefault(); return; }
                    dragEl = row;
                    row.classList.add("dragging-row");
                    try {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", row.dataset.id);
                    } catch (_) {}
                });
                list.addEventListener("dragover", e => {
                    if (!dragEl || sortMode !== "custom") return;
                    e.preventDefault();
                    const row = e.target.closest(".mgr-row");
                    if (!row || row === dragEl || !list.contains(row)) return;
                    const rect = row.getBoundingClientRect();
                    const before = (e.clientY - rect.top) < rect.height / 2;
                    list.insertBefore(dragEl, before ? row : row.nextSibling);
                });
                list.addEventListener("drop", e => e.preventDefault());
                list.addEventListener("dragend", () => {
                    if (!dragEl) return;
                    dragEl.classList.remove("dragging-row");
                    dragEl.draggable = false;
                    dragEl = null;
                    stageOrderChange();
                });
                /* 初始化预览：弹窗刚打开即渲染默认预览卡（以首个标签演示，未动取色器也可见），保证预览区非空 */
                renderTagPreview(st.tags.length ? st.tags[0].id : null);
                sortSel.onchange = () => {
                    sortMode = sortSel.value;
                    localStorage.setItem(KEY_tagSort, sortMode);
                    expanded = false;
                    renderRows();
                    renderFoot();
                };
                search.oninput = () => { expanded = false; renderRows(); };
            },
        });
    }

    /** 角色顺序调整弹窗：拖拽 / ▲▼ 微调 + 拼音 / 创建时间等一键排序（交互模式同标签管理弹窗）。
        与标签管理的差异：任意排序模式下都会把计算出的新顺序暂存（orderDirty），
        点「保存排序」即落库生效；「自定义排序（拖拽）」用于在排序结果基础上手工微调。 */
    function openCharOrderManager() {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        const KEY_charOrderSort = "oc_char_order_sort";
        let sortMode = localStorage.getItem(KEY_charOrderSort) || "custom";
        let pendingOrder = st.chars.map(c => c.id);   // 暂存顺序（完整 id 序列，保存前不落库）
        let orderDirty = false;
        const mask = openModal({
            title: "调整角色顺序", wide: true,
            html: '<div class="flex items-center gap-2 mb-2">' +
                  '<input class="inp inp-sm" id="char-order-search" placeholder="搜索角色名称…" style="flex:1">' +
                  '<select class="inp inp-sm" id="char-order-sort" style="width:190px">' +
                  '<option value="custom">自定义排序（拖拽）</option>' +
                  '<option value="pinyin">拼音首字母排序</option>' +
                  '<option value="created_asc">创建时间排序（早→新）</option>' +
                  '<option value="created_desc">创建时间排序（新→早）</option>' +
                  '<option value="updated_desc">最近更新排序（新→早）</option>' +
                  '</select></div>' +
                  '<div class="mgr-tip">💡 <span><b>调整首页角色顺序</b>：选择拼音 / 创建时间等排序方式会立即暂存为新顺序（可点底部「保存排序」生效）；切到「自定义排序（拖拽）」后，按住 <span class="drag-handle" title="拖动调整顺序">⠿</span> 手柄拖动整行，或用 ▲▼ 微调，再保存即可。</span></div>' +
                  '<div id="char-order-list" style="max-height:52vh;overflow-y:auto;padding-right:4px"></div>',
            onMount(panel) {
                const list = $("#char-order-list", panel);
                const search = $("#char-order-search", panel);
                const sortSel = $("#char-order-sort", panel);
                sortSel.value = sortMode;

                /* 计算当前排序模式下的全量顺序（不受搜索过滤影响——搜索仅改变显示） */
                const computeOrder = () => {
                    const arr = st.chars.slice();
                    if (sortMode === "created_asc") arr.sort((a, b) => a.id - b.id);
                    else if (sortMode === "created_desc") arr.sort((a, b) => b.id - a.id);
                    else if (sortMode === "updated_desc") arr.sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
                    else if (sortMode === "pinyin") arr.sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh-CN"));
                    else arr.sort((a, b) => pendingOrder.indexOf(a.id) - pendingOrder.indexOf(b.id));   // custom：按暂存序
                    return arr;
                };

                const stageOrderChange = () => {
                    pendingOrder = $$(".mgr-row", list).map(r => +r.dataset.id);
                    orderDirty = true;
                    renderFoot();
                };

                const renderRows = () => {
                    const custom = sortMode === "custom";
                    search.disabled = custom;
                    search.placeholder = custom ? "自定义排序模式下不可搜索" : "搜索角色名称…";
                    let arr = computeOrder();
                    const kw = custom ? "" : search.value.trim();
                    if (kw) arr = arr.filter(c => (c.name || "").includes(kw));
                    list.innerHTML = arr.map(c =>
                        `<div class="flex items-center gap-2 mb-2 mgr-row" data-id="${c.id}">` +
                        (custom ? `<span class="drag-handle" data-drag title="按住拖动调整顺序">⠿</span>` : "") +
                        (c.cover_eff || c.cover
                            ? `<img class="co-thumb" src="${imgUrl(c.cover_eff || c.cover)}" onerror="imgErr(this)" alt="">`
                            : `<span class="co-thumb co-thumb-ph">${esc((c.name || "?")[0])}</span>`) +
                        `<div style="flex:1;min-width:0">` +
                            `<div style="font-weight:700;color:var(--brown-d)">${esc(c.name || "未命名角色")}` +
                            (c.pinned ? ' <span class="pin-badge">📌 置顶</span>' : "") + `</div>` +
                            `<div class="text-xs text-muted">创建于 ${esc((c.created_at || "—").slice(0, 10))} · 更新于 ${esc((c.updated_at || "—").slice(0, 10))}</div>` +
                        `</div>` +
                        (custom
                            ? `<button type="button" class="btn btn-outline btn-xs" data-cup title="上移一位">▲</button>` +
                              `<button type="button" class="btn btn-outline btn-xs" data-cdown title="下移一位">▼</button>`
                            : "") +
                        `</div>`).join("") ||
                        '<div class="text-sm text-muted mb-2">暂无角色</div>';
                    if (custom) {
                        $$("[data-cup]", list).forEach(b => b.onclick = () => {
                            const row = b.closest(".mgr-row");
                            const prev = row.previousElementSibling;
                            if (prev && prev.classList.contains("mgr-row")) { list.insertBefore(row, prev); stageOrderChange(); }
                        });
                        $$("[data-cdown]", list).forEach(b => b.onclick = () => {
                            const row = b.closest(".mgr-row");
                            const next = row.nextElementSibling;
                            if (next && next.classList.contains("mgr-row")) { list.insertBefore(next, row); stageOrderChange(); }
                        });
                    }
                };

                const renderFoot = () => {
                    const foot = $(".modal-foot", panel.parentNode);
                    foot.innerHTML =
                        '<button class="btn btn-gold btn-sm" id="char-order-save"' + (orderDirty ? "" : " disabled") + '>保存排序</button>' +
                        '<button class="btn btn-outline btn-sm" id="char-order-cancel"' + (orderDirty ? "" : " disabled") + '>放弃修改</button>' +
                        '<button class="btn btn-outline btn-sm" id="char-order-reset" title="清除自定义顺序，恢复系统默认（创建先后）">恢复默认排序</button>';
                    $("#char-order-save", foot).onclick = () => {
                        if (!orderDirty) return;
                        api("/api/characters/reorder", { method: "POST", body: { ids: pendingOrder } })
                            .then(async () => {
                                toast("角色顺序已保存，首页同步生效", "ok");
                                await loadData();   // 重新拉取服务端权威顺序并重绘首页
                                pendingOrder = st.chars.map(c => c.id);
                                orderDirty = false;
                                renderRows(); renderFoot();
                            })
                            .catch(e => toast(e.message, "error"));
                    };
                    $("#char-order-cancel", foot).onclick = () => {
                        if (!orderDirty) return;
                        pendingOrder = st.chars.map(c => c.id);
                        orderDirty = false;
                        renderRows(); renderFoot();
                        toast("已放弃未保存的排序修改", "info");
                    };
                    $("#char-order-reset", foot).onclick = () => qmodal({
                        title: "恢复默认排序",
                        html: "<p>确定清除全部角色的自定义排序吗？</p><p class='text-sm text-muted'>恢复后首页将按角色创建先后顺序展示；未保存的拖拽修改也会一并放弃。</p>",
                        buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "恢复默认", value: 1, type: "danger" }],
                    }).then(v => {
                        if (v !== 1) return;
                        api("/api/characters/reorder", { method: "POST", body: { reset: true } })
                            .then(async () => {
                                toast("已恢复默认排序", "ok");
                                await loadData();
                                pendingOrder = st.chars.map(c => c.id);
                                orderDirty = false;
                                renderRows(); renderFoot();
                            })
                            .catch(e => toast(e.message, "error"));
                    });
                };

                sortSel.onchange = () => {
                    sortMode = sortSel.value;
                    localStorage.setItem(KEY_charOrderSort, sortMode);
                    if (sortMode !== "custom") {
                        // 一键排序立即暂存为新顺序（保存后落库；切回自定义可继续微调）
                        pendingOrder = computeOrder().map(c => c.id);
                        orderDirty = true;
                    }
                    renderRows(); renderFoot();
                };
                search.oninput = renderRows;
                renderRows(); renderFoot();

                /* 拖拽（仅自定义模式）：仅手柄可发起，行节点实时跟随 */
                let dragEl = null;
                list.addEventListener("mousedown", e => {
                    const h = e.target.closest("[data-drag]");
                    if (!h) return;
                    const row = h.closest(".mgr-row");
                    if (row) row.draggable = true;
                });
                list.addEventListener("dragstart", e => {
                    const row = e.target.closest && e.target.closest(".mgr-row");
                    if (!row || sortMode !== "custom") { e.preventDefault(); return; }
                    dragEl = row;
                    row.classList.add("dragging-row");
                    try {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", row.dataset.id);
                    } catch (_) {}
                });
                list.addEventListener("dragover", e => {
                    if (!dragEl || sortMode !== "custom") return;
                    e.preventDefault();
                    const row = e.target.closest(".mgr-row");
                    if (!row || row === dragEl || !list.contains(row)) return;
                    const rect = row.getBoundingClientRect();
                    const before = (e.clientY - rect.top) < rect.height / 2;
                    list.insertBefore(dragEl, before ? row : row.nextSibling);
                });
                list.addEventListener("drop", e => e.preventDefault());
                list.addEventListener("dragend", () => {
                    if (!dragEl) return;
                    dragEl.classList.remove("dragging-row");
                    dragEl.draggable = false;
                    dragEl = null;
                    stageOrderChange();
                });
            },
        });
    }

    /** 分组管理弹窗：新建 / 重命名 / 删除 / 自定义排序（拼音/使用量/拖拽排序切换、搜索、超长折叠；删除分组不删除角色） */
    function openGroupManager() {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        let sortMode = localStorage.getItem(KEY_groupSort) || "pinyin";
        let expanded = false;
        let pendingOrder = st.groups.map(g => g.id);   // 自定义排序暂存（完整 id 序列，保存前不落库）
        let orderDirty = false;
        const mask = openModal({
            title: "故事分组管理", wide: true,
            html: '<div class="flex items-center gap-2 mb-2">' +
                  '<input class="inp inp-sm" id="group-mgr-search" placeholder="搜索分组名称…" style="flex:1">' +
                  '<select class="inp inp-sm" id="group-mgr-sort" style="width:170px">' +
                  '<option value="pinyin">拼音首字母排序</option>' +
                  '<option value="usage">使用量排序（高→低）</option>' +
                  '<option value="custom">自定义排序（拖拽）</option>' +
                  '</select></div>' +
                  '<div class="mgr-tip">💡 <span><b>支持自定义排序</b>：切换到「自定义排序（拖拽）」后，按住 <span class="drag-handle" title="拖动调整顺序">⠿</span> 手柄拖动整行，或用 ▲▼ 微调顺序；点击底部「保存排序」后各页面同步生效。</span></div>' +
                  '<div id="group-mgr-list"></div>' +
                  '<div class="warn-box mt-3">删除分组会移入回收站（可恢复），仅解除与角色的关联，不会删除任何角色。</div>',
            onMount(panel) {
                const list = $("#group-mgr-list", panel);
                const search = $("#group-mgr-search", panel);
                const sortSel = $("#group-mgr-sort", panel);
                sortSel.value = sortMode;
                /* ---- 分组成员管理（单分组展开面板）：查看成员 / 搜索加入 / 全选全不选 / 移除 / 调整归属 ----
                   归属维度 = 角色「默认状态」（首页卡片与分组视图一致）；其他状态的分组归属不受影响 */
                let memberGid = null;       // 当前展开成员面板的分组 id（null = 全部收起）
                let memberData = [];        // 该分组成员 [{id, name, cover}]
                let memberChars = [];       // 全量角色缓存（候选池）
                let memberKw = "";          // 候选搜索词
                let candsOpen = false;      // 候选列表折叠状态（false = 仅显示前 30 个）
                const addSel = new Set();   // 待加入勾选（cid）
                const loadMembers = async (gid) => {
                    try { memberData = await api("/api/group-members?gid=" + gid) || []; }
                    catch (e) { toast(e.message, "error"); memberData = []; }
                };
                /** 成员变更后：分组计数 + 首页角色卡同步刷新 + 面板重载 */
                const afterMemberChange = async () => {
                    await loadMeta();
                    await loadData();      // 角色卡同步刷新（分组封条实时更新）
                    await loadMembers(memberGid);
                    renderRows();
                };
                const renderMemberPanel = () => {
                    if (memberGid === null) return;
                    const g = st.groups.find(x => x.id === memberGid);
                    if (!g) { memberGid = null; return; }
                    const anchor = list.querySelector('[data-gsave="' + memberGid + '"]');
                    const host = anchor ? anchor.closest(".flex") : null;
                    const html =
                        '<div class="gm-member-panel" data-gid="' + memberGid + '">' +
                          '<div class="flex items-center gap-2" style="margin-bottom:8px">' +
                            '<span class="text-xs" style="font-weight:700;color:var(--brown-d)">👥 「' + esc(g.name) + '」成员 · ' + memberData.length + ' 个</span>' +
                            '<span class="text-xs text-muted">（归属按角色默认状态计入；其他状态的分组归属不受影响）</span>' +
                            '<span style="flex:1"></span>' +
                            '<button type="button" class="btn btn-outline btn-xs" data-gmem-close>▲ 收起</button>' +
                          '</div>' +
                          (memberData.length
                            ? '<div class="gm-m-list">' + memberData.map(m =>
                                '<div class="gm-m-row" data-cid="' + m.id + '">' +
                                  (m.cover ? '<img class="gm-m-avatar" src="' + imgUrl(m.cover) + '" onerror="imgErr(this)" alt="">'
                                           : '<span class="gm-m-avatar gm-m-ph">' + esc((m.name || "?")[0]) + '</span>') +
                                  '<span class="gm-m-name">' + esc(m.name || "未命名") + '</span>' +
                                  '<select class="inp inp-sm gm-m-move" title="调整该角色所属的故事分组（默认状态维度）">' +
                                    st.groups.map(x => '<option value="' + x.id + '"' + (x.id === memberGid ? " selected" : "") + '>' + esc(x.name) + '</option>').join("") +
                                  '</select>' +
                                  '<button type="button" class="btn btn-danger btn-xs gm-m-del" title="将该角色移出本分组（其他分组归属不变）">移除</button>' +
                                '</div>').join("") + '</div>'
                            : '<div class="text-xs text-muted" style="margin-bottom:8px">该分组暂无成员，可从下方搜索并加入角色。</div>') +
                          '<div class="gm-m-addbar">' +
                            '<input class="inp inp-sm gm-m-search" placeholder="按角色名称搜索并加入…" value="' + esc(memberKw) + '">' +
                            '<button type="button" class="btn btn-outline btn-xs" data-gmem-selall title="勾选当前搜索结果中的全部角色">☑ 全选当前结果</button>' +
                            '<button type="button" class="btn btn-outline btn-xs" data-gmem-selnone title="清空已勾选（不加入）">☐ 全不选</button>' +
                            '<button type="button" class="btn btn-gold btn-xs" data-gmem-add' + (addSel.size ? "" : " disabled") + '>✔ 加入所选（' + addSel.size + '）</button>' +
                          '</div>' +
                          '<div class="gm-m-cands"></div>' +
                        '</div>';
                    if (host) host.insertAdjacentHTML("afterend", html);
                    else list.insertAdjacentHTML("beforeend", html);
                    const panelEl = host ? host.nextElementSibling : list.lastElementChild;
                    const updAddBtn = () => {
                        const addBtn = panelEl.querySelector("[data-gmem-add]");
                        addBtn.textContent = "✔ 加入所选（" + addSel.size + "）";
                        addBtn.disabled = !addSel.size;
                    };
                    const bindCandBox = () => {
                        panelEl.querySelectorAll(".gm-m-cands input[type=checkbox]").forEach(cb => cb.addEventListener("change", () => {
                            const cid = +cb.dataset.cid;
                            if (cb.checked) addSel.add(cid); else addSel.delete(cid);
                            updAddBtn();
                        }));
                    };
                    // 候选渲染：默认折叠为前 30 个，超过时提供「展开全部候选 / 收起」切换
                    const CAND_FOLD_N = 30;
                    const renderCands = () => {
                        const kwL = memberKw.toLowerCase();
                        const all = memberChars
                            .filter(c => !memberData.some(m => m.id === c.id))
                            .filter(c => !memberKw || (c.name || "").toLowerCase().includes(kwL));
                        const shown = candsOpen ? all : all.slice(0, CAND_FOLD_N);
                        const box = panelEl.querySelector(".gm-m-cands");
                        box.innerHTML =
                            (all.length
                              ? shown.map(c => '<label class="gm-m-cand"><input type="checkbox" data-cid="' + c.id + '"' + (addSel.has(c.id) ? " checked" : "") + '><span>' + esc(c.name || "未命名") + '</span></label>').join("")
                              : '<div class="text-xs text-muted" style="padding:4px 2px">无匹配的候选角色</div>') +
                            (all.length > CAND_FOLD_N
                              ? '<div style="text-align:center;margin-top:8px">' +
                                '<button type="button" class="btn btn-outline btn-xs" data-gmem-more>' +
                                (candsOpen ? "▲ 收起候选列表" : "▼ 展开全部候选（共 " + all.length + " 个）") + '</button></div>'
                              : "");
                        bindCandBox();
                        const more = box.querySelector("[data-gmem-more]");
                        if (more) more.onclick = () => { candsOpen = !candsOpen; renderCands(); };
                    };
                    renderCands();
                    panelEl.querySelector("[data-gmem-close]").onclick = () => { memberGid = null; renderRows(); };
                    // 全选 / 全不选（作用于当前搜索结果的全部候选，含折叠未显示项；勾选状态在展开后可见）
                    panelEl.querySelector("[data-gmem-selall]").onclick = () => {
                        const kwL = memberKw.toLowerCase();
                        memberChars
                            .filter(c => !memberData.some(m => m.id === c.id))
                            .filter(c => !memberKw || (c.name || "").toLowerCase().includes(kwL))
                            .forEach(c => addSel.add(c.id));
                        renderCands();
                        updAddBtn();
                    };
                    panelEl.querySelector("[data-gmem-selnone]").onclick = () => {
                        addSel.clear();
                        renderCands();
                        updAddBtn();
                    };
                    // 加入所选
                    panelEl.querySelector("[data-gmem-add]").onclick = async () => {
                        if (!addSel.size) return;
                        try {
                            await api("/api/group-members", {
                                method: "POST",
                                body: { add: [...addSel].map(cid => ({ cid, gid: memberGid })) },
                            });
                            addSel.clear();
                            await afterMemberChange();
                            toast("所选角色已加入分组「" + g.name + "」", "ok");
                        } catch (e) { toast(e.message, "error"); }
                    };
                    // 候选搜索（仅重渲染候选区，保持输入焦点；折叠状态保持）
                    panelEl.querySelector(".gm-m-search").addEventListener("input", (e) => {
                        memberKw = e.target.value.trim();
                        renderCands();
                    });
                    // 成员移除
                    panelEl.querySelectorAll(".gm-m-del").forEach(b => b.onclick = async () => {
                        const cid = +b.closest(".gm-m-row").dataset.cid;
                        try {
                            await api("/api/group-members", { method: "POST", body: { remove: [{ cid, gid: memberGid }] } });
                            await afterMemberChange();
                            toast("已将该角色移出分组", "ok");
                        } catch (e) { toast(e.message, "error"); }
                    });
                    // 调整归属（移动到其他分组）
                    panelEl.querySelectorAll(".gm-m-move").forEach(sel => sel.addEventListener("change", async () => {
                        const cid = +sel.closest(".gm-m-row").dataset.cid;
                        const to = +sel.value;
                        if (to === memberGid) return;
                        try {
                            await api("/api/group-members", {
                                method: "POST",
                                body: { remove: [{ cid, gid: memberGid }], add: [{ cid, gid: to }] },
                            });
                            await afterMemberChange();
                            toast("已调整该角色的分组归属", "ok");
                        } catch (e) { toast(e.message, "error"); }
                    }));
                };
                /* 自定义排序：从 DOM 行序回写暂存序列并标记未保存 */
                const stageOrderChange = () => {
                    pendingOrder = $$(".mgr-row", list).map(r => +r.dataset.id);
                    orderDirty = true;
                    renderFoot();
                };
                const renderRows = () => {
                    const custom = sortMode === "custom";
                    search.disabled = custom;
                    search.placeholder = custom ? "自定义排序模式下不可搜索" : "搜索分组名称…";
                    let arr = st.groups.slice();
                    if (custom) {
                        const idMap = {};
                        st.groups.forEach(g => { idMap[g.id] = g; });
                        arr = pendingOrder.map(id => idMap[id]).filter(Boolean);
                        st.groups.forEach(g => { if (!pendingOrder.includes(g.id)) arr.push(g); });  // 补挂新建分组
                    } else if (sortMode === "usage") {
                        arr.sort((a, b) => (b.cnt || 0) - (a.cnt || 0) || a.name.localeCompare(b.name, "zh-CN"));
                    } else {
                        arr.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
                    }
                    const kw = custom ? "" : search.value.trim();
                    if (kw) arr = arr.filter(g => g.name.includes(kw));
                    const FOLD_N = 20;
                    const folded = !custom && !kw && arr.length > FOLD_N && !expanded;
                    const show = folded ? arr.slice(0, FOLD_N) : arr;
                    const rows = show.map(g =>
                        custom ?
                        `<div class="flex items-center gap-2 mb-2 mgr-row" data-id="${g.id}">` +
                        `<span class="drag-handle" data-drag title="按住拖动调整顺序（触屏可用右侧上下按钮）">⠿</span>` +
                        `<input class="inp" value="${esc(g.name)}" data-gname style="flex:1">` +
                        `<span class="text-xs text-muted" style="width:70px">${(g.cnt || 0)} 名角色</span>` +
                        `<button class="btn btn-outline btn-xs" data-gmem="${g.id}" title="查看并管理该分组下的角色（加入 / 移除 / 调整归属）">👥 成员</button>` +
                        `<button class="btn btn-outline btn-xs" data-gup title="上移一位">▲</button>` +
                        `<button class="btn btn-outline btn-xs" data-gdown title="下移一位">▼</button>` +
                        `<button class="btn btn-outline btn-xs" data-gsave="${g.id}">重命名</button>` +
                        `<button class="btn btn-danger btn-xs" data-gdel="${g.id}">删除</button></div>` :
                        `<div class="flex items-center gap-2 mb-2">` +
                        `<input class="inp" value="${esc(g.name)}" data-gname style="flex:1">` +
                        `<span class="text-xs text-muted" style="width:70px">${(g.cnt || 0)} 名角色</span>` +
                        `<button class="btn btn-outline btn-xs" data-gmem="${g.id}" title="查看并管理该分组下的角色（加入 / 移除 / 调整归属）">👥 成员</button>` +
                        `<button class="btn btn-outline btn-xs" data-gsave="${g.id}">重命名</button>` +
                        `<button class="btn btn-danger btn-xs" data-gdel="${g.id}">删除</button></div>`).join("");
                    list.innerHTML = rows || '<div class="text-sm text-muted mb-2">暂无分组</div>';
                    if (folded) {
                        list.insertAdjacentHTML("beforeend",
                            `<div class="text-center mt-1"><button class="btn btn-outline btn-xs" id="group-mgr-more">展开全部列表（共 ${arr.length} 条）</button></div>`);
                        $("#group-mgr-more", list).onclick = () => { expanded = true; renderRows(); };
                    } else if (arr.length > FOLD_N) {
                        list.insertAdjacentHTML("beforeend",
                            `<div class="text-center mt-1"><button class="btn btn-outline btn-xs" id="group-mgr-more">收起列表</button></div>`);
                        $("#group-mgr-more", list).onclick = () => { expanded = false; renderRows(); };
                    }
                    $$("[data-gsave]", list).forEach(b => b.onclick = () => {
                        const name = $("[data-gname]", b.closest(".flex")).value.trim();
                        if (!name) { toast("分组名不能为空", "warn"); return; }
                        api("/api/groups/" + b.dataset.gsave, { method: "PUT", body: { name } })
                            .then(() => { toast("分组已重命名", "ok"); return loadMeta(); }).then(() => renderRows())
                            .catch(e => toast(e.message, "error"));
                    });
                    $$("[data-gdel]", list).forEach(b => b.onclick = () => qmodal({
                        title: "移入回收站确认",
                        html: "<p>确定将该分组移入回收站吗？角色档案不会被删除，仅暂时解除归属关联。</p>"
                            + "<p class='text-sm text-muted'>可在「回收站」页面恢复分组及其角色归属。</p>",
                        buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "移入回收站", value: 1, type: "danger" }],
                    }).then(v => {
                        if (v !== 1) return;
                        api("/api/groups/" + b.dataset.gdel, { method: "DELETE" })
                            .then(() => { toast("分组已移入回收站", "ok"); return loadMeta(); })
                            .then(() => { pendingOrder = pendingOrder.filter(id => id !== +b.dataset.gdel); renderRows(); })
                            .catch(e => toast(e.message, "error"));
                    }));
                    if (custom) {
                        $$("[data-gup]", list).forEach(b => b.onclick = () => {
                            const row = b.closest(".mgr-row");
                            const prev = row.previousElementSibling;
                            if (prev && prev.classList.contains("mgr-row")) { list.insertBefore(row, prev); stageOrderChange(); }
                        });
                        $$("[data-gdown]", list).forEach(b => b.onclick = () => {
                            const row = b.closest(".mgr-row");
                            const next = row.nextElementSibling;
                            if (next && next.classList.contains("mgr-row")) { list.insertBefore(next, row); stageOrderChange(); }
                        });
                    }
                    // 成员管理入口：展开 / 收起该分组的成员面板（行重渲染后展开态自动恢复）
                    $$("[data-gmem]", list).forEach(b => b.onclick = async () => {
                        const gid = +b.dataset.gmem;
                        if (memberGid === gid) { memberGid = null; renderRows(); return; }
                        memberGid = gid;
                        addSel.clear(); memberKw = ""; candsOpen = false;   // 新分组回到折叠默认
                        if (!memberChars.length) {
                            try { memberChars = await api(API_CHARS); }
                            catch (e) { toast(e.message, "error"); return; }
                        }
                        await loadMembers(gid);
                        renderRows();
                    });
                    renderMemberPanel();
                };
                /* 底部操作区：自定义排序模式提供 保存 / 放弃 / 恢复默认 */
                const renderFoot = () => {
                    const foot = $(".modal-foot", panel.parentNode);
                    if (sortMode === "custom") {
                        foot.innerHTML =
                            '<button class="btn btn-gold btn-sm" id="group-sort-save"' + (orderDirty ? "" : " disabled") + '>保存排序</button>' +
                            '<button class="btn btn-outline btn-sm" id="group-sort-cancel"' + (orderDirty ? "" : " disabled") + '>放弃修改</button>' +
                            '<button class="btn btn-outline btn-sm" id="group-sort-reset" title="清除自定义顺序，恢复按名称排序">恢复默认排序</button>' +
                            '<button class="btn btn-sm" id="group-new-btn">＋ 新建分组</button>';
                        $("#group-sort-save", foot).onclick = () => {
                            if (!orderDirty) return;
                            api("/api/groups/reorder", { method: "POST", body: { ids: pendingOrder } })
                                .then(() => { toast("分组排序已保存，各页面同步生效", "ok"); return loadMeta(); })
                                .then(() => { pendingOrder = st.groups.map(g => g.id); orderDirty = false; renderRows(); })
                                .catch(e => toast(e.message, "error"));
                        };
                        $("#group-sort-cancel", foot).onclick = () => {
                            if (!orderDirty) return;
                            pendingOrder = st.groups.map(g => g.id);
                            orderDirty = false;
                            renderRows();
                            toast("已放弃未保存的排序修改", "info");
                        };
                        $("#group-sort-reset", foot).onclick = () => qmodal({
                            title: "恢复默认排序",
                            html: "<p>确定清除全部分组的自定义排序吗？</p><p class='text-sm text-muted'>恢复后各页面将按分组名称顺序展示；「分组堆叠视图」的分组顺序也会回到默认；未保存的拖拽修改也会一并放弃。</p>",
                            buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "恢复默认", value: 1, type: "danger" }],
                        }).then(v => {
                            if (v !== 1) return;
                            api("/api/groups/reorder", { method: "POST", body: { reset: true } })
                                .then(() => { toast("已恢复分组默认排序", "ok"); return loadMeta(); })
                                .then(() => { pendingOrder = st.groups.map(g => g.id); orderDirty = false; renderRows(); })
                                .catch(e => toast(e.message, "error"));
                        });
                    } else {
                        foot.innerHTML = '<button class="btn btn-sm" id="group-new-btn">＋ 新建分组</button>';
                    }
                    $("#group-new-btn", foot).onclick = () => {
                        const row = document.createElement("div");
                        row.className = "flex items-center gap-2 mt-2";
                        row.innerHTML = '<input class="inp" placeholder="新分组名（如：主线故事）" data-gname style="flex:1">' +
                            '<button class="btn btn-gold btn-xs" data-gadd>添加</button>';
                        const first = list.firstElementChild;
                        list.insertBefore(row, first);
                        expanded = true;
                        $("[data-gadd]", row).onclick = () => {
                            const name = $("[data-gname]", row).value.trim();
                            if (!name) { toast("分组名不能为空", "warn"); return; }
                            api("/api/groups", { method: "POST", body: { name } })
                                .then(() => { toast("分组已创建", "ok"); return loadMeta(); }).then(() => renderRows())
                                .catch(e => toast(e.message, "error"));
                        };
                    };
                };
                renderRows();
                renderFoot();
                /* 自定义排序拖拽：仅拖拽手柄可发起；拖动中行节点实时跟随（DOM 移动，不丢输入内容） */
                let dragEl = null;
                list.addEventListener("mousedown", e => {
                    const h = e.target.closest("[data-drag]");
                    if (!h) return;
                    const row = h.closest(".mgr-row");
                    if (row) row.draggable = true;
                });
                list.addEventListener("dragstart", e => {
                    const row = e.target.closest && e.target.closest(".mgr-row");
                    if (!row || sortMode !== "custom") { e.preventDefault(); return; }
                    dragEl = row;
                    row.classList.add("dragging-row");
                    try {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", row.dataset.id);
                    } catch (_) {}
                });
                list.addEventListener("dragover", e => {
                    if (!dragEl || sortMode !== "custom") return;
                    e.preventDefault();
                    const row = e.target.closest(".mgr-row");
                    if (!row || row === dragEl || !list.contains(row)) return;
                    const rect = row.getBoundingClientRect();
                    const before = (e.clientY - rect.top) < rect.height / 2;
                    list.insertBefore(dragEl, before ? row : row.nextSibling);
                });
                list.addEventListener("drop", e => e.preventDefault());
                list.addEventListener("dragend", () => {
                    if (!dragEl) return;
                    dragEl.classList.remove("dragging-row");
                    dragEl.draggable = false;
                    dragEl = null;
                    stageOrderChange();
                });
                sortSel.onchange = () => {
                    sortMode = sortSel.value;
                    localStorage.setItem(KEY_groupSort, sortMode);
                    expanded = false;
                    renderRows();
                    renderFoot();
                };
                search.oninput = () => { expanded = false; renderRows(); };
            },
        });
    }

    /* ================= 十二、编辑弹窗（核心编辑器） ================= */

    // ---- 富文本工具条：通过 setRangeText 插入标记，保留原生 Ctrl+Z 撤销 ----
    function wrapSelection(ta, before, after) {
        const s = ta.selectionStart, e = ta.selectionEnd;
        const sel = ta.value.slice(s, e);
        const ins = before + sel + after;
        ta.setRangeText(ins, s, e, "end");
        ta.selectionStart = s + before.length;
        ta.selectionEnd = s + before.length + sel.length;
        ta.focus();
        // 派发 input：分屏/预览的实时渲染、草稿自动保存等监听统一由该事件驱动
        // （collections.js / world.js 的同名函数本就有此派发，此处为历史遗漏——
        //  旧互斥预览交互掩盖了它，分屏模式下表现为「点 B/I 预览不更新」）
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        markDirty();
    }

    /** 打开新建 / 编辑弹窗（existing 为 null 表示新建） */
    async function openEdit(existing) {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，请先切换到编辑模式", "warn"); return; }

        // 入口数据归一化：部分入口（资料完成度仪表盘等）传入的是列表摘要（无 albums/images），
        // 直接以其打开编辑器并保存会用「空图集」整体替换，导致图集被清空——先拉取该状态全量数据
        if (existing && !Array.isArray(existing.albums)) {
            try {
                existing = await api(API_CHARS + "/" + existing.id +
                    (existing.state_id ? "?state=" + existing.state_id : ""));
            } catch (e) { toast(e.message, "error"); return; }
        }

        // 从详情抽屉进入编辑时先关闭抽屉，避免两层遮罩叠加遮挡弹窗点击
        closeDrawer();

        // 刷新一次标签/分组/世界观/合集，保证选项最新
        let worldList = [], colList = [];
        try {
            const [tags, groups, worlds, cols] = await Promise.all([api("/api/tags"), api("/api/groups"), api("/api/world"), api("/api/collections")]);
            st.tags = tags; st.groups = groups;
            worldList = worlds || []; colList = cols || [];
        } catch (e) { /* 加载失败时沿用缓存 */ }

        // 草稿按「角色-状态」分别缓存；编辑已有角色时 draftKey 绑定当前展示状态
        const editStateId = existing ? (existing.state_id || null) : null;
        const editStates = existing ? (existing.states || []) : [];
        const editStateName = editStateId
            ? ((editStates.find(s => s.id === editStateId) || {}).name || "默认状态")
            : "";
        const draftKey = existing ? "char_" + existing.id + "_s" + editStateId : "new";
        // 状态列表统一结构：编辑态 key=状态 id（已落库，切换走接口）；新建态 key="nK"（前端虚拟，
        // 每状态独立暂存一套表单快照 snap，保存时随档案一并提交）。默认状态可改名，默认标记可转移。
        const initStates = existing
            ? editStates.map(s => ({ key: s.id, id: s.id, name: s.name, is_default: s.is_default }))
            : [{ key: "n1", id: null, name: "默认状态", is_default: 1 }];
        H.editCtx = {
            char: existing, draftKey, dirty: false, timer: null,
            stateId: editStateId, states: initStates,
            stateKey: existing ? editStateId : "n1",
            stateK: existing ? 0 : 1,   // 新建态虚拟状态 key 自增计数
            stateName: editStateName,
            albums: existing ? buildAlbums(existing) : [],
            formCover: existing ? existing.cover : null,
            // 人际关系（单向好感度）编辑状态（to_state_id：指向对方角色的具体状态）
            aff: existing ? (existing.affections || []).map(a => ({
                id: a.id, to_id: a.to_id, to_state_id: a.to_state_id || null,
                value: a.value, note: a.note || "",
                rel_group: a.rel_group || "其他", created_at: a.created_at || null,
                to_name: a.to_name || null, to_state_name: a.to_state_name || null,
                to_deleted: !!a.to_deleted,
            })) : [],
            affK: 0, affSort: "manual",
            affBatch: false, affSel: new Set(), affCollapsed: new Set(), affManualOpen: new Set(),
            affExpanded: true, charMap: {}, allChars: [],
            // 人际关系分组展示顺序（状态维度，保存/草稿均随行）；撤销/重做栈仅存本会话排序操作
            affGroupOrder: existing && Array.isArray(existing.aff_group_order)
                ? existing.aff_group_order.filter(x => typeof x === "string") : [],
            affOrderUndo: [], affOrderRedo: [],
            worlds: worldList, cols: colList,   // 关联绑定候选列表（世界观 / 故事合集）
        };
        H.editCtx.aff.forEach(a => { a._k = ++H.editCtx.affK; });
        // 少于等于 5 条默认全部展开，超过 5 条默认折叠（显示「展开全部」按钮）
        H.editCtx.affExpanded = H.editCtx.aff.length <= 5;
        (H.editCtx.aff || []).forEach(a => { a._t = a.created_at ? new Date(a.created_at.replace(" ", "T")).getTime() : Date.now(); });
        // 图集：已由 buildAlbums 组装（多子图集结构），此处不再按扁平 images 重拼
        // 人际关系数据源：全部在库角色 + 回收站角色（标记「对方已删除」用）
        try {
            const [chars, rec] = await Promise.all([api(API_CHARS), api("/api/recycle?type=character")]);
            H.editCtx.charMap = {};
            (chars || []).forEach(c => H.editCtx.charMap[c.id] = { name: c.name, cover: c.cover, deleted: false, states: c.states || [] });
            (rec || []).forEach(r => { if (r.type === "character" && r.id !== undefined) H.editCtx.charMap[r.id] = { name: r.name, deleted: true, states: [] }; });
            H.editCtx.allChars = (chars || []).filter(c => !H.editCtx.char || c.id !== H.editCtx.char.id);
            // 编辑对象本身不进入候选，但保留映射以便行内展示
            if (H.editCtx.char) H.editCtx.charMap[H.editCtx.char.id] = { name: H.editCtx.char.name, cover: H.editCtx.char.cover, deleted: false, states: (H.editCtx.char.states || []) };
        } catch (e) {
            H.editCtx.charMap = {}; H.editCtx.allChars = [];
        }

        // ---- 构建弹窗 HTML（基本信息 / 富文本 / 标签 / 分组 / 属性 / 图集） ----
        const statusOpts = [["alive", "存活"], ["dead", "死亡"], ["missing", "失踪"], ["unknown", "未知"]]
            .map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
        // 标签/分组 chips：勾选仅改「该角色 ↔ 标签/分组」的关联，绝不删除实体
        // 展示顺序：已勾选排前、未勾选排后（各自保持原相对顺序），并在编辑中支持已选项拖拽排序
        const linkTip = "勾选 = 该角色拥有；取消勾选仅解除本角色的关联，不会删除";
        const charTagIds = (H.editCtx.char ? H.editCtx.char.tags || [] : []).map(t => t.id);
        const charGrpIds = (H.editCtx.char ? H.editCtx.char.groups || [] : []).map(g => g.id);
        const selTagIds = new Set(charTagIds);
        const selGrpIds = new Set(charGrpIds);
        const tagRank = new Map(charTagIds.map((id, i) => [id, i]));
        const grpRank = new Map(charGrpIds.map((id, i) => [id, i]));
        const orderedTags = [...st.tags].sort((a, b) => {
            const ka = tagRank.has(a.id) ? 0 : 1, kb = tagRank.has(b.id) ? 0 : 1;
            return ka - kb || (ka === 0 ? tagRank.get(a.id) - tagRank.get(b.id) : 0);
        });
        const orderedGroups = [...st.groups].sort((a, b) => {
            const ka = grpRank.has(a.id) ? 0 : 1, kb = grpRank.has(b.id) ? 0 : 1;
            return ka - kb || (ka === 0 ? grpRank.get(a.id) - grpRank.get(b.id) : 0);
        });
        const tagChips = orderedTags.map(t =>
            `<span class="chip tag-chip" data-id="${t.id}" data-grp="${esc(t.color_group || "")}" title="标签「${esc(t.name)}」${t.color_group ? "（颜色分组：" + esc(t.color_group) + "）" : ""}：${linkTip}标签本身">` +
            `<i class="ck">✓</i>${esc(t.name)}</span>`).join("") ||
            '<span class="text-xs text-muted">暂无标签，可在下方新建</span>';
        // 标签颜色分组筛选选项（全部已创建分组）
        const tagGrpOpts = [...new Set(st.tags.map(t => t.color_group).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, "zh-CN"));
        const groupChips = orderedGroups.map(g =>
            `<span class="chip group-chip" data-id="${g.id}" title="分组「${esc(g.name)}」：${linkTip}分组本身">` +
            `<i class="ck">✓</i>${esc(g.name)}</span>`).join("") ||
            '<span class="text-xs text-muted">暂无分组，可在下方新建</span>';

        // 世界观 / 故事合集 绑定 chips（世界观为角色级绑定；合集为状态级绑定，选中合集内嵌「出场身份」下拉）
        const selWorldIds = new Set((H.editCtx.char ? H.editCtx.char.world_ids || [] : []));
        const selColMap = {};   // collection_id -> role_tag
        (H.editCtx.char ? H.editCtx.char.collections || [] : []).forEach(cb => { selColMap[cb.id] = cb.role_tag || ""; });
        const ROLE_OPTS = [["", "出场身份"], ["main", "主角"], ["support", "配角"], ["cameo", "路过"]];
        const worldChips = (worldList || []).map(w =>
            `<span class="chip world-chip" data-id="${w.id}" title="世界观资料「${esc(w.title || "未命名")}」：${linkTip}世界观资料本身">` +
            `<i class="ck">✓</i>${esc(w.title || "未命名资料")}</span>`).join("") ||
            '<span class="text-xs text-muted">暂无世界观资料，可到「📜 世界观」页面创建</span>';
        const colChips = (colList || []).map(c => {
            const role = selColMap[c.id] || "";
            return `<span class="chip col-chip" data-id="${c.id}" title="合集「${esc(c.name)}」：${linkTip}合集本身；下拉可指定出场身份">` +
                `<i class="ck">✓</i>${esc(c.name)}` +
                `<select class="col-role-sel" title="出场身份（主角/配角/路过，仅用于展示）">` +
                ROLE_OPTS.map(([v, l]) => `<option value="${v}"${role === v ? " selected" : ""}>${l}</option>`).join("") +
                "</select></span>";
        }).join("") ||
            '<span class="text-xs text-muted">暂无故事合集，可到「📚 合集」页面创建</span>';

        const mask = openModal({
            title: existing ? "编辑角色档案" : "新建角色档案",
            xwide: true,
            html:
                // ⓪ 角色状态管理（新建/编辑通用：新增/复制/设默认/删除/切换 + 独立提示条；
                //    新建态额外提供「✎ 改名」（含默认状态改名），编辑态改名走状态接口的既有流程）
                '<div class="st-edit-bar mb-3">' +
                '<div class="flex items-center gap-2" style="flex-wrap:wrap">' +
                '<span class="lbl lbl-lg" style="margin:0">角色状态</span>' +
                '<select id="e-state-sel" class="inp" style="max-width:240px" title="当前正在编辑的角色状态；切换后表单整体加载该状态的专属数据">' +
                initStates.map(s => '<option value="' + esc(String(s.key)) + '"' +
                    (String(s.key) === String(existing ? editStateId : "n1") ? " selected" : "") + '>' +
                    esc(s.name) + (s.is_default ? "（默认）" : "") + '</option>').join("") +
                '</select>' +
                '<button type="button" class="btn btn-outline btn-xs" id="e-state-add" title="为角色新增一套完全独立的人设状态（时间线/平行世界变体）">＋ 新增</button>' +
                '<button type="button" class="btn btn-outline btn-xs" id="e-state-copy" title="以当前状态为模板克隆复制一套全新状态，再单独修改内容">⧉ 复制</button>' +
                '<button type="button" class="btn btn-outline btn-xs" id="e-state-setdef" title="将当前状态设为默认展示状态（首页卡片、详情默认加载）">★ 设为默认</button>' +
                '<button type="button" class="btn btn-outline btn-xs" id="e-state-rename" title="修改当前状态名称' + (existing ? "（立即保存生效，各处显示实时更新）" : "（默认状态也可改名，保存档案后生效）") + '">✎ 改名</button>' +
                '<button type="button" class="btn btn-danger btn-xs" id="e-state-del" title="删除当前状态（默认状态不可直接删除，需先指定其他状态为默认）">删除</button>' +
                '<span style="flex:1"></span>' +
                (existing ? '<button type="button" class="btn btn-outline btn-sm e-star-btn' + (existing.starred ? " on" : "") + '" id="e-star" title="标记为星标角色：筛选面板可只看星标，首页卡片金色描边展示（点击立即生效）">' + (existing.starred ? "⭐ 星标角色" : "☆ 星标角色") + '</button>' : "") +
                (existing ? '<button type="button" class="btn btn-outline btn-sm" id="e-history" title="查看每次保存自动留存的版本快照，可对比差异或一键回滚">🕘 历史版本</button>' : "") +
                '</div>' +
                '<div class="st-edit-notice mt-2" id="e-state-notice">正在编辑「<b>' + esc(editStateName || "默认状态") + '</b>」状态——各维度内容独立，不同步至其他状态' +
                (existing ? "" : "（保存档案后分别落库）") +
                '<span class="help-q" style="margin-left:6px" title="本状态所有标签、分组、图集、故事、关系、好感与合集归属均完全独立，修改不会同步至角色其他状态' +
                (existing ? "。" : "；保存档案后各状态数据分别落库。") + '">?</span></div>' +
                '</div>' +
                // ① 基本信息 + ② 简介（折叠组：base）
                grpDet("base", "基本信息", "",
                '<div class="flex gap-3" style="flex-wrap:wrap">' +
                '<div style="flex:2;min-width:220px"><label class="lbl lbl-lg" style="margin-top:0">角色名称（必填）</label>' +
                `<input id="e-name" class="inp" maxlength="100" placeholder="必填，如：林晓" value="${existing ? esc(existing.name) : ""}"></div>` +
                '<div style="min-width:230px"><label class="lbl lbl-lg" style="margin-top:0">状态</label>' +
                `<select id="e-status" style="display:none" aria-hidden="true">${statusOpts}</select>` +
                '<div class="edit-status-seg" role="group" aria-label="角色状态">' +
                '<button type="button" data-v="alive" aria-pressed="false" title="存活"><span class="dot" style="background:var(--green)"></span>存活</button>' +
                '<button type="button" data-v="dead" aria-pressed="false" title="死亡"><span class="dot" style="background:var(--gray)"></span>死亡</button>' +
                '<button type="button" data-v="missing" aria-pressed="false" title="失踪"><span class="dot" style="background:var(--orange)"></span>失踪</button>' +
                '<button type="button" data-v="unknown" aria-pressed="false" title="未知"><span class="dot" style="background:var(--xgrey)"></span>未知</button>' +
                '</div></div>' +
                '<div style="min-width:120px"><label class="lbl">&nbsp;</label>' +
                '<label class="flex items-center gap-2" style="cursor:pointer">' +
                `<input type="checkbox" id="e-pin" ${existing && existing.pinned ? "checked" : ""}> 📌 置顶展示</label></div>` +
                '<div style="min-width:130px"><label class="lbl lbl-lg" style="margin-top:0">档案编号<span class="help-q" style="margin-left:6px" title="打印页显示 No.xx；留空 = 自动使用角色 ID">?</span></label>' +
                `<input id="e-arch-no" class="inp" inputmode="numeric" placeholder="如：${existing ? existing.id : 1}" value="${existing && existing.archive_no ? esc(existing.archive_no) : ""}"></div></div>` +
                // ② 简介
                '<label class="lbl lbl-lg mt-3">简短简介<span class="help-q" style="margin-left:6px" title="展示在首页卡片与分享图；可留空">?</span></label>' +
                `<textarea id="e-intro" class="inp" rows="2" placeholder="一句话介绍这个角色…">${existing ? esc(existing.intro || "") : ""}</textarea>`
                ) +
                // ③ 故事分支（折叠组：story；草稿状态指示移入分组标题行）
                grpDet("story", "角色故事",
                    '<span class="help-q" style="margin-left:2px" title="已拆分为多个可命名分支：可新增 / 删除 / 拖拽排序，每分支独立富文本与独立版本历史。正文支持 [b]加粗[/b] [i]斜体[/i] [spoiler]剧透[/spoiler] 与换行分段；⠿ 拖拽调整分支前后顺序；🕘 查看分支独立历史版本（可回滚）">?</span>' +
                    '<span id="e-draft-status" class="draft-status edit-grp-tip" title="故事分支草稿自动保存状态"></span>',
                '<div id="br-list"></div>' +
                '<button type="button" class="btn btn-outline btn-xs mt-2" id="e-add-branch">＋ 添加故事分支</button>'
                ) +
                // ④ 标签 + ⑤ 分组（折叠组：tags；底部附「已选 n / 共 m」计数）
                grpDet("tags", "标签与分组", "",
                // ④ 标签（仅调整本角色关联；重命名/删除/颜色/分组实体管理在首页筛选题板「管理」）
                '<label class="lbl lbl-lg" style="margin-top:8px">标签<span class="help-q" style="margin-left:6px" title="下方为系统全部标签：勾选 = 该角色拥有；取消勾选 = 仅解除本角色关联（不删除标签本身，其他挂同标签的角色不受影响）。重命名、删除标签，修改标签颜色和分组请到首页筛选面板「🏷 标签」的【管理】操作。">?</span></label>' +
                '<div class="flex items-center gap-2 mt-2 flex-wrap">' +
                '<input id="e-tag-search" class="inp inp-sm" style="max-width:240px" placeholder="搜索标签名称…" title="输入关键词实时筛选下方标签，支持多个关键词（空格分隔）">' +
                '<select id="e-tag-grp" class="inp inp-sm" style="max-width:160px" title="按标签颜色分组筛选（分组在标签管理的「颜色分组」中维护）">' +
                '<option value="__all__">全部分组</option>' +
                '<option value="__none__">未分组</option>' +
                tagGrpOpts.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join("") +
                '</select></div>' +
                `<div class="chips-row" id="e-tags">${tagChips}<span class="text-xs text-muted" id="e-tag-empty" style="display:none;padding:4px 2px;">无匹配的标签，可调整关键词 / 分组筛选或在下方新建</span></div>` +
                '<div class="edit-sel-count" id="e-tag-count"></div>' +
                '<div class="flex gap-2 mt-2">' +
                '<input id="e-new-tag" class="inp" style="max-width:180px" placeholder="新建标签名">' +
                '<button type="button" class="btn btn-outline btn-xs" id="e-add-tag">＋ 新建标签</button></div>' +
                // ⑤ 分组（仅调整本角色归属；重命名/删除实体在首页筛选题板「管理」）
                '<label class="lbl lbl-lg mt-3">所属故事分组<span class="help-q" style="margin-left:6px" title="下方为系统全部分组：勾选 = 归入该分组；取消勾选 = 仅移出本角色（分组本身保留不变，组内其他角色不受影响）。重命名、删除分组请到首页筛选面板「📚 故事分组」的【管理】操作。">?</span></label>' +
                '<input id="e-grp-search" class="inp inp-sm mt-2" style="max-width:240px" placeholder="搜索分组名称…" title="输入关键词实时筛选下方分组，支持多个关键词（空格分隔）">' +
                `<div class="chips-row" id="e-groups">${groupChips}<span class="text-xs text-muted" id="e-grp-empty" style="display:none;padding:4px 2px;">无匹配的故事分组，可调整关键词或在下方新建</span></div>` +
                '<div class="edit-sel-count" id="e-grp-count"></div>' +
                '<div class="flex gap-2 mt-2">' +
                '<input id="e-new-group" class="inp" style="max-width:180px" placeholder="新建分组名">' +
                '<button type="button" class="btn btn-outline btn-xs" id="e-add-group">＋ 新建分组</button></div>'
                ) +
                // ⑤b 关联绑定（折叠组：links）
                grpDet("links", "关联绑定", "世界观 · 故事合集",
                '<label class="lbl lbl-lg" style="margin-top:8px">关联世界观<span class="help-q" style="margin-left:6px" title="角色级绑定：勾选 = 该角色出现在对应世界观资料中；取消勾选仅解除关联，资料本身保留不变。绑定后可在世界观详情页反向看到该角色。">?</span></label>' +
                `<div class="chips-row" id="e-worlds">${worldChips}</div>` +
                '<label class="lbl lbl-lg mt-3">关联故事合集<span class="help-q" style="margin-left:6px" title="状态级绑定：勾选 = 该角色（当前状态）归入对应合集，可指定出场身份（主角/配角/路过，仅用于展示）；取消勾选仅解除关联，合集本身保留不变。">?</span></label>' +
                `<div class="chips-row" id="e-cols">${colChips}</div>`
                ) +
                // ⑥ 结构化属性（折叠组：attrs）
                grpDet("attrs", "角色属性",
                    '<span class="help-q" style="margin-left:2px" title="以「属性名 + 内容」的形式记录身高、生日、喜好、职业等具体信息，保存后展示在角色详情页的资料表中。可拖拽调整顺序；完全空白的行保存时自动丢弃。">?</span>',
                '<div class="attr-quick mt-2">' +
                ["身高", "生日", "年龄", "职业", "种族", "喜好", "阵营", "武器", "口头禅", "自定义"]
                    .map(k => `<button type="button" class="btn btn-outline btn-xs attr-quick-btn" data-key="${k}">＋ ${k}</button>`).join("") +
                '</div>' +
                '<div id="attr-list"></div>' +
                '<button type="button" class="btn btn-outline btn-xs mt-2" id="e-add-attr">＋ 添加属性</button>'
                ) +
                // ⑦ 图集管理（折叠组：albums）
                grpDet("albums", "图集与封面",
                    '<span class="help-q" style="margin-left:2px" title="可新建多个子图集分组管理；每张图可加图注">?</span>',
                '<div class="flex gap-2 mb-2">' +
                '<button type="button" class="btn btn-outline btn-sm" id="e-add-album">＋ 新建子图集</button>' +
                '<button type="button" class="btn btn-outline btn-sm" id="e-album-recycle" style="margin-left:auto">🗑 图集回收站</button></div>' +
                '<div id="e-albums"></div>'
                ) +
                // ⑧ 人际关系（折叠组：aff；原虚线分隔条由分组卡片边界替代）
                grpDet("aff", "人际关系（好感度）",
                    '<span class="help-q" style="margin-left:2px" title="好感度为 -100 至 100 的整数（留空默认 50），仅记录本角色一方的主观印象——不会自动生成对方的好感。可拖拽调整顺序，按分组折叠显示；⠿ 拖动分组标题或用 ▲▼ 调整分组顺序。">?</span>',
                '<div class="flex items-center gap-2" style="flex-wrap:wrap">' +
                '<button type="button" class="btn btn-outline btn-xs" id="af-add">＋ 添加认识角色</button>' +
                '<button type="button" class="btn btn-outline btn-xs" id="af-sort-val" title="按好感度高低排序，再点一次切换升/降序">❤ 按好感度排序</button>' +
                '<button type="button" class="btn btn-outline btn-xs" id="af-sort-time" title="按添加时间排序，再点一次切换升/降序">🕘 按添加时间排序</button>' +
                '<button type="button" class="btn btn-outline btn-xs" id="af-batch-btn" title="多选条目，批量增减好感度 / 移入分组 / 删除">☑ 批量操作</button>' +
                '<button type="button" class="btn btn-outline btn-xs" id="af-cleanup" title="一键移除所有指向已删除角色的条目">🧹 清理无效关联</button>' +
                '<button type="button" class="btn btn-outline btn-xs" id="af-grp-mgr" title="管理人际关系分组选项（新增 / 重命名 / 删除，全站持久生效）">🗂 分组管理</button>' +
                '</div>' +
                '<div id="af-batch-bar" class="aff-batch-bar hidden"></div>' +
                '<div id="af-list" class="mt-2"></div>' +
                '<div id="af-picker" class="aff-picker hidden"></div>'
                ) +
                '<div class="warn-box mt-3">草稿会自动保存。修改后直接关闭会询问：保存草稿 / 放弃修改 / 继续编辑。</div>',
            onMount(panel) { initEditPanel(panel); },
        });
        H.editCtx.mask = mask;

        // 底部操作栏（.modal-foot 此前为空置灰条）：显式保存/取消入口；取消走未保存拦截三选一。
        // 注意：onMount（initEditPanel）在 openModal 内同步执行，早于本注入 —— 按钮绑定必须在此处完成
        const footEl = $(".modal-foot", mask);
        if (footEl) {
            footEl.innerHTML =
                '<div class="edit-foot">' +
                '<span class="edit-foot-warn">💡 草稿自动保存 · Ctrl+S 快捷保存</span>' +
                '<div class="edit-foot-acts">' +
                '<button type="button" class="btn btn-outline" id="e-foot-cancel">取消</button>' +
                '<button type="button" class="btn" id="e-foot-save">💾 保存档案</button>' +
                '</div></div>';
            const footSaveBtn = $("#e-foot-save", footEl);
            if (footSaveBtn) footSaveBtn.onclick = () => saveEdit();
            const footCancelBtn = $("#e-foot-cancel", footEl);
            if (footCancelBtn) footCancelBtn.onclick = () => tryCloseEdit();
        }

        // 注册 Ctrl+S 快捷键：编辑弹窗打开期间保存当前档案（closeEdit 时解除）
        window.SHORTCUT_HANDLERS.save = () => { saveEdit(); };

        // ---- 尝试恢复草稿（异步，弹窗显示后再提示） ----
        setTimeout(async () => {
            // 存活校验：260ms 内编辑器可能已被关闭（editCtx=null）或快速重开（draftKey 已变），
            // 此时静默放弃本次检测（服务端草稿仍在，下次打开编辑器会重新检测），避免孤儿弹窗操作崩溃
            const alive = () => H.editCtx && H.editCtx.draftKey === draftKey;
            let draft = null;
            try { draft = await api("/api/drafts/" + draftKey); } catch (_) { /* 草稿读取失败不阻塞 */ }
            if (!alive()) return;
            if (draft && draft.name !== undefined) {
                const v = await qmodal({
                    title: "发现未保存的草稿",
                    html: "<p>上次编辑意外中断，检测到自动保存的草稿。</p><p class='text-sm text-muted'>恢复草稿 / 重新开始？</p>",
                    buttons: [
                        { text: "重新开始", value: 0, type: "ghost" },
                        { text: "恢复草稿", value: 1, type: "primary" },
                    ],
                });
                if (!alive()) return;   // 弹窗展示期间编辑器被关闭：不恢复、不清除草稿
                if (v === 1) {
                    fillEditForm(draft);   // 恢复的草稿内容本身已留存于草稿库，dirty 保持 false：
                                           // 未改任何内容时切换状态不弹确认窗，切回时草稿仍可恢复
                }
                else if (v === 0) api("/api/drafts/" + draftKey, { method: "DELETE" }).catch(() => {});   // 重新开始：清掉旧草稿，避免陈旧草稿在切换状态时被误恢复
            }
        }, 260);

        // ---- 未保存修改关闭拦截（捕获阶段阻止默认遮罩关闭） ----
        const interceptor = (e) => {
            if (!H.editCtx || !H.editCtx.mask || H.editCtx.mask !== mask || !mask.parentNode) {
                document.removeEventListener("mousedown", interceptor, true);
                return;
            }
            if (e.target === mask) { e.stopImmediatePropagation(); tryCloseEdit(); }
        };
        document.addEventListener("mousedown", interceptor, true);
        H.editCtx._interceptor = interceptor;
    }

    /* ---- 编辑弹窗折叠分组：展开态记忆（localStorage，默认全部展开） ----
       grpOpen 在构建 HTML 时决定 open 属性（须在 chips 高度测量前生效，闭合态测量无效）；
       grpDet 为分组 <details> 构造器：标题 + 附加说明（help-q / 状态指示）+ 正文 */
    const EDIT_GRP_KEY = "oc_edit_grp";
    function grpDet(key, title, summaryExtra, bodyHtml) {
        let s = {};
        try { s = JSON.parse(localStorage.getItem(EDIT_GRP_KEY)) || {}; } catch (_) {}
        const openAttr = (s[key] === false) ? "" : " open";
        return '<details class="edit-grp" data-grp="' + key + '"' + openAttr + '>' +
            '<summary>' + esc(title) + (summaryExtra || "") + '<span class="chev">›</span></summary>' +
            '<div class="edit-grp-body">' + bodyHtml + '</div></details>';
    }

    /** 同步状态语义按钮组选中态（隐藏的 #e-status select 仍是唯一数据源，保存/草稿逻辑零改动） */
    function syncStatusSegUI(panel) {
        const sel = $("#e-status", panel);
        if (!sel) return;
        $$(".edit-status-seg button", panel).forEach(b => {
            const on = b.dataset.v === sel.value;
            b.classList.toggle("sel", on);
            b.setAttribute("aria-pressed", on ? "true" : "false");
        });
    }

    /** 确保表单元素可见可聚焦：位于折叠分组内且分组收起时先展开（closed details 内 focus() 无效） */
    function openGrpOf(el) {
        const det = el && el.closest ? el.closest("details.edit-grp") : null;
        if (det && !det.open) det.open = true;
    }

    /** 编辑弹窗内部初始化（onMount 回调，panel 为 .modal-panel） */
    function initEditPanel(panel) {
        const ctx = H.editCtx;
        const mask = ctx.mask;
        const root = panel;

        /* ---- 事件标记脏 + 定时自动保存草稿 ----
           排除纯视图控件：状态下拉（change 语义是「切换」而非「修改内容」）、
           标签/分组搜索框与颜色分组筛选下拉（仅过滤可见 chips，不改任何档案数据）。
           这些控件的 input/change 会冒泡到 root，曾被误判为「有未保存修改」——
           已自动保存后切换状态仍弹确认窗的误报根因之一 */
        const VIEW_ONLY_SEL = "#e-state-sel, #e-tag-search, #e-tag-grp, #e-grp-search";
        root.addEventListener("input", (e) => { if (!e.target.closest(VIEW_ONLY_SEL)) markDirty(); });
        root.addEventListener("change", (e) => { if (!e.target.closest(VIEW_ONLY_SEL)) markDirty(); });

        /* ---- 角色状态语义按钮组：点击写入隐藏 select 并同步选中态（值语义不变） ---- */
        const statusSeg = $(".edit-status-seg", root);
        if (statusSeg) statusSeg.addEventListener("click", (e) => {
            const b = e.target.closest("button[data-v]");
            if (!b) return;
            $("#e-status", root).value = b.dataset.v;
            syncStatusSegUI(root);
            markDirty();
        });

        /* ---- 角色状态管理：新增 / 复制 / 删除 / 设默认 / 切换编辑状态（新建/编辑通用） ---- */
        function refreshEditStateUI() {
            const sel = $("#e-state-sel", root);
            if (!sel) return;
            sel.innerHTML = ctx.states.map(s =>
                '<option value="' + esc(String(s.key)) + '"' + (String(s.key) === String(ctx.stateKey) ? " selected" : "") + '>' +
                esc(s.name) + (s.is_default ? "（默认）" : "") + "</option>").join("");
            const stName = (ctx.states.find(s => String(s.key) === String(ctx.stateKey)) || {}).name || "默认状态";
            const notice = $("#e-state-notice", root);
            if (notice) notice.innerHTML = "当前正在编辑「<b>" + esc(stName) + "</b>」状态：本状态所有标签、分组、图集、故事、关系、好感与合集归属均<b>完全独立</b>" +
                (ctx.char ? "，修改不会同步至角色其他状态。" : "；保存档案后各状态数据分别落库。");
        }
        /** 状态名称输入弹窗：resolve 名称或 null（取消） */
        function promptStateName(title, defName) {
            return new Promise(resolve => {
                const m = openModal({
                    title,
                    html: '<input id="st-name" class="inp" maxlength="30" placeholder="例如：少年时期 / 黑化结局 / 平行世界A线" value="' + esc(defName || "") + '">',
                    onMount(panel) {
                        const inp = $("#st-name", panel);
                        inp.focus(); inp.select();
                        $(".modal-foot", panel.parentNode).innerHTML =
                            '<button type="button" class="btn btn-outline btn-sm" id="st-cancel">取消</button>' +
                            '<button type="button" class="btn btn-gold btn-sm" id="st-ok">确定</button>';
                        $("#st-cancel", panel.parentNode).onclick = () => { closeModal(m); resolve(null); };
                        $("#st-ok", panel.parentNode).onclick = () => {
                            const v = inp.value.trim();
                            if (!v) { toast("请输入状态名称", "warn"); return; }
                            closeModal(m); resolve(v);
                        };
                        inp.addEventListener("keydown", e => { if (e.key === "Enter") $("#st-ok", panel.parentNode).click(); });
                    },
                });
            });
        }
        async function reloadEditStateList() {
            const list = await api(API_CHARS + "/" + ctx.char.id + "/states");
            ctx.states = list.map(s => ({ key: s.id, id: s.id, name: s.name, is_default: s.is_default }));
            refreshEditStateUI();
        }
        /** 切换当前编辑状态：先落草稿，再整体加载目标状态专属数据到表单 */
        async function switchEditState(sid) {
            if (!ctx || ctx.stateId === sid) return;
            if (ctx.dirty) {
                await api("/api/drafts/" + ctx.draftKey, { method: "POST", body: collectDraft() }).catch(() => {});
            }
            let nc;
            try { nc = await api(API_CHARS + "/" + ctx.char.id + "?state=" + sid); }
            catch (e) { toast(e.message, "error"); return; }
            ctx.stateId = sid;
            ctx.stateKey = sid;
            ctx.stateName = (ctx.states.find(s => s.id === sid) || {}).name || "默认状态";
            ctx.draftKey = "char_" + ctx.char.id + "_s" + sid;
            ctx.char = Object.assign({}, ctx.char, nc);
            ctx.albums = buildAlbums(nc);
            ctx.formCover = nc.cover || null;
            ctx.aff = (nc.affections || []).map(a => ({
                id: a.id, to_id: a.to_id, to_state_id: a.to_state_id || null,
                value: a.value, note: a.note || "",
                rel_group: a.rel_group || "其他", created_at: a.created_at || null,
                to_name: a.to_name || null, to_state_name: a.to_state_name || null,
                to_deleted: !!a.to_deleted,
            }));
            ctx.affK = 0;
            ctx.aff.forEach(a => { a._k = ++ctx.affK; });
            ctx.affExpanded = ctx.aff.length <= 5;
            ctx.affGroupOrder = Array.isArray(nc.aff_group_order) ? nc.aff_group_order.filter(x => typeof x === "string") : [];
            ctx.affOrderUndo = []; ctx.affOrderRedo = [];
            ctx.affCollapsed.clear(); ctx.affManualOpen.clear();   // 载入新现场（切状态/恢复草稿），折叠状态回默认
            ctx.affSort = "manual";
            ctx.brK = 0;
            ctx.branches = branchList(nc).map(b => ({ id: b.id || null, title: b.title || "", content: b.content || "", _k: ++ctx.brK }));
            const p = $(".modal-panel", root) || root;
            // 基本信息：角色名称/置顶为角色级，保持当前值；其余分区整体替换为目标状态数据
            $("#e-intro", p).value = nc.intro || "";
            $("#e-status", p).value = nc.status && STATUS_MAP[nc.status] ? nc.status : "alive";
            syncStatusSegUI(p);
            $("#e-pin", p).checked = !!nc.pinned;
            // 状态级标签/分组回显：nc.tags/nc.groups 为对象数组 [{id,...}]，
            // 须先取 id 集合再比对（直接 includes 数字恒为 false，会导致切换状态后已保存勾选全部丢失）
            const ncTagIds = new Set((nc.tags || []).map(t => +t.id));
            const ncGrpIds = new Set((nc.groups || []).map(g => +g.id));
            $$(".tag-chip", p).forEach(c => c.classList.toggle("on", ncTagIds.has(+c.dataset.id)));
            $$(".group-chip", p).forEach(c => c.classList.toggle("on", ncGrpIds.has(+c.dataset.id)));
            ctx.refreshSelCounts && ctx.refreshSelCounts();
            // 状态级合集绑定回显（含出场身份下拉）；世界观为角色级绑定，跨状态保持一致，不在此处刷新
            $$(".col-chip", p).forEach(c => {
                const cb = (nc.collections || []).find(x => +x.id === +c.dataset.id);
                c.classList.toggle("on", !!cb);
                const rs = $(".col-role-sel", c);
                if (rs) rs.value = cb ? (cb.role_tag || "") : "";
            });
            const attrList = $("#attr-list", p);
            const rows = (nc.attrs || []).map(a => ({ key: a.attr_key || "", value: a.attr_value || "" }));
            attrList.innerHTML = rows.length ? rows.map(r => attrRowHTML(r.key, r.value)).join("") : "";
            if (!rows.length) showAttrEmpty(attrList);
            bindAttrRows();
            if (ctx.renderBranches) ctx.renderBranches();
            renderAlbums();
            if (ctx.renderAffEdit) ctx.renderAffEdit();
            refreshEditStateUI();
            // 目标状态存在未保存草稿时恢复（编辑期间切走状态会按状态留存草稿，切回应还原当时的工作现场，
            // 保证「状态A保存过/改过的标签、分组等」在 A→B→A 往返后不丢失）
            let sdraft = null;
            try { sdraft = await api("/api/drafts/" + ctx.draftKey); } catch (_) { /* 读取失败不阻塞切换 */ }
            if (sdraft && sdraft.name !== undefined) {
                fillEditForm(sdraft);
                toast("已恢复状态「" + ctx.stateName + "」的未保存草稿", "info");
            } else {
                H.editCtx.dirty = false;
                setDraftStatus("", "");
            }
            // 切换完成：新状态为干净基线（其内容均已留存——正式库数据或刚恢复的草稿）。
            // 此处统一复位 dirty，同时修复次生 bug：上一状态的 dirty 残留会导致
            // 「A 改过 → 切到有草稿的 B → 未改任何内容 → 切 C」时误弹确认窗
            H.editCtx.dirty = false;
            toast("已切换到状态「" + ctx.stateName + "」，表单已加载该状态专属数据", "info");
        }

        /* ---- 新建态：状态快照（每状态独立暂存一套表单数据，保存时随档案一并提交） ---- */
        /** 把当前表单（状态专属字段）回存到当前状态快照；角色名称/置顶为角色级不参与 */
        function snapCurrentState() {
            if (ctx.char) return;
            syncAllBranches();   // 先把分支 DOM 值回写数据模型，避免丢字
            const p = $(".modal-panel", ctx.mask) || ctx.mask;
            const cur = ctx.states.find(s => s.key === ctx.stateKey);
            if (!cur) return;
            cur.snap = {
                intro: $("#e-intro", p).value,
                status: $("#e-status", p).value,
                tags: $$(".tag-chip.on", p).map(c => +c.dataset.id),
                groups: $$(".group-chip.on", p).map(c => +c.dataset.id),
                collections: $$(".col-chip.on", p).map(c => ({
                    collection_id: +c.dataset.id,
                    role_tag: $(".col-role-sel", c) ? $(".col-role-sel", c).value : "",
                })),
                attrs: $$("#attr-list .attr-row", p).map(r => ({ key: $(".attr-key", r).value, value: $(".attr-val", r).value })),
                branches: (ctx.branches || []).map(b => ({ title: b.title || "", content: b.content || "" })),
                albums: JSON.parse(JSON.stringify(ctx.albums || [])),
                affections: (ctx.aff || []).map(a => ({ to_id: a.to_id, to_state_id: a.to_state_id || null, value: a.value, note: a.note || "", rel_group: a.rel_group || "其他" })),
                affGroupOrder: (ctx.affGroupOrder || []).slice(),
                cover: ctx.formCover,
            };
        }
        ctx.snapCurrentState = snapCurrentState;   // 供 collectDraft（外层作用域）调用
        /** 将目标状态快照整体应用到表单（简介/生存状态/标签/分组/属性/分支/图集/好感/封面） */
        function applyStateSnap(target) {
            const p = $(".modal-panel", ctx.mask) || ctx.mask;
            const d = target.snap || {};
            $("#e-intro", p).value = d.intro || "";
            $("#e-status", p).value = d.status && STATUS_MAP[d.status] ? d.status : "alive";
            syncStatusSegUI(p);
            $$(".tag-chip", p).forEach(c => c.classList.toggle("on", (d.tags || []).includes(+c.dataset.id)));
            $$(".group-chip", p).forEach(c => c.classList.toggle("on", (d.groups || []).includes(+c.dataset.id)));
            ctx.refreshSelCounts && ctx.refreshSelCounts();
            // 状态级合集绑定快照恢复（含出场身份下拉）
            $$(".col-chip", p).forEach(c => {
                const cb = (d.collections || []).find(x => +x.collection_id === +c.dataset.id);
                c.classList.toggle("on", !!cb);
                const rs = $(".col-role-sel", c);
                if (rs) rs.value = cb ? (cb.role_tag || "") : "";
            });
            const attrList = $("#attr-list", p);
            const rows = Array.isArray(d.attrs) ? d.attrs : [];
            attrList.innerHTML = rows.length ? rows.map(r => attrRowHTML(r.key, r.value)).join("") : "";
            if (!rows.length) showAttrEmpty(attrList);
            bindAttrRows();
            ctx.brK = 0;
            ctx.branches = (d.branches || []).map(b => ({ id: null, title: b.title || "", content: b.content || "", _k: ++ctx.brK }));
            if (ctx.renderBranches) ctx.renderBranches();
            ctx.albums = JSON.parse(JSON.stringify(d.albums || []));
            ctx.formCover = d.cover || null;
            renderAlbums();
            ctx.affK = 0;
            ctx.aff = ((d.affections || [])).map(a => ({
                id: null, to_id: a.to_id, to_state_id: a.to_state_id || null,
                value: a.value, note: a.note || "", rel_group: a.rel_group || "其他",
                created_at: null, to_name: null, to_state_name: null, to_deleted: false,
                _k: ++ctx.affK, _t: Date.now(),
            }));
            ctx.affExpanded = ctx.aff.length <= 5;
            ctx.affGroupOrder = Array.isArray(d.affGroupOrder) ? d.affGroupOrder.filter(x => typeof x === "string") : [];
            ctx.affOrderUndo = []; ctx.affOrderRedo = [];
            if (ctx.renderAffEdit) ctx.renderAffEdit();
        }
        ctx.applyStateSnap = applyStateSnap;       // 供 fillEditForm（外层作用域）调用
        ctx.refreshEditStateUI = refreshEditStateUI;
        /** 新建态：切换当前编辑状态（快照暂存于前端内存，不调接口） */
        function switchNewState(key) {
            if (!ctx || ctx.stateKey === key) return;
            const target = ctx.states.find(s => s.key === key);
            if (!target) return;
            snapCurrentState();
            ctx.stateKey = key;
            ctx.stateName = target.name;
            applyStateSnap(target);
            refreshEditStateUI();
            markDirty();   // 触发草稿按新状态集重新保存
            toast("已切换到状态「" + target.name + "」，表单已加载该状态数据", "info");
        }

        /** 仅保存当前状态的全部信息（不关闭弹窗、不跳转），供状态切换前「保存全部并切换」使用。
            成功返回 true；名称缺失或保存失败返回 false（留在当前状态） */
        async function saveCurrentStateOnly() {
            const p = $(".modal-panel", root) || root;
            const name = $("#e-name", p).value.trim();
            if (!name) {
                toast("角色名称为必填项，请先填写后再保存", "warn");
                $("#e-name", p).focus();
                return false;
            }
            const body = collectDraft();
            body.state_id = ctx.stateId;
            try {
                await api(API_CHARS + "/" + ctx.char.id, { method: "PUT", body }, "char-save");
                // 当前状态信息已落库，其草稿即刻作废（其他状态的草稿保留）
                api("/api/drafts/" + ctx.draftKey, { method: "DELETE" }).catch(() => {});
                ctx.dirty = false;
                toast("当前状态的全部信息已保存", "ok");
                loadData().catch(() => {});   // 首页角色卡同步刷新
                return true;
            } catch (e) {
                toast(e.message, "error");
                return false;
            }
        }

        const stSel = $("#e-state-sel", root);
        if (stSel) {
            stSel.onchange = async (e) => {
                // 切换状态本身不是「内容修改」：阻断 change 冒泡，防止 root 委托监听把 dirty 误标为 true
                // （误报根因：冒泡 markDirty 与本 handler / switchEditState 的异步执行交错，已保存状态被污染）
                e.stopPropagation();
                if (!ctx.char) { switchNewState(stSel.value); stSel.value = ctx.stateKey; return; }
                const target = +stSel.value;
                if (target === ctx.stateId) return;
                stSel.value = String(ctx.stateId);   // 先回显当前状态，确认后再真正切换
                // 有未落库修改（含 900ms 防抖窗口内的极新修改）时：先立即落草稿再切换——
                // 不再弹「尚未自动保存完成」确认窗（原实现：防抖窗口 / 冒泡置脏都会误弹）。
                // 仅当落草稿失败（网络 / 服务端异常）才提示，并给出明确失败状态与可操作选项。
                if (ctx.dirty) {
                    setDraftStatus("⟳ 正在保存修改，随后切换状态…", "saving");
                    const ok = await flushDraft();
                    if (ok) {
                        toast("当前状态修改已留存，正在切换…", "info");
                    } else {
                        const v = await qmodal({
                            title: "自动保存失败，暂时无法安全切换",
                            html: "<p>当前状态有<b>尚未留存</b>的修改，且草稿自动保存失败（网络或服务端异常，状态栏已标红）。</p>" +
                                  "<p class='text-sm text-muted'>· 重试保存并切换：再次尝试留存后切换（推荐）<br>" +
                                  "· 不保存，直接切换：系统会尝试把当前内容补存为草稿（切回可恢复，但本次补存同样可能失败）<br>" +
                                  "· 取消：留在当前状态，待网络恢复后再操作</p>",
                            buttons: [
                                { text: "取消，留在当前状态", value: 0, type: "ghost" },
                                { text: "不保存，直接切换", value: 1 },
                                { text: "💾 重试保存并切换", value: 2, type: "gold" },
                            ],
                        });
                        if (v === 0) return;             // 取消：留在当前状态
                        if (v === 2) {
                            const saved = await saveCurrentStateOnly();
                            if (!saved) return;          // 保存失败：留在原地让用户处理
                        }
                    }
                }
                switchEditState(target);                 // 切换（目标状态如有草稿会自动恢复工作现场）
            };
            if (ctx.char) {
            $("#e-state-add", root).onclick = async () => {
                const nm = await promptStateName("新增角色状态", "");
                if (!nm) return;
                try {
                    const r = await api(API_CHARS + "/" + ctx.char.id + "/states", { method: "POST", body: { name: nm } });
                    await reloadEditStateList();
                    toast("状态已创建" + (r.is_default ? "（已设为默认）" : "") + "，可切换后单独编辑其内容", "ok");
                } catch (e) { toast(e.message, "error"); }
            };
            $("#e-state-copy", root).onclick = async () => {
                const srcName = (ctx.states.find(s => s.id === ctx.stateId) || {}).name || "默认状态";
                const nm = await promptStateName("复制角色状态", srcName + "（副本）");
                if (!nm) return;
                try {
                    await api(API_CHARS + "/" + ctx.char.id + "/states/" + ctx.stateId + "/copy", { method: "POST", body: { name: nm } });
                    await reloadEditStateList();
                    toast("状态已复制，副本内容独立，可切换后单独修改", "ok");
                } catch (e) { toast(e.message, "error"); }
            };
            $("#e-state-setdef", root).onclick = async () => {
                const cur = ctx.stateId;
                try {
                    await api(API_CHARS + "/" + ctx.char.id + "/states/" + cur, { method: "PUT", body: { is_default: true } });
                    ctx.states = (ctx.states || []).map(s => Object.assign({}, s, { is_default: s.id === cur ? 1 : 0 }));
                    refreshEditStateUI();
                    toast("已将「" + ctx.stateName + "」设为默认展示状态（首页卡片、详情默认加载）", "ok");
                } catch (e) { toast(e.message, "error"); }
            };
            $("#e-state-rename", root).onclick = async () => {
                const cur = ctx.stateId;
                const old = ctx.stateName || "";
                const nm = await promptStateName("修改状态名称", old);
                if (!nm || nm === old) return;
                try {
                    await api(API_CHARS + "/" + ctx.char.id + "/states/" + cur, { method: "PUT", body: { name: nm } });
                    // 数据一致性：内存状态列表 / 当前状态名 / 下拉与提示条实时刷新；置脏以让草稿捕获新名
                    ctx.states = (ctx.states || []).map(s => s.id === cur ? Object.assign({}, s, { name: nm }) : s);
                    ctx.stateName = nm;
                    refreshEditStateUI();
                    markDirty();
                    toast("状态已重命名为「" + nm + "」（各处显示实时更新）", "ok");
                } catch (e) { toast(e.message, "error"); }
            };
            $("#e-state-del", root).onclick = async () => {
                const cur = ctx.stateId;
                const isDef = (ctx.states.find(s => s.id === cur) || {}).is_default;
                if (isDef) { toast("默认状态不可直接删除，请先将其他状态设为默认", "warn"); return; }
                const nm = ctx.stateName || "当前状态";
                const v = await qmodal({
                    title: "删除角色状态确认",
                    html: '<div class="warn-box mb-3">该状态的标签、分组、图集、故事、关系、好感与合集归属将<b>一并删除</b>，且<b>不可恢复</b>；其他状态不受影响。</div>' +
                          '<p>确定删除角色状态「<b>' + esc(nm) + '</b>」吗？</p>',
                    buttons: [
                        { text: "取消", value: 0, type: "ghost" },
                        { text: "删除状态", value: 1, type: "danger" },
                    ],
                });
                if (v !== 1) return;
                try {
                    await api(API_CHARS + "/" + ctx.char.id + "/states/" + cur, { method: "DELETE" });
                    ctx.states = ctx.states.filter(s => s.id !== cur);
                    refreshEditStateUI();
                    const next = ctx.states[0];
                    if (next) switchEditState(next.id);
                    toast("状态已删除（不影响其他状态数据）", "ok");
                } catch (e) { toast(e.message, "error"); }
            };
            } else {
            /* ---- 新建态：状态列表暂存前端内存，保存档案时随 states 一并提交 ---- */
            const dupCheck = (nm, exceptKey) =>
                ctx.states.some(s => s.name === nm && s.key !== exceptKey);
            $("#e-state-add", root).onclick = async () => {
                if (ctx.states.length >= 12) { toast("单个角色最多 12 套状态", "warn"); return; }
                const nm = await promptStateName("新增角色状态", "");
                if (!nm) return;
                if (dupCheck(nm, null)) { toast("该角色已存在同名状态", "warn"); return; }
                snapCurrentState();
                const key = "n" + (++ctx.stateK);
                ctx.states.push({ key, id: null, name: nm, is_default: 0, snap: {} });
                switchNewState(key);
                toast("状态已创建，可编辑内容后随档案一并保存", "ok");
            };
            $("#e-state-copy", root).onclick = async () => {
                snapCurrentState();
                const cur = ctx.states.find(s => s.key === ctx.stateKey);
                const nm = await promptStateName("复制角色状态", (cur ? cur.name : "默认状态") + "（副本）");
                if (!nm) return;
                if (dupCheck(nm, null)) { toast("该角色已存在同名状态", "warn"); return; }
                if (ctx.states.length >= 12) { toast("单个角色最多 12 套状态", "warn"); return; }
                const key = "n" + (++ctx.stateK);
                ctx.states.push({ key, id: null, name: nm, is_default: 0,
                                  snap: JSON.parse(JSON.stringify(cur ? (cur.snap || {}) : {})) });
                switchNewState(key);
                toast("状态已复制，副本内容独立，可切换后单独修改", "ok");
            };
            $("#e-state-setdef", root).onclick = () => {
                ctx.states.forEach(s => { s.is_default = (s.key === ctx.stateKey) ? 1 : 0; });
                refreshEditStateUI();
                markDirty();
                toast("已将「" + ctx.stateName + "」设为默认展示状态（保存档案后生效）", "ok");
            };
            $("#e-state-rename", root).onclick = async () => {
                const cur = ctx.states.find(s => s.key === ctx.stateKey);
                if (!cur) return;
                const nm = await promptStateName("修改状态名称", cur.name);
                if (!nm || nm === cur.name) return;
                if (dupCheck(nm, cur.key)) { toast("该角色已存在同名状态", "warn"); return; }
                cur.name = nm;
                ctx.stateName = nm;
                refreshEditStateUI();
                markDirty();
                toast("状态名称已修改（默认特性保留），保存档案后生效", "ok");
            };
            $("#e-state-del", root).onclick = async () => {
                const cur = ctx.states.find(s => s.key === ctx.stateKey);
                if (!cur) return;
                if (cur.is_default) { toast("默认状态不可直接删除，请先将其他状态设为默认", "warn"); return; }
                const v = await qmodal({
                    title: "删除角色状态确认",
                    html: '<div class="warn-box mb-3">该状态已填写的内容将从本次创建中<b>移除</b>，且<b>不可恢复</b>；其他状态不受影响。</div>' +
                          '<p>确定删除角色状态「<b>' + esc(cur.name) + '</b>」吗？</p>',
                    buttons: [
                        { text: "取消", value: 0, type: "ghost" },
                        { text: "删除状态", value: 1, type: "danger" },
                    ],
                });
                if (v !== 1) return;
                ctx.states = ctx.states.filter(s => s.key !== cur.key);
                if (ctx.states.length) switchNewState(ctx.states[0].key);
                markDirty();
                toast("状态已删除", "ok");
            };
            }
        }


        /* ---- 故事分支编辑器：多分支行（标题 + 独立富文本工具条 + 拖拽排序 + 独立历史版本） ---- */
        ctx.brK = 0;
        ctx.branches = branchList(ctx.char)
            .map(b => ({ id: b.id || null, title: b.title || "", content: b.content || "", _k: ++ctx.brK }));
        const brList = $("#br-list", root);
        const brRowHTML = b =>
            '<div class="branch-ed-row" data-k="' + b._k + '" data-bid="' + (b.id || "") + '">' +
            '<div class="flex items-center gap-2">' +
            '<span class="drag-handle" title="拖拽调整分支顺序">⠿</span>' +
            `<input class="inp branch-title-inp" maxlength="60" placeholder="分支标题（可留空，如：主线故事）" value="${esc(b.title)}">` +
            '<span style="flex:1"></span>' +
            (b.id
                ? `<button type="button" class="btn btn-outline btn-xs br-hist" data-bid="${b.id}" title="该分支的独立版本快照，可对比差异或一键回滚">🕘 历史</button>`
                : '<span class="text-xs text-muted">保存后自动启用版本历史</span>') +
            '<button type="button" class="btn btn-danger btn-xs br-del" title="删除该故事分支（其历史快照一并清理）">删除分支</button></div>' +
            '<div class="rt-toolbar">' +
            '<button type="button" class="br-b" title="加粗">B</button>' +
            '<button type="button" class="br-i" title="斜体">I</button>' +
            '<button type="button" class="br-sp" title="剧透标记">⚠ 剧透</button>' +
            '<button type="button" class="br-color" title="字体颜色">A</button>' +
            '<button type="button" class="br-size" title="字号大小">Aa</button>' +
            '<button type="button" class="br-clear" title="清除格式：勾选要清除的类型（粗体/斜体/剧透/颜色/字号），可选仅选区或全文；不影响插图标记">清除格式…</button>' +
            '<span style="flex:1"></span></div>' +
            `<textarea class="inp rt-area br-ta" rows="5">${esc(b.content)}</textarea>` +
            '<div class="rt-preview rich-text hidden br-preview"></div>' +
            "</div>";
        function renderBranches() {
            brList.innerHTML = ctx.branches.map(brRowHTML).join("") ||
                '<div class="text-sm text-muted">暂无故事分支，点击下方「＋ 添加故事分支」开始书写</div>';
            $$(".branch-ed-row", brList).forEach(row => {
                const ta = $(".br-ta", row), preview = $(".br-preview", row);
                // 实时回同步：输入即写入数据模型，任何重渲染（添加/删除/回滚）都不丢已输入内容
                const syncThis = () => {
                    const cur = ctx.branches.find(x => x._k === +row.dataset.k);
                    if (cur) { cur.title = $(".branch-title-inp", row).value; cur.content = ta.value; }
                };
                $(".branch-title-inp", row).addEventListener("input", syncThis);
                ta.addEventListener("input", syncThis);
                $(".br-b", row).onclick = () => wrapSelection(ta, "[b]", "[/b]");
                $(".br-i", row).onclick = () => wrapSelection(ta, "[i]", "[/i]");
                $(".br-sp", row).onclick = () => wrapSelection(ta, "[spoiler]", "[/spoiler]");
                // 颜色 / 字号：弹出色板（mousedown preventDefault 保住 textarea 选区）
                $(".br-color", row).addEventListener("mousedown", (e) => e.preventDefault());
                $(".br-color", row).onclick = () => window.fmtPopover($(".br-color", row), ta, "color");
                $(".br-size", row).addEventListener("mousedown", (e) => e.preventDefault());
                $(".br-size", row).onclick = () => window.fmtPopover($(".br-size", row), ta, "size");
                $(".br-clear", row).onclick = () => {
                    // 清除格式：弹出可勾选面板（格式多选 × 仅选区/全文双模式，共享组件）
                    window.fmtClearPopover($(".br-clear", row), ta);
                };
                // 三态模式条（编辑 / 分屏 / 预览）：默认分屏实时预览，偏好记忆与多分支行联动（共享组件）
                window.rtModeBar({
                    bar: $(".rt-toolbar", row), ta, preview, key: "story",
                    tip: "💡 左边写文字，右边马上看到排版效果；先选中文字再点 B / I 可加粗、斜体。",
                });
                const hb = $(".br-hist", row);
                if (hb) hb.onclick = () => window.openVersionPanel(
                    "branch", +hb.dataset.bid,
                    $(".branch-title-inp", row).value.trim() || "未命名分支",
                    async () => {          // 回滚后刷新本分支数据，保持编辑器不关闭
                        syncAllBranches();   // 先回写各分支未同步输入，避免刷新覆盖
                        try {
                            // ⚠ 必须携带当前编辑状态：快照按「角色-状态」颗粒度回滚，
                            //   不带 state 会拉到默认状态分支，覆盖本状态回滚后的内容
                            const fresh = await api(API_CHARS + "/" + ctx.char.id +
                                (ctx.stateId ? "?state=" + ctx.stateId : ""));
                            const freshMap = {};
                            branchList(fresh).forEach(x => { if (x.id) freshMap[x.id] = x; });
                            ctx.branches = ctx.branches.map(b => {   // 已保存分支以服务器（回滚后）数据为准；未保存新分支原样保留
                                const f = b.id ? freshMap[b.id] : null;
                                return f ? { id: b.id, title: f.title || "", content: f.content || "", _k: b._k } : b;
                            });
                            renderBranches();
                            toast("已回滚该分支内容", "ok");
                        } catch (e) { toast(e.message, "error"); }
                    });
                $(".br-del", row).onclick = () => {
                    // O7：确认框显示分支名（空标题按「（未命名分支）」）；
                    // G5 短期：提供「导出文本」逃生口（分支为硬删且历史快照一并清理）
                    const bname = $(".branch-title-inp", row).value.trim() || "（未命名分支）";
                    qmodal({
                        title: "删除分支确认",
                        html: "<p>确定删除分支「" + esc(bname) + "」吗？其独立历史快照将一并清理且不可恢复。</p>" +
                              '<p class="text-xs text-muted">如需保留文字内容，可先点击「导出文本」。</p>',
                        buttons: [
                            { text: "⬇ 导出文本", value: 2, type: "ghost" },
                            { text: "取消", value: 0, type: "ghost" },
                            { text: "删除", value: 1, type: "danger" },
                        ],
                    }).then(v => {
                        if (v === 2) {
                            const blob = new Blob([$(".br-ta", row).value], { type: "text/plain;charset=utf-8" });
                            const a = document.createElement("a");
                            a.href = URL.createObjectURL(blob);
                            a.download = (window.safeFileName ? safeFileName("分支_" + bname, "分支文本") : "分支文本") + ".txt";
                            a.click();
                            URL.revokeObjectURL(a.href);
                            return;
                        }
                        if (v !== 1) return;
                        syncAllBranches();   // 先回写其余分支未同步输入，再删除目标行
                        ctx.branches = ctx.branches.filter(x => x._k !== +row.dataset.k);
                        renderBranches();
                        markDirty();
                    });
                };
                const handle = $(".drag-handle", row);
                handle.draggable = true;
                handle.addEventListener("dragstart", () => row.classList.add("dragging-row"));
                handle.addEventListener("dragend", () => {
                    row.classList.remove("dragging-row");
                    $$(".branch-ed-row", brList).forEach(r => r.classList.remove("drag-over"));
                });
            });
        }
        brList.addEventListener("dragover", (e) => {
            e.preventDefault();
            const target = e.target.closest(".branch-ed-row");
            if (!target || target.classList.contains("dragging-row")) return;
            const rect = target.getBoundingClientRect();
            const before = e.clientY < rect.top + rect.height / 2;
            const drag = $(".branch-ed-row.dragging-row", brList);
            brList.insertBefore(drag || target, before ? target : target.nextSibling);
            const kOrder = $$(".branch-ed-row", brList).map(r => +r.dataset.k);
            const byK = {};
            ctx.branches.forEach(x => byK[x._k] = x);
            ctx.branches = kOrder.map(k => byK[k]);
        });
        brList.addEventListener("drop", (e) => { e.preventDefault(); markDirty(); });
        /** 兜底回同步：把所有分支行 DOM 当前值写入数据模型（任何触发重渲染的操作前必调） */
        function syncAllBranches() {
            $$(".branch-ed-row", brList).forEach(row => {
                const cur = ctx.branches.find(x => x._k === +row.dataset.k);
                if (cur) {
                    cur.title = $(".branch-title-inp", row).value;
                    cur.content = $(".br-ta", row).value;
                }
            });
        }
        ctx.renderBranches = renderBranches;
        renderBranches();
        $("#e-add-branch", root).onclick = () => {
            syncAllBranches();   // 关键：先把已输入内容回写数据模型，再追加新分支，防止重渲染丢字
            ctx.branches.push({ id: null, title: "", content: "", _k: ++ctx.brK });
            renderBranches();
            markDirty();
            const last = $(".branch-ed-row:last-of-type .branch-title-inp", brList);
            if (last) {
                last.focus();
                try { last.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) { /* 旧浏览器 */ }
            }
        };

        /* ---- 表单初值 ---- */
        $("#e-status", root).value = (ctx.char && ctx.char.status) || "alive";
        syncStatusSegUI(root);

        /* ---- 历史版本面板（回滚后关闭编辑器并刷新档案） ---- */
        const histBtn = $("#e-history", root);
        if (histBtn) histBtn.onclick = () => window.openVersionPanel(
            "character", ctx.char.id, ctx.char.name + (ctx.stateName ? "（" + ctx.stateName + "）" : ""),
            async () => { closeEdit(); await loadData(); openChar(ctx.char.id); },
            ctx.stateId || null);

        /* ---- 星标开关（角色级标记，点击立即保存，不占用「保存档案」表单流） ---- */
        const starBtn = $("#e-star", root);
        if (starBtn) starBtn.onclick = async () => {
            if (!ctx.char || !ctx.char.id) return;
            try {
                const r = await api(API_CHARS + "/" + ctx.char.id + "/star",
                    { method: "POST", body: { starred: !ctx.char.starred } });
                ctx.char.starred = r.starred ? 1 : 0;
                starBtn.textContent = ctx.char.starred ? "⭐ 星标角色" : "☆ 星标角色";
                starBtn.classList.toggle("on", !!ctx.char.starred);
                toast(r.msg || (ctx.char.starred ? "已设为星标角色" : "已取消星标"), "ok");
                await loadData();   // 同步刷新画廊卡片徽标（弹窗背后）
            } catch (e) { toast(e.message, "error"); }
        };

        /* ---- 标签/分组 chips 通用助手：已选前置回排 + 已选项拖拽排序 ---- */
        /** 把容器内 chips 按「已选(.on)在前」重排（各自保持原相对顺序；保存时按 DOM 顺序落库 disp_order） */
        function sortChipsSelectedFirst(box) {
            const chips = $$(".chip", box);
            chips.sort((a, b) => (b.classList.contains("on") ? 1 : 0) - (a.classList.contains("on") ? 1 : 0));
            chips.forEach(c => box.appendChild(c));
        }
        /** 已选 chips 的 HTML5 拖拽排序（仅 .on 项之间可拖动；水平方向按光标左右半区插入） */
        function bindChipDrag(box) {
            let dragChip = null, seqBefore = "";
            box.addEventListener("dragstart", (e) => {
                const chip = e.target.closest(".chip.on");
                if (!chip) { e.preventDefault(); return; }
                dragChip = chip;
                seqBefore = $$(".chip.on", box).map(c => c.dataset.id).join(",");  // 记录拖拽前已选顺序
                chip.classList.add("dragging-chip");
                e.dataTransfer.effectAllowed = "move";
                try { e.dataTransfer.setData("text/plain", chip.dataset.id || ""); } catch (_) { /* IE 兼容 */ }
            });
            box.addEventListener("dragover", (e) => {
                if (!dragChip) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const over = e.target.closest(".chip.on");
                if (!over || over === dragChip) return;
                const rect = over.getBoundingClientRect();
                const before = (e.clientX - rect.left) < rect.width / 2;
                box.insertBefore(dragChip, before ? over : over.nextSibling);
            });
            box.addEventListener("drop", (e) => { if (dragChip) e.preventDefault(); });
            box.addEventListener("dragend", () => {
                if (dragChip) {
                    dragChip.classList.remove("dragging-chip");
                    // 顺序实际变化才置脏（草稿按 DOM 顺序收集已选 id，顺序即数据）
                    if (seqBefore !== $$(".chip.on", box).map(c => c.dataset.id).join(",")) markDirty();
                    dragChip = null;
                }
            });
        }

        /* ---- 标签 chips：预选 & 切换 & 已选前置 & 拖拽排序 ---- */
        const selectedTags = new Set((ctx.char ? ctx.char.tags || [] : []).map(t => t.id));
        const tagBox = $("#e-tags", root);
        sortChipsSelectedFirst(tagBox);
        $$(".tag-chip", root).forEach(c => {
            const on = selectedTags.has(+c.dataset.id);
            c.classList.toggle("on", on);
            c.draggable = on;                    // 仅已选 chips 可拖拽调整顺序
            c.onclick = () => {
                c.classList.toggle("on");
                c.draggable = c.classList.contains("on");
                sortChipsSelectedFirst(tagBox);  // 勾选/取消后即时回排：已选永远在未选之前
                markDirty();                     // 勾选变化写入草稿（span 点击不冒泡 input/change，必须显式置脏）
                tagBox.dispatchEvent(new CustomEvent("chipsfilter"));   // 已选计数与行结构变化 → 刷新折叠按钮
            };
        });
        bindChipDrag(tagBox);

        /* ---- 标签/分组选择区折叠：复用首页筛选面板的 chips-folded / chips-fold-btn 视觉，
            超过阈值才折叠（限高约 3 行 + 底部渐隐）；展开且超多时内部滚动；搜索输入自动展开
            （编辑会话内默认折叠、不落 localStorage——弹窗场景关闭即复位，避免记住状态反成干扰） ---- */
        function initEditorChipsFold(box, searchInp) {
            const TH = 24;                        // 折叠阈值：≤24 个 chips 全量展示不折叠
            if ($$(".chip", box).length <= TH) return;
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "chips-fold-btn";
            let open = false;
            const render = () => {
                // 计数口径 = 当前筛选（关键词 / 颜色分组）下「可见」的 chips，与用户所见一致
                // （修复：原先用初始化时捕获的全量数组长度，筛选后仍显示「共 112 个」）
                const vis = $$(".chip", box).filter(c => c.style.display !== "none");
                const sel = $$(".chip.on", box).length;   // 动态取已选数，勾选变化后文案保持准确
                if (vis.length <= TH) {                   // 筛选后低于阈值：解除折叠并隐藏按钮
                    box.classList.remove("chips-folded", "chips-scroll");
                    box.style.maxHeight = "";
                    btn.style.display = "none";
                    return;
                }
                btn.style.display = "";
                box.classList.toggle("chips-folded", !open);
                box.classList.toggle("chips-scroll", open && vis.length > 120);
                // 折叠高度按行边界精确裁切：不再把下一行拦腰截断后叠进渐隐遮罩（修复最后一行被遮挡）
                box.style.maxHeight = open ? "" : (chipsFoldHeight(box, 3) || "");
                btn.textContent = open ? "▲ 收起" :
                    "▼ 展开全部（共 " + vis.length + " 个" + (sel ? "，已选 " + sel + " 个" : "") + "）";
            };
            btn.onclick = () => { open = !open; render(); };
            if (searchInp) searchInp.addEventListener("input", () => {
                if (!open) open = true;   // 输入搜索即自动展开，匹配项不被折叠藏住
                render();
            });
            box.addEventListener("chipsfilter", render);   // 搜索/分组过滤、勾选重排后同步刷新
            render();
            box.insertAdjacentElement("afterend", btn);
        }
        initEditorChipsFold(tagBox, $("#e-tag-search", root));   // grpBox 声明在后（TDZ），其折叠挂载见 bindChipDrag(grpBox) 之后

        /** 新建标签后的归组交互提示：选择现有颜色分组 / 现场新建分组 / 跳过（保持未分组）。
            非阻断式：可随时 ✕ 关闭；不选择则保持默认「未分组」，不打断编辑流程 */
        function openNewTagGroupPrompt(tagId, tagName, tagColor, chipEl) {
            let maskRef = null;
            api("/api/tags/color-group").then(d => {
                const registry = (d && d.groups) || [];
                const groups = [...new Set([...registry, ...st.tags.map(t => t.color_group).filter(Boolean)])]
                    .sort((a, b) => a.localeCompare(b, "zh-CN"));
                maskRef = openModal({
                    title: "归入颜色分组",
                    html:
                        '<div class="text-sm" style="margin-bottom:10px">新标签「<b>' + esc(tagName) + '</b>」已创建。选择将其归入的颜色分组：</div>' +
                        '<select id="ntg-sel" class="inp" style="width:100%">' +
                        '<option value="">未分组（可稍后在标签管理中设置）</option>' +
                        groups.map(g => `<option value="${esc(g)}">📁${esc(g)}</option>`).join("") +
                        '<option value="__new__">＋ 新建分组…</option>' +
                        '</select>' +
                        '<input id="ntg-new-name" class="inp" style="display:none;margin-top:8px" placeholder="新分组名称（最多 30 字）" maxlength="30">' +
                        '<div class="text-xs text-muted mt-2">选择「未分组」或点击「跳过」/ ✕ 关闭即跳过归组，标签保持未分组状态，不影响已创建的标签。</div>',
                    onMount(panel) {
                        const sel = $("#ntg-sel", panel);
                        const newName = $("#ntg-new-name", panel);
                        sel.addEventListener("change", () => {
                            newName.style.display = sel.value === "__new__" ? "" : "none";
                            if (sel.value === "__new__") newName.focus();
                        });
                        const foot = $(".modal-foot", panel);
                        foot.innerHTML =
                            '<button class="btn btn-outline btn-sm" id="ntg-skip">跳过（保持未分组）</button>' +
                            '<button class="btn btn-gold btn-sm" id="ntg-ok">确定归入</button>';
                        $("#ntg-skip", panel).onclick = () => {
                            closeModal(maskRef);
                            toast("已跳过归组，「" + tagName + "」保持未分组", "info");
                        };
                        $("#ntg-ok", panel).onclick = async () => {
                            let g = sel.value;
                            if (g === "__new__") {
                                const name = newName.value.trim();
                                if (!name) { toast("请输入新分组名称", "warn"); return; }
                                try {
                                    await api("/api/tags/color-group", { method: "POST", body: { action: "create", name } });
                                    g = name;
                                } catch (e) { toast(e.message, "error"); return; }
                            }
                            try {
                                await api("/api/tags/" + tagId, { method: "PUT", body: { name: tagName, color: tagColor, color_group: g } });
                                st.tags = await api("/api/tags");
                                if (chipEl) {
                                    chipEl.dataset.grp = g;
                                    chipEl.title = "标签「" + tagName + "」" + (g ? "（颜色分组：" + g + "）" : "（未分组）") +
                                        "：勾选 = 该角色拥有；取消勾选仅解除本角色的关联，不会删除标签本身";
                                }
                                const si = document.querySelector("#e-tag-search");   // 触发重过滤，分组筛选即时生效
                                if (si && si.value) si.dispatchEvent(new Event("input"));
                                closeModal(maskRef);
                                toast(g ? "已将「" + tagName + "」归入分组「" + g + "」" : "「" + tagName + "」保持未分组", "ok");
                            } catch (e) { toast(e.message, "error"); }
                        };
                    },
                });
            }).catch(() => { /* 登记表读取失败时不弹提示，标签保持未分组 */ });
        }

        $("#e-add-tag", root).onclick = async () => {
            const inp = $("#e-new-tag", root);
            const name = inp.value.trim();
            if (!name) { toast("请输入标签名", "warn"); return; }
            try {
                // 自动从颜色池分配一个与现有标签均不同的随机颜色（服务端亦有兜底）
                const r = await api("/api/tags", { method: "POST", body: { name, color: pickTagColor(st.tags.map(t => t.color)) } });
                st.tags = await api("/api/tags");
                const box = $("#e-tags", root);
                box.insertAdjacentHTML("beforeend",
                    `<span class="chip tag-chip on" data-id="${r.id}" data-grp="" title="标签「${esc(name)}」（未分组）：勾选 = 该角色拥有；取消勾选仅解除本角色的关联，不会删除标签本身">` +
                    `<i class="ck">✓</i>${esc(name)}</span>`);
                const chip = box.lastElementChild;
                chip.onclick = () => {
                    chip.classList.toggle("on");
                    chip.draggable = chip.classList.contains("on");
                    sortChipsSelectedFirst(box);
                    markDirty();
                    box.dispatchEvent(new CustomEvent("chipsfilter"));
                };
                chip.draggable = true;
                sortChipsSelectedFirst(box);     // 新建即勾选 → 归位到已选区末尾
                inp.value = "";
                toast("标签已创建", "ok");
                resetChipSearch("e-tag-search");   // 清空搜索过滤，保证新标签可见
                markDirty();                       // 新建并自动勾选的标签也要写入草稿
                // 交互提示：询问归入哪个颜色分组（可跳过，默认未分组）
                openNewTagGroupPrompt(r.id, name, r.color, chip);
            } catch (e) { toast(e.message, "error"); }
        };

        /* ---- 分组 chips：预选 & 切换 & 新建 & 已选前置 & 拖拽排序 ---- */
        const selectedGroups = new Set((ctx.char ? ctx.char.groups || [] : []).map(g => g.id));
        const grpBox = $("#e-groups", root);
        sortChipsSelectedFirst(grpBox);
        $$(".group-chip", root).forEach(c => {
            const on = selectedGroups.has(+c.dataset.id);
            c.classList.toggle("on", on);
            c.draggable = on;
            c.onclick = () => {
                c.classList.toggle("on");
                c.draggable = c.classList.contains("on");
                sortChipsSelectedFirst(grpBox);
                markDirty();                     // 勾选变化写入草稿
                grpBox.dispatchEvent(new CustomEvent("chipsfilter"));   // 已选计数变化 → 刷新折叠按钮
            };
        });
        bindChipDrag(grpBox);
        $("#e-add-group", root).onclick = async () => {
            const inp = $("#e-new-group", root);
            const name = inp.value.trim();
            if (!name) { toast("请输入分组名", "warn"); return; }
            try {
                const r = await api("/api/groups", { method: "POST", body: { name } });
                st.groups = await api("/api/groups");
                const box = $("#e-groups", root);
                box.insertAdjacentHTML("beforeend",
                    `<span class="chip group-chip on" data-id="${r.id}" title="分组「${esc(name)}」：勾选 = 归入该分组；取消勾选仅移出本角色，不会删除分组本身">` +
                    `<i class="ck">✓</i>${esc(name)}</span>`);
                const chip = box.lastElementChild;
                chip.onclick = () => {
                    chip.classList.toggle("on");
                    chip.draggable = chip.classList.contains("on");
                    sortChipsSelectedFirst(box);
                    markDirty();
                    box.dispatchEvent(new CustomEvent("chipsfilter"));
                };
                chip.draggable = true;
                sortChipsSelectedFirst(box);
                inp.value = "";
                toast("分组已创建", "ok");
                resetChipSearch("e-grp-search");   // 清空搜索过滤，保证新分组可见
                markDirty();                       // 新建并自动勾选的分组也要写入草稿
            } catch (e) { toast(e.message, "error"); }
        };

        /* ---- 标签 / 分组搜索：实时过滤 chips（仅 display 隐藏，不改勾选状态；保存读 .on 类不受影响） ----
           模糊匹配：不区分大小写的子串包含；支持空格分隔多关键词（AND 关系）；
           extra(chip) 为附加过滤条件（如标签颜色分组筛选），与关键词取 AND */
        function bindChipSearch(inpId, box, tipId, extra) {
            const inp = $("#" + inpId, root);
            const tip = $("#" + tipId, root);
            if (!inp || !box || !tip) return;
            const apply = () => {
                const words = inp.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
                let shown = 0;
                $$(".chip", box).forEach(c => {
                    const name = (c.textContent || "").toLowerCase();
                    const hit = (!words.length || words.every(w => name.includes(w))) && (!extra || extra(c));
                    c.style.display = hit ? "" : "none";
                    if (hit) shown++;
                });
                tip.style.display = shown ? "none" : "";
                box.dispatchEvent(new CustomEvent("chipsfilter"));   // 通知折叠按钮刷新可见计数 / 折叠态
            };
            inp.addEventListener("input", apply);
            return apply;
        }
        // 标签区：关键词搜索 + 颜色分组下拉组合筛选（任一变化即重过滤）
        const tagGrpSel = $("#e-tag-grp", root);
        const applyTagChipFilter = bindChipSearch("e-tag-search", tagBox, "e-tag-empty",
            c => {
                const v = tagGrpSel ? tagGrpSel.value : "__all__";
                if (v === "__all__") return true;
                if (v === "__none__") return !c.dataset.grp;
                return c.dataset.grp === v;
            });
        if (tagGrpSel) tagGrpSel.addEventListener("change", () => applyTagChipFilter());
        bindChipSearch("e-grp-search", grpBox, "e-grp-empty");
        initEditorChipsFold(grpBox, $("#e-grp-search", root));   // 分组折叠挂载（grpBox 此处已完成声明）

        /* ---- 标签/分组已选计数（"已选 n / 共 m 个"）：勾选/过滤/重排（chipsfilter）与切状态后刷新 ---- */
        ctx.refreshSelCounts = () => {
            const upd = (boxId, cntId) => {
                const box = $("#" + boxId, root), cnt = $("#" + cntId, root);
                if (!box || !cnt) return;
                const all = $$(".chip", box).length, sel = $$(".chip.on", box).length;
                cnt.textContent = all ? "已选 " + sel + " / 共 " + all + " 个" : "";
            };
            upd("e-tags", "e-tag-count");
            upd("e-groups", "e-grp-count");
        };
        tagBox.addEventListener("chipsfilter", ctx.refreshSelCounts);
        grpBox.addEventListener("chipsfilter", ctx.refreshSelCounts);
        ctx.refreshSelCounts();

        /* ---- 折叠分组：展开态记忆（localStorage）+ 展开时重算 chips 折叠高度
           （收起期间 display:none 使行高测量无效，重开需重新裁切折叠 maxHeight） ---- */
        $$(".edit-grp", root).forEach(det => {
            det.addEventListener("toggle", () => {
                let s = {};
                try { s = JSON.parse(localStorage.getItem(EDIT_GRP_KEY)) || {}; } catch (_) {}
                s[det.dataset.grp] = det.open;
                try { localStorage.setItem(EDIT_GRP_KEY, JSON.stringify(s)); } catch (_) {}
                if (det.open) {
                    tagBox.dispatchEvent(new CustomEvent("chipsfilter"));
                    grpBox.dispatchEvent(new CustomEvent("chipsfilter"));
                }
            });
        });
        // 新建成功后清空对应搜索框并触发重过滤，保证新 chip 立即可见（resetChipSearch 调用在上方新建逻辑内）
        function resetChipSearch(inpId) {
            const si = $("#" + inpId, root);
            if (si && si.value) { si.value = ""; si.dispatchEvent(new Event("input")); }
        }

        /* ---- 关联世界观 chips（角色级绑定）：勾选/取消仅改关联 ---- */
        const selWorldIds0 = new Set((ctx.char ? ctx.char.world_ids || [] : []));
        $$(".world-chip", root).forEach(c => {
            c.classList.toggle("on", selWorldIds0.has(+c.dataset.id));
            c.onclick = () => { c.classList.toggle("on"); markDirty(); };
        });
        /* ---- 关联故事合集 chips（状态级绑定）：勾选/取消改关联；内嵌出场身份下拉 ---- */
        const selColMap0 = {};
        (ctx.char ? ctx.char.collections || [] : []).forEach(cb => { selColMap0[cb.id] = cb.role_tag || ""; });
        $$(".col-chip", root).forEach(c => {
            const rs = $(".col-role-sel", c);
            const role = selColMap0[+c.dataset.id];
            c.classList.toggle("on", selColMap0[+c.dataset.id] !== undefined);
            if (rs && role) rs.value = role;
            if (rs) rs.onclick = e => e.stopPropagation();   // 下拉点击不触发 chip 勾选
            c.onclick = () => { c.classList.toggle("on"); markDirty(); };
        });

        /* ---- 结构化属性：空状态引导 + 快捷预设 + 行增删 + HTML5 拖拽排序 ---- */
        const attrList = $("#attr-list", root);
        const renderAttrs = () => {
            const rows = (ctx.char ? ctx.char.attrs || [] : []).map(a => ({ key: a.attr_key || "", value: a.attr_value || "" }));
            if (rows.length) {
                attrList.innerHTML = rows.map(r => attrRowHTML(r.key, r.value)).join("");
            } else {
                showAttrEmpty(attrList);
            }
            bindAttrRows();
        };
        renderAttrs();
        $("#e-add-attr", root).onclick = () => {
            hideAttrEmpty(attrList);
            attrList.insertAdjacentHTML("beforeend", attrRowHTML("", ""));
            bindAttrRows();
            markDirty();
        };
        // 快捷预设按钮：一键新增一行，属性名已填好并聚焦属性值输入框（「自定义」则为空行并聚焦属性名）
        $$(".attr-quick-btn", root).forEach(btn => {
            btn.onclick = () => {
                const k = btn.dataset.key || "";
                hideAttrEmpty(attrList);
                attrList.insertAdjacentHTML("beforeend", attrRowHTML(k === "自定义" ? "" : k, ""));
                bindAttrRows();
                markDirty();
                const rows = $$(".attr-row", attrList);
                const row = rows[rows.length - 1];
                if (!row) return;
                const f = k === "自定义" ? $(".attr-key", row) : $(".attr-val", row);
                if (f) f.focus();
            };
        });
        function bindAttrRows() {
            $$(".attr-row", attrList).forEach(row => {
                $(".attr-del", row).onclick = () => {
                    row.remove();
                    if (!$$(".attr-row", attrList).length) showAttrEmpty(attrList);
                    markDirty();
                };
                const handle = $(".drag-handle", row);
                row.draggable = false;
                handle.draggable = true;
                handle.addEventListener("dragstart", () => {
                    row.classList.add("dragging-row");
                });
                handle.addEventListener("dragend", () => {
                    row.classList.remove("dragging-row");
                    $$(".attr-row", attrList).forEach(r => r.classList.remove("drag-over"));
                });
            });
            attrList.addEventListener("dragover", (e) => {
                e.preventDefault();
                const target = e.target.closest(".attr-row");
                if (!target || target.classList.contains("dragging-row")) return;
                const rect = target.getBoundingClientRect();
                const before = e.clientY < rect.top + rect.height / 2;
                attrList.insertBefore(rowBeingDragged() || target, before ? target : target.nextSibling);
            });
            attrList.addEventListener("drop", (e) => { e.preventDefault(); markDirty(); });
        }
        function rowBeingDragged() { return $(".attr-row.dragging-row", attrList); }

        /* ---- 图集管理（多子图集：新建 / 回收站入口） ---- */
        renderAlbums();
        $("#e-add-album", root).onclick = addAlbumModal;
        $("#e-album-recycle", root).onclick = openAlbumRecycle;

        /* ---- 人际关系（单向好感度）编辑区 ---- */
        const affList = $("#af-list", root);
        ctx.renderAffEdit = renderAffEdit;
        ctx.affCollapsed = new Set();
        ctx.affManualOpen = new Set();   // 折叠态（未展开全部）下被手动展开的分组

        /** 持久化人际关系分组选项列表：去重去空、至少保留一项；写库后全站 SETTINGS 即时生效 */
        async function saveAffGroups(nextGroups) {
            const seen = new Set();
            const groups = [];
            (nextGroups || []).forEach(g => {
                const v = String(g || "").trim();
                if (v && !seen.has(v)) { seen.add(v); groups.push(v); }
            });
            if (!groups.length) throw new Error("至少保留一个分组");
            await api("/api/system", { method: "POST", body: { affect_groups: groups } });
            window.SETTINGS.affect_groups = groups.slice();
            return groups;
        }
        /** 分组管理弹窗：新增 / 重命名 / 删除分组选项（即时保存、实时反映到本会话全部下拉）。
            兼容性：删除或重命名不影响已保存条目的原分组名——条目下拉会以「原值」兼容显示 */
        function openAffGroupManager() {
            const FORCE_PRESET = ["其他"];   // 兜底分组：恒定保留，不可删除
            const render = (panel) => {
                const groups = affGroupNames();
                const box = $("#agm-list", panel);
                box.innerHTML = groups.map(g => {
                    const forced = FORCE_PRESET.includes(g);
                    return '<div class="flex items-center gap-2 mb-2" data-agm="' + esc(g) + '">' +
                        '<input class="inp agm-name" maxlength="20" value="' + esc(g) + '" style="flex:1"' + (forced ? " disabled" : "") + '>' +
                        '<button type="button" class="btn btn-outline btn-xs agm-save" title="保存新名称">保存</button>' +
                        '<button type="button" class="btn btn-danger btn-xs agm-del"' + (forced ? " disabled" : "") +
                        ' title="' + (forced ? "「其他」为兜底分组，不可删除" : "删除该分组选项（已保存条目保留原分组名，兼容显示）") + '">删除</button>' +
                        '</div>';
                }).join("") +
                    '<div class="flex items-center gap-2 mt-2">' +
                    '<input class="inp agm-new" maxlength="20" placeholder="新分组名称（如：导师 / 挚友…）" style="flex:1">' +
                    '<button type="button" class="btn btn-gold btn-xs agm-add">＋ 添加</button></div>' +
                    '<div class="text-xs text-muted mt-2">「其他」为兜底分组恒定保留；师徒 / 君臣 / 上下级 为系统预设，删除后会自动恢复。删除或重命名分组不影响已保存条目的原分组名（条目上兼容显示）。</div>';
                // 新增
                $(".agm-add", box).onclick = async () => {
                    const inp = $(".agm-new", box);
                    const v = inp.value.trim();
                    if (!v) { toast("请输入分组名称", "warn"); return; }
                    if (affGroupNames().includes(v)) { toast("分组「" + v + "」已存在", "warn"); return; }
                    try {
                        await saveAffGroups([...affGroupNames(), v]);
                        renderAffEdit();
                        render(panel);
                        toast("分组「" + v + "」已添加并持久保存", "ok");
                    } catch (e) { toast(e.message, "error"); }
                };
                // 重命名
                $$(".agm-save", box).forEach(b => b.onclick = async () => {
                    const row = b.closest("[data-agm]");
                    const old = row.dataset.agm;
                    const v = $(".agm-name", row).value.trim();
                    if (!v) { toast("分组名称不能为空", "warn"); return; }
                    if (v === old) return;
                    if (affGroupNames().includes(v)) { toast("分组「" + v + "」已存在", "warn"); return; }
                    try {
                        await saveAffGroups(affGroupNames().map(x => x === old ? v : x));
                        renderAffEdit();
                        render(panel);
                        toast("分组「" + old + "」已重命名为「" + v + "」（已保存条目保留原名，兼容显示）", "ok");
                    } catch (e) { toast(e.message, "error"); }
                });
                // 删除
                $$(".agm-del", box).forEach(b => b.onclick = async () => {
                    const g = b.closest("[data-agm]").dataset.agm;
                    if (FORCE_PRESET.includes(g)) { toast("「" + g + "」为兜底分组，不可删除", "warn"); return; }
                    try {
                        await saveAffGroups(affGroupNames().filter(x => x !== g));
                        renderAffEdit();
                        render(panel);
                        toast("分组「" + g + "」已删除（已保存条目保留原分组名）", "ok");
                    } catch (e) { toast(e.message, "error"); }
                });
                $(".agm-new", box).addEventListener("keydown", e => { if (e.key === "Enter") $(".agm-add", box).click(); });
            };
            openModal({
                title: "人际关系分组管理",
                html: '<div id="agm-list"></div>',
                onMount(panel) { render(panel); },
            });
        }
        function affGroupSel(cur) {
            const groups = affGroupNames();
            const isCustom = !!(cur && !groups.includes(cur));
            const opts = groups.map(g =>
                    `<option value="${esc(g)}"${g === cur ? " selected" : ""}>${esc(g)}</option>`).join("") +
                `<option value="__custom__"${isCustom ? " selected" : ""}>✎ 自定义…</option>`;
            return `<span class="aff-grp-wrap">` +
                `<select class="inp aff-group-sel" title="人际关系分组">${opts}</select>` +
                `<input class="inp aff-grp-custom" style="${isCustom ? "" : "display:none"}" maxlength="20" placeholder="输入自定义关系名" value="${esc(isCustom ? cur : "")}">` +
                "</span>";
        }
        /** 目标角色状态选择下拉（对方仅一套状态时不显示；好感随对方状态独立） */
        function affStateSel(a) {
            const info = ctx.charMap[a.to_id];
            const sts = (info && info.states && info.states.length) ? info.states : [];
            if (!info || sts.length < 2) return "";
            if (!sts.some(s => Number(s.id) === Number(a.to_state_id))) {
                const d = sts.find(s => s.is_default) || sts[0];   // 非法值回退对方默认状态
                a.to_state_id = d ? Number(d.id) : null;
            }
            return '<select class="inp aff-state-sel" title="这条记录指向对方角色的哪一套状态（不同状态的好感互相独立）">' +
                sts.map(s => `<option value="${s.id}"${Number(s.id) === Number(a.to_state_id) ? " selected" : ""}>` +
                    `${esc(s.name || "默认状态")}${s.is_default ? "（默认）" : ""}</option>`).join("") +
                "</select>";
        }
        function affRowHTML(a) {
            const info = ctx.charMap[a.to_id];
            const dead = !info || !!info.deleted;   // 不在库（彻底删除）或在回收站 → 标记
            const nm = info ? info.name : (a.to_name ? a.to_name + "（已删除）" : "角色 #" + a.to_id);
            const thumb = imgUrl(info && (info.cover_eff || info.cover));
            const note = esc(a.note || "");
            const val = (a.value === null || a.value === undefined || a.value === "") ? "" : a.value;
            const stn = a.to_state_name ? `<span class="aff-state-badge">${esc(a.to_state_name)}</span>` : "";
            return `<div class="aff-row${dead ? " aff-dead" : ""}" data-k="${a._k}">` +
                '<span class="aff-drag" title="拖拽调整顺序（拖入其他分组即移入该组）">⠿</span>' +
                '<input type="checkbox" class="af-sel" title="选中以批量操作">' +
                `<img class="aff-thumb" src="${thumb}" onerror="imgErr(this)">` +
                `<span class="aff-name">${esc(nm)}</span>${stn}` +
                (dead ? "" : affStateSel(a)) +
                (dead ? '<span class="aff-dead-badge">对方已删除</span>' : "") +
                `<input type="number" class="inp aff-num" min="-100" max="100" placeholder="50" title="好感度 -100 至 100，留空默认 50" value="${val}">` +
                affGroupSel(a.rel_group || "其他") +
                `<input class="inp aff-note" maxlength="60" placeholder="备注（可留空）" value="${note}">` +
                '<button type="button" class="btn btn-danger btn-xs aff-del" title="删除这条认识关系（仅移除本角色的单向记录）">✕</button></div>';
        }
        function updateAffSortBtns() {
            const vb = $("#af-sort-val", root), tb = $("#af-sort-time", root);
            vb.textContent = ctx.affSort === "value_desc" ? "❤ 好感度 ↓" : ctx.affSort === "value_asc" ? "❤ 好感度 ↑" : "❤ 按好感度排序";
            tb.textContent = ctx.affSort === "time_desc" ? "🕘 时间 ↓" : ctx.affSort === "time_asc" ? "🕘 时间 ↑" : "🕘 按添加时间排序";
        }
        function affSortItems(items) {
            if (ctx.affSort === "value_desc") items.sort((x, y) => (parseInt(y.value, 10) || 0) - (parseInt(x.value, 10) || 0));
            else if (ctx.affSort === "value_asc") items.sort((x, y) => (parseInt(x.value, 10) || 0) - (parseInt(y.value, 10) || 0));
            else if (ctx.affSort === "time_desc") items.sort((x, y) => ((y._t || 0) - (x._t || 0)));
            else if (ctx.affSort === "time_asc") items.sort((x, y) => ((x._t || 0) - (y._t || 0)));
            return items;
        }
        function renderAffEdit() {
            const items = affSortItems([...ctx.aff]);
            if (!items.length) {
                affList.innerHTML = '<div class="empty-tip text-sm text-muted">暂无记录，点击「＋ 添加认识角色」开始录入</div>';
                return;
            }
            // 分组展示顺序：已保存自定义序 → 设置页预设序 → 其余按出现序（affMergeOrder 统一合并）
            const present = [...new Set(items.map(a => a.rel_group || "其他"))];
            const allGroups = affMergeOrder(ctx.affGroupOrder, present);
            const first = allGroups.find(g => items.some(a => (a.rel_group || "其他") === g));
            const multi = allGroups.length >= 2;   // ≥2 组才提供排序能力（单组排序无意义）
            let html = "";
            if (multi) {
                html += '<div class="aff-grp-toolbar">' +
                    '<span style="flex:1"></span>' +
                    '<button type="button" class="btn btn-outline btn-xs" id="af-grp-undo"' +
                    ((ctx.affOrderUndo || []).length ? "" : " disabled") + ' title="撤销上一次分组排序">↩ 撤销</button>' +
                    '<button type="button" class="btn btn-outline btn-xs" id="af-grp-redo"' +
                    ((ctx.affOrderRedo || []).length ? "" : " disabled") + ' title="重做分组排序">↪ 重做</button>' +
                    '<button type="button" class="btn btn-outline btn-xs" id="af-grp-reset"' +
                    ((ctx.affGroupOrder || []).length ? "" : " disabled") + ' title="清除自定义顺序，恢复设置页配置的默认分组顺序">⌂ 默认序</button>' +
                    "</div>";
            }
            allGroups.forEach((g, gi) => {
                const rows = items.filter(a => (a.rel_group || "其他") === g);
                if (!rows.length) return;
                // 折叠优先级：展开态下手动折叠 > 折叠态下默认仅首组展开（手动展开过的组除外）
                const collapsed = ctx.affCollapsed.has(g) ||
                    (!ctx.affExpanded && g !== first && !ctx.affManualOpen.has(g));
                html += `<div class="aff-group" data-group="${esc(g)}">` +
                    `<div class="aff-group-head">` +
                    (multi ? '<span class="aff-grp-drag" draggable="true" title="拖动调整分组顺序（点击不会折叠）">⠿</span>' : "") +
                    `<span class="aff-g-arrow">${collapsed ? "▸" : "▾"}</span>` +
                    `${esc(g)}<span class="text-xs text-muted" style="margin-left:6px">${rows.length} 人</span>` +
                    (multi ? '<span style="flex:1"></span><span class="aff-grp-mvs">' +
                        `<button type="button" class="aff-grp-mv" data-mv="up"${gi <= 0 ? " disabled" : ""} title="上移该分组">▲</button>` +
                        `<button type="button" class="aff-grp-mv" data-mv="down"${gi >= allGroups.length - 1 ? " disabled" : ""} title="下移该分组">▼</button>` +
                        "</span>" : "") +
                    `</div>` +
                    `<div class="aff-group-body${collapsed ? " hidden" : ""}">` +
                    rows.map(affRowHTML).join("") + "</div></div>";
            });
            if (items.length > 5) {
                html += '<div class="text-center mt-2"><button type="button" class="btn btn-outline btn-xs" id="af-expand">' +
                    (ctx.affExpanded ? "折叠多余条目" : "展开全部（共" + items.length + "人）") + "</button></div>";
            }
            affList.innerHTML = html;
            bindAffRows();
            bindAffGroupSort();
            const eb = $("#af-expand", affList);
            if (eb) eb.onclick = () => {
                ctx.affExpanded = !ctx.affExpanded;
                ctx.affCollapsed.clear();
                ctx.affManualOpen.clear();   // 切换全局展开态后回到默认分布，手动展开记录作废
                markDirty();
                renderAffEdit();
            };
        }
        /** 分组排序交互：把手拖拽（实时 DOM 预览）+ ▲▼ 微调 + 撤销/重做/恢复默认序 */
        function bindAffGroupSort() {
            const pushHistory = () => {
                (ctx.affOrderUndo = ctx.affOrderUndo || []).push((ctx.affGroupOrder || []).slice());
                if (ctx.affOrderUndo.length > 30) ctx.affOrderUndo.shift();
                ctx.affOrderRedo = [];
            };
            const applyOrder = (order) => {
                pushHistory();
                ctx.affGroupOrder = order;
                markDirty();   // 触发草稿自动保存（分组顺序随草稿持久化）
                renderAffEdit();
            };
            // 把手拖拽：dragover 时实时搬移 DOM（即时视觉反馈），dragend 按 DOM 序提交
            // （dragend 挂在本次渲染新建的把手上，避免 affList 级监听随重渲染累积）
            $$(".aff-grp-drag", affList).forEach(h => {
                h.addEventListener("click", e => e.stopPropagation());   // 点把手不折叠分组
                h.addEventListener("dragstart", e => {
                    const grp = h.closest(".aff-group");
                    grp.classList.add("aff-grp-dragging");
                    try { e.dataTransfer.setData("text/plain", grp.dataset.group); } catch (_) { /* 旧浏览器 */ }
                    e.dataTransfer.effectAllowed = "move";
                });
                h.addEventListener("dragend", () => {
                    $$(".aff-group", affList).forEach(x => x.classList.remove("aff-grp-dragging"));
                    const domOrder = $$(".aff-group", affList).map(x => x.dataset.group);
                    const prev = (ctx.affGroupOrder || []).slice();
                    if (prev.length === domOrder.length && prev.every((v, i) => v === domOrder[i])) return;
                    pushHistory();
                    ctx.affGroupOrder = domOrder;
                    markDirty();
                    renderAffEdit();
                });
            });
            $$(".aff-group", affList).forEach(grp => {
                grp.addEventListener("dragover", e => {
                    const drag = $(".aff-group.aff-grp-dragging", affList);
                    if (!drag || drag === grp) return;
                    e.preventDefault();
                    const rect = grp.getBoundingClientRect();
                    const before = e.clientY < rect.top + rect.height / 2;
                    grp.parentNode.insertBefore(drag, before ? grp : grp.nextSibling);
                });
            });
            // ▲▼ 微调（对小屏/精确调整友好；stopPropagation 避免触发折叠）
            $$(".aff-grp-mv", affList).forEach(b => {
                b.addEventListener("click", e => {
                    e.stopPropagation();
                    if (b.disabled) return;
                    const g = b.closest(".aff-group").dataset.group;
                    const order = affMergeOrder(ctx.affGroupOrder,
                        [...new Set(ctx.aff.map(a => a.rel_group || "其他"))]);
                    const i = order.indexOf(g);
                    const j = b.dataset.mv === "up" ? i - 1 : i + 1;
                    if (i < 0 || j < 0 || j >= order.length) return;
                    [order[i], order[j]] = [order[j], order[i]];
                    applyOrder(order);
                });
            });
            // 撤销 / 重做 / 恢复默认序
            const ub = $("#af-grp-undo", affList);
            if (ub) ub.onclick = () => {
                if (!(ctx.affOrderUndo || []).length) return;
                (ctx.affOrderRedo = ctx.affOrderRedo || []).push((ctx.affGroupOrder || []).slice());
                ctx.affGroupOrder = ctx.affOrderUndo.pop();
                markDirty(); renderAffEdit();
            };
            const rb = $("#af-grp-redo", affList);
            if (rb) rb.onclick = () => {
                if (!(ctx.affOrderRedo || []).length) return;
                (ctx.affOrderUndo = ctx.affOrderUndo || []).push((ctx.affGroupOrder || []).slice());
                ctx.affGroupOrder = ctx.affOrderRedo.pop();
                markDirty(); renderAffEdit();
            };
            const rs = $("#af-grp-reset", affList);
            if (rs) rs.onclick = () => {
                if (!(ctx.affGroupOrder || []).length) return;
                applyOrder([]);
            };
        }
        function bindAffRows() {
            $$(".aff-group-head", affList).forEach(h => {
                h.onclick = () => {
                    const grp = h.closest(".aff-group");
                    const g = grp.dataset.group;
                    const body = $(".aff-group-body", grp);
                    const nowCollapsed = body ? body.classList.contains("hidden") : false;
                    if (nowCollapsed) {
                        // 折叠中 → 展开：清除手动折叠记录；折叠态（未展开全部）下额外记入手动展开集合，
                        // 否则派生条件 (!affExpanded && g !== first) 会把它重新压回折叠态（点击无反应的根因）
                        ctx.affCollapsed.delete(g);
                        if (!ctx.affExpanded) ctx.affManualOpen.add(g);
                    } else {
                        // 展开中 → 折叠：折叠态下（含默认展开的首组）统一记入 collapsed 才能生效
                        ctx.affManualOpen.delete(g);
                        ctx.affCollapsed.add(g);
                    }
                    renderAffEdit();
                };
            });
            $$(".aff-row", affList).forEach(row => {
                const k = +row.dataset.k;
                const item = ctx.aff.find(x => x._k === k);
                if (!item) return;
                $(".aff-del", row).onclick = () => {
                    ctx.aff = ctx.aff.filter(x => x._k !== k);
                    ctx.affSel.delete(k);
                    markDirty(); renderAffEdit(); renderAffBatchBar();
                };
                const num = $(".aff-num", row);
                item._v = item.value;   // 绑定时的当前合法值，作为非法输入的回退基准
                num.addEventListener("focus", () => { item._v = item.value; });
                num.addEventListener("change", () => {
                    const v = num.value.trim();
                    if (v === "") { item.value = ""; markDirty(); return; }
                    const n = parseInt(v, 10);
                    if (isNaN(n) || n < -100 || n > 100) {
                        item.value = (item._v === undefined || item._v === null) ? "" : item._v;   // 回退上一次合法值
                        toast("好感度仅允许 -100 至 100 的整数（留空默认 50）", "error");
                        renderAffEdit();   // 重新渲染即回显合法值
                        return;
                    }
                    item.value = n; item._v = n; markDirty();
                });
                num.addEventListener("input", () => { item.value = num.value.trim(); markDirty(); });
                const gsel = $(".aff-group-sel", row);
                if (gsel) gsel.addEventListener("change", () => {
                    const v = gsel.value;
                    const cin = $(".aff-grp-custom", row);
                    if (v === "__custom__") {
                        if (cin) { cin.style.display = ""; cin.focus(); }   // 展开自定义输入框，等待用户填写
                        return;   // 暂不落值，输入框 input 事件负责
                    }
                    if (cin) cin.style.display = "none";
                    item.rel_group = v;
                    markDirty(); renderAffEdit();
                });
                const cin = $(".aff-grp-custom", row);
                if (cin) {
                    cin.addEventListener("input", () => {
                        const v = cin.value.trim();
                        if (v) { item.rel_group = v; markDirty(); }
                    });
                    // 自定义名提交（Enter / 失焦）：自动持久化到分组选项列表，全站后续可用（自动去重）
                    const commitCustom = async () => {
                        const v = cin.value.trim();
                        if (!v) return;
                        if (affGroupNames().includes(v)) return;   // 已存在则无需持久化
                        try {
                            await saveAffGroups([...affGroupNames(), v]);
                            renderAffEdit();
                            toast("自定义关系「" + v + "」已保存到分组选项，后续可直接选用", "ok");
                        } catch (e) { toast(e.message, "error"); }
                    };
                    cin.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); commitCustom(); } });
                    cin.addEventListener("blur", () => {
                        if (!cin.value.trim() && item.rel_group && !affGroupNames().includes(item.rel_group)) {
                            item.rel_group = "其他";   // 空自定义 → 回退默认分组
                            markDirty(); renderAffEdit();
                            return;
                        }
                        commitCustom();
                    });
                }
                const ssel = $(".aff-state-sel", row);
                if (ssel) ssel.addEventListener("change", () => {
                    item.to_state_id = +ssel.value;   // 指向对方角色的所选状态
                    markDirty();
                });
                $(".aff-note", row).addEventListener("input", () => { item.note = $(".aff-note", row).value; markDirty(); });
                const sel = $(".af-sel", row);
                sel.checked = ctx.affSel.has(k);
                sel.addEventListener("change", () => {
                    sel.checked ? ctx.affSel.add(k) : ctx.affSel.delete(k);
                    renderAffBatchBar();
                });
                // 拖拽排序：仅通过左侧 ⠿ 把手拖动整行（行内输入框/角色名等文本可正常选择、编辑与复制），
                // 落入其他分组即同时移入该组
                const handle = $(".aff-drag", row);
                row.draggable = false;
                if (handle) {
                    handle.draggable = true;
                    handle.addEventListener("dragstart", (e) => {
                        row.classList.add("dragging-row");
                        try {
                            e.dataTransfer.setData("text/plain", row.dataset.k || "");
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setDragImage(row, 24, 20);   // 拖影显示整行而非把手图标
                        } catch (_) { /* 旧浏览器忽略 */ }
                    });
                    handle.addEventListener("dragend", () => {
                        row.classList.remove("dragging-row");
                        $$(".aff-row", affList).forEach(r => r.classList.remove("drag-over"));
                        syncAffOrder(); markDirty();
                    });
                }
            });
            affList.addEventListener("dragover", (e) => {
                e.preventDefault();
                const t = e.target.closest(".aff-row");
                const drag = $(".aff-row.dragging-row", affList);
                if (!t || !drag || t === drag) return;
                const rect = t.getBoundingClientRect();
                const before = e.clientY < rect.top + rect.height / 2;
                t.parentNode.insertBefore(drag, before ? t : t.nextSibling);
                t.classList.add("drag-over");
            });
            affList.addEventListener("drop", (e) => {
                e.preventDefault();
                syncAffOrder(); markDirty();
            });
        }
        function syncAffOrder() {
            const order = [];
            $$(".aff-row", affList).forEach(row => {
                const k = +row.dataset.k;
                const it = ctx.aff.find(x => x._k === k);
                if (!it) return;
                const gp = row.closest(".aff-group");
                it.rel_group = gp ? gp.dataset.group : "其他";
                order.push(it);
            });
            ctx.aff.sort((a, b) => {
                const ia = order.indexOf(a), ib = order.indexOf(b);
                return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
            });
            ctx.affSort = "manual";
            updateAffSortBtns();
        }
        function renderAffBatchBar() {
            const bar = $("#af-batch-bar", root);
            if (!ctx.affBatch) { bar.classList.add("hidden"); return; }
            bar.classList.remove("hidden");
            bar.innerHTML =
                '<div class="flex items-center gap-2" style="flex-wrap:wrap">' +
                `<span class="text-sm">已选 <b>${ctx.affSel.size}</b> 条：</span>` +
                '<input id="af-delta" type="number" class="inp" style="width:90px" placeholder="增减值(可负)">' +
                '<button type="button" class="btn btn-outline btn-xs" id="af-apply-delta">统一增减好感度</button>' +
                affGroupSel("其他").replace('class="inp aff-group-sel"', 'class="inp" id="af-grp-sel"') +
                '<button type="button" class="btn btn-outline btn-xs" id="af-apply-grp">移入分组</button>' +
                '<button type="button" class="btn btn-danger btn-xs" id="af-apply-del">批量删除</button>' +
                '<button type="button" class="btn btn-outline btn-xs" id="af-clear-sel">取消选择</button></div>';
            const selItems = () => ctx.aff.filter(x => ctx.affSel.has(x._k));
            $("#af-apply-delta", bar).onclick = () => {
                const dv = parseInt($("#af-delta", bar).value, 10);
                if (isNaN(dv)) { toast("请输入增减数值", "warn"); return; }
                selItems().forEach(it => {
                    it.value = Math.max(-100, Math.min(100, (parseInt(it.value, 10) || 50) + dv));
                });
                toast("已批量调整好感度", "ok");
                ctx.affSel.clear(); markDirty(); renderAffEdit(); renderAffBatchBar();
            };
            $("#af-apply-grp", bar).onclick = () => {
                const gsel = $("#af-grp-sel", bar);
                let g = gsel.value;
                if (g === "__custom__") {
                    g = $(".aff-grp-custom", bar).value.trim();
                    if (!g) { toast("请输入自定义分组名", "warn"); return; }
                }
                selItems().forEach(it => { it.rel_group = g; });
                toast("已移入分组「" + g + "」", "ok");
                ctx.affSel.clear(); markDirty(); renderAffEdit(); renderAffBatchBar();
            };
            // 批量分组下拉：选中「自定义…」时展开输入框，输入框自动回写并禁用下拉
            const bgsel = $("#af-grp-sel", bar);
            if (bgsel) {
                bgsel.addEventListener("change", () => {
                    const cin = $(".aff-grp-custom", bar);
                    if (bgsel.value === "__custom__") { cin.style.display = ""; cin.focus(); }
                    else cin.style.display = "none";
                });
                const bcin = $(".aff-grp-custom", bar);
                if (bcin) bcin.addEventListener("input", () => {
                    if (bcin.value.trim()) bgsel.value = "__custom__";
                });
            }
            $("#af-apply-del", bar).onclick = async () => {
                const v = await qmodal({
                    title: "批量删除确认",
                    html: `<p>确定删除选中的 <b>${ctx.affSel.size}</b> 条人际关系记录吗？</p>` +
                          '<p class="text-sm text-muted">仅移除本角色的单向好感度记录，不会影响对方角色。</p>',
                    buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "删除", value: 1, type: "danger" }],
                });
                if (v !== 1) return;
                ctx.aff = ctx.aff.filter(x => !ctx.affSel.has(x._k));
                ctx.affSel.clear(); markDirty(); renderAffEdit(); renderAffBatchBar();
            };
            $("#af-clear-sel", bar).onclick = () => {
                ctx.affSel.clear(); renderAffEdit(); renderAffBatchBar();
            };
        }
        function renderAffPicker() {
            const picker = $("#af-picker", root);
            // 候选排除：目标角色「全部状态」均已录入后才隐藏（同角色不同状态可分别录入）
            const used = new Set(ctx.aff.map(a => a.to_id + "_" + (a.to_state_id || "")));
            function unusedStateOf(c) {
                const sts = (c.states && c.states.length) ? c.states : [{ id: null, is_default: 1 }];
                const free = sts.filter(s => !used.has(c.id + "_" + (s.id || "")));
                if (!free.length) return null;
                return free.find(s => s.is_default) || free[0];   // 优先默认状态
            }
            const pool = (ctx.allChars || []).filter(c => unusedStateOf(c) !== null);
            // 候选项标注该角色已录入的状态（其余状态仍可作为后续选择项）
            const usedStatesOf = (c) => {
                const sts = (c.states && c.states.length) ? c.states : [{ id: null, name: "默认状态" }];
                return sts.filter(s => used.has(c.id + "_" + (s.id || ""))).map(s => s.name || "默认状态");
            };
            if (!pool.length) {
                picker.classList.remove("hidden");
                picker.innerHTML = '<div class="text-sm text-muted">系统内暂无其他可选角色（可先创建其他角色档案）</div>' +
                    '<button type="button" class="btn btn-outline btn-xs mt-2" id="af-pick-cancel2">关闭</button>';
                $("#af-pick-cancel2", picker).onclick = () => picker.classList.add("hidden");
                return;
            }
            picker.classList.remove("hidden");
            // 故事分组层级浏览：候选角色所涉分组的并集（按拼音排序）
            const grpNames = [...new Set(pool.flatMap(c => (c.groups || []).map(g => g.name)))]
                .sort((a, b) => a.localeCompare(b, "zh-CN"));
            picker.innerHTML =
                '<input id="af-search" class="inp" placeholder="搜索角色名字…（可多选，实时过滤）">' +
                // 故事分组层级筛选：先选分组 → 展示该分组下的角色；与关键词搜索组合生效
                '<div class="aff-pick-grpbar" id="af-pick-grpbar">' +
                '<span class="aff-pick-grplabel">📚 故事分组</span>' +
                '<button type="button" class="aff-pick-grpchip on" data-g="__all__">全部角色</button>' +
                grpNames.map(g => `<button type="button" class="aff-pick-grpchip" data-g="${esc(g)}" title="浏览「${esc(g)}」分组下的角色">${esc(g)}</button>`).join("") +
                '<button type="button" class="aff-pick-grpchip" data-g="__none__" title="浏览未加入任何故事分组的角色">未分组</button>' +
                '</div>' +
                // 已选计数条：随勾选实时更新；零选时给出文字提示并禁用确认按钮；附全选/全不选（作用于当前筛选结果）
                '<div class="aff-pick-count">已选 <b id="af-pick-cnt">0</b> / ' + pool.length + ' 个可选角色' +
                '<span id="af-pick-zero">· 尚未勾选任何角色，勾选后点击下方「添加所选」</span>' +
                '<span style="flex:1"></span>' +
                '<button type="button" class="btn btn-outline btn-xs" id="af-pick-selall" title="勾选当前筛选结果中的全部角色">☑ 全选当前结果</button>' +
                '<button type="button" class="btn btn-outline btn-xs" id="af-pick-selnone" title="取消全部勾选（不影响已添加的条目）">☐ 全不选</button></div>' +
                '<div class="aff-picker-list">' +
                pool.map(c => {
                    const usedSts = usedStatesOf(c);
                    const tag = usedSts.length
                        ? `<span class="aff-pick-used">已录入：${esc(usedSts.join(" / "))}，可再选其他状态</span>` : "";
                    const grps = (c.groups || []).map(g => g.name).join("¦");
                    return `<label class="aff-pick-item" data-grps="${esc(grps)}"><input type="checkbox" value="${c.id}" data-name="${esc(c.name)}">` +
                        `<img class="aff-thumb" src="${imgUrl(c.cover_eff || c.cover)}" onerror="imgErr(this)">` +
                        `<span class="aff-pick-name">${esc(c.name)}${tag}</span></label>`;
                }).join("") +
                '<div class="text-xs text-muted" id="af-pick-empty" style="display:none;padding:8px 4px;">无匹配的角色：可调整关键词或切换故事分组</div>' +
                '</div>' +
                // 已选角色展示区：勾选即出现，可单独移除
                '<div class="aff-pick-selarea" id="af-pick-selarea"><span class="aff-pick-sel-label">已选：</span><span id="af-pick-selchips" class="aff-pick-selchips"></span></div>' +
                '<div class="text-xs text-muted" style="margin:4px 0">同一角色可再次添加以指向其不同状态；添加后可在条目上切换「指向状态」。</div>' +
                '<div class="flex gap-2 mt-2 items-center flex-wrap">' +
                '<button type="button" class="btn btn-sm" id="af-pick-ok" disabled>添加所选（好感度留空默认 50）</button>' +
                '<button type="button" class="btn btn-outline btn-sm" id="af-pick-cancel">取消</button></div>';
            // 过滤：关键词（子串包含）与故事分组（层级浏览）AND 组合
            const searchInp = $("#af-search", picker);
            const grpBar = $("#af-pick-grpbar", picker);
            const emptyTip = $("#af-pick-empty", picker);
            let curGrp = "__all__";
            const applyPickFilter = () => {
                const q = searchInp.value.trim();
                let shown = 0;
                $$(".aff-pick-item", picker).forEach(it => {
                    const hitKw = !q || it.textContent.includes(q);
                    const gs = it.dataset.grps || "";
                    const hitG = curGrp === "__all__" ? true
                        : curGrp === "__none__" ? !gs
                        : gs.split("¦").includes(curGrp);
                    it.classList.toggle("hidden", !(hitKw && hitG));
                    if (hitKw && hitG) shown++;
                });
                emptyTip.style.display = shown ? "none" : "";
                const selAllBtn = $("#af-pick-selall", picker);
                if (selAllBtn) selAllBtn.textContent = "☑ 全选当前结果（" + shown + "）";
            };
            searchInp.addEventListener("input", applyPickFilter);
            $$(".aff-pick-grpchip", grpBar).forEach(chip => chip.onclick = () => {
                curGrp = chip.dataset.g;
                $$(".aff-pick-grpchip", grpBar).forEach(x => x.classList.toggle("on", x === chip));
                applyPickFilter();
            });
            // 全选 / 全不选：全选仅作用于当前筛选结果（按钮文字实时标注范围与数量）；全不选清空全部勾选
            $("#af-pick-selall", picker).onclick = () => {
                $$(".aff-pick-item", picker).forEach(it => {
                    if (!it.classList.contains("hidden")) {
                        const cb = it.querySelector("input");
                        if (cb) cb.checked = true;
                    }
                });
                updPickState();
            };
            $("#af-pick-selnone", picker).onclick = () => {
                $$(".aff-pick-item input", picker).forEach(cb => { cb.checked = false; });
                updPickState();
            };
            // 已选计数 + 已选角色展示区：实时反映勾选状态；零选时提示并禁用「添加所选」
            const cntEl = $("#af-pick-cnt", picker);
            const zeroEl = $("#af-pick-zero", picker);
            const okBtn = $("#af-pick-ok", picker);
            const selArea = $("#af-pick-selarea", picker);
            const selChips = $("#af-pick-selchips", picker);
            const updPickState = () => {
                const checked = $$(".aff-pick-item input:checked", picker);
                cntEl.textContent = checked.length;
                picker.classList.toggle("aff-pick-has", checked.length > 0);
                zeroEl.style.display = checked.length ? "none" : "";
                okBtn.disabled = !checked.length;
                selArea.classList.toggle("hidden", !checked.length);
                selChips.innerHTML = checked.map(cb =>
                    '<span class="aff-pick-selchip">' + esc(cb.dataset.name || ("#" + cb.value)) +
                    '<button type="button" data-un="' + cb.value + '" title="移除该角色">✕</button></span>').join("");
                $$("[data-un]", selChips).forEach(b => b.onclick = () => {
                    const cb = $$(".aff-pick-item input", picker).find(x => x.value === b.dataset.un);
                    if (cb) { cb.checked = false; updPickState(); }
                });
            };
            $$(".aff-pick-item input", picker).forEach(cb => cb.addEventListener("change", updPickState));
            updPickState();
            $("#af-pick-ok", picker).onclick = () => {
                const sels = $$(".aff-pick-item input:checked", picker).map(i => +i.value);
                if (!sels.length) { toast("请先勾选至少一名角色", "warn"); return; }
                sels.forEach(id => {
                    const c = (ctx.allChars || []).find(x => x.id === id);
                    const st = c ? unusedStateOf(c) : null;   // 取该角色未录入的首个状态（优先默认）
                    ctx.aff.push({
                        id: null, to_id: id, to_state_id: st ? (st.id || null) : null,
                        value: "", note: "", rel_group: "其他",
                        created_at: null, _t: Date.now(), _k: ++ctx.affK,
                        to_name: c ? c.name : null,
                    });
                    if (st && st.id) used.add(id + "_" + st.id);
                });
                markDirty();
                picker.classList.add("hidden");
                ctx.affExpanded = true; ctx.affCollapsed.clear(); ctx.affManualOpen.clear();
                renderAffEdit();
                toast("已添加 " + sels.length + " 条人际关系", "ok");
            };
            $("#af-pick-cancel", picker).onclick = () => picker.classList.add("hidden");
        }
        $("#af-add", root).onclick = () => {
            const picker = $("#af-picker", root);
            if (!picker.classList.contains("hidden")) {
                picker.classList.add("hidden");
                return;
            }
            renderAffPicker();
            // 自动滚动并定位到「搜索角色名字」输入区，确保搜索框与候选列表完整进入可视范围
            setTimeout(() => {
                const target = $("#af-search", root) || picker;
                target.scrollIntoView({ behavior: "smooth", block: "start" });
                if (target !== picker) target.focus({ preventScroll: true });
            }, 0);
        };
        $("#af-sort-val", root).onclick = () => {
            ctx.affSort = ctx.affSort === "value_desc" ? "value_asc" : "value_desc";
            updateAffSortBtns(); renderAffEdit();
        };
        $("#af-sort-time", root).onclick = () => {
            ctx.affSort = ctx.affSort === "time_desc" ? "time_asc" : "time_desc";
            updateAffSortBtns(); renderAffEdit();
        };
        $("#af-batch-btn", root).onclick = () => {
            ctx.affBatch = !ctx.affBatch;
            if (!ctx.affBatch) ctx.affSel.clear();
            root.classList.toggle("aff-batch-on", ctx.affBatch);
            renderAffBatchBar();
            renderAffEdit();
        };
        $("#af-cleanup", root).onclick = async () => {
            const dead = ctx.aff.filter(a => {
                const info = ctx.charMap[a.to_id];
                return !info || info.deleted;
            });
            if (!dead.length) { toast("没有指向已删除角色的条目", "info"); return; }
            const v = await qmodal({
                title: "清理无效关联",
                html: `<p>检测到 <b>${dead.length}</b> 条指向「对方已删除」角色的人际关系记录。</p>` +
                      '<p class="text-sm text-muted">回收站中的角色若恢复，条目会自动恢复有效；执行清理后将移除这些条目，不再保留。</p>',
                buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "清理", value: 1, type: "primary" }],
            });
            if (v !== 1) return;
            const deadKs = new Set(dead.map(a => a._k));
            ctx.aff = ctx.aff.filter(a => !deadKs.has(a._k));
            deadKs.forEach(k => ctx.affSel.delete(k));
            markDirty(); renderAffEdit(); renderAffBatchBar();
            toast("已清理 " + deadKs.size + " 条无效关联", "ok");
        };
        $("#af-grp-mgr", root).onclick = () => openAffGroupManager();
        updateAffSortBtns();
        renderAffEdit();

        /* ---- 底部按钮：保存 / 取消 ---- */
        $(".modal-foot", mask).innerHTML =
            '<button class="btn btn-sm" id="e-save">💾 保存档案</button>' +
            '<button class="btn btn-outline btn-sm" id="e-cancel">取消</button>';
        $("#e-save", mask).onclick = saveEdit;
        $("#e-cancel", mask).onclick = () => tryCloseEdit();

        /* ---- 覆盖右上角 ✕ 的关闭逻辑（走未保存确认） ---- */
        const closer = $(".modal-close", mask);
        if (closer) closer.onclick = () => tryCloseEdit();
    }

    function attrRowHTML(key, value) {
        return `<div class="attr-row">` +
            '<span class="drag-handle" title="拖拽调整顺序">⣿</span>' +
            `<input class="inp attr-key" style="flex:1" placeholder="例：身高 / 生日 / 喜好" value="${esc(key)}">` +
            `<input class="inp attr-val" style="flex:1.6" placeholder="例：175cm / 3月14日 / 甜食" value="${esc(value)}">` +
            '<button type="button" class="btn btn-danger btn-xs attr-del" title="删除该属性">✕</button></div>';
    }

    /* 角色属性空状态：引导文案 + 灰色示例行（示例行不使用 .attr-row 类，保存收集时会跳过） */
    function attrEmptyHTML() {
        return '<div class="attr-empty">📋 还没有添加任何属性，点击下方按钮快速添加，或手动输入自定义属性。</div>' +
            '<div class="attr-example">' +
            '<div class="attr-example-row"><span class="attr-example-key">身高</span><span class="attr-example-val">175cm</span><span class="attr-example-tag">示例</span></div>' +
            '<div class="attr-example-row"><span class="attr-example-key">喜好</span><span class="attr-example-val">甜食、猫、雨天</span><span class="attr-example-tag">示例</span></div>' +
            '<div class="attr-example-note">示例 · 保存后不会显示</div>' +
            '</div>';
    }
    function showAttrEmpty(list) { list.innerHTML = attrEmptyHTML(); }
    function hideAttrEmpty(list) {
        const e = $(".attr-empty", list), x = $(".attr-example", list);
        if (e) e.remove();
        if (x) x.remove();
    }

    /** 组装编辑状态的多子图集结构：优先 char.albums，旧扁平 images（旧快照/旧备份）归入「默认图集」 */
    function buildAlbums(char) {
        const src = (char.albums && char.albums.length)
            ? char.albums
            : ((char.images || []).length ? [{ id: null, name: "默认图集", note: "", images: char.images }] : []);
        return src.map(a => ({
            id: a.id || null,
            name: (a.name || "").trim() || "未命名图集",
            note: a.note || "",
            images: (a.images || []).filter(i => i.path).map(i => ({ id: i.id || null, path: i.path, caption: i.caption || "" })),
        }));
    }

    /** 以服务端数据刷新图集，同时保留本次会话未落库的编辑现场（新建子图集 / 图内未保存图片）。
        ⚠ 整体重建会把未落库内容全部丢弃（历史缺陷：删一张图整个新建子图集消失），
        故已落库图集/图片以服务器为准、未落库条目原样合并保留 */
    function applyFreshAlbums(fresh) {
        const ctx = H.editCtx;
        if (!ctx) return;
        const local = ctx.albums || [];
        ctx.albums = buildAlbums(fresh).map(fa => {
            const lo = local.find(a => a.id && +a.id === +fa.id);
            if (!lo) return fa;
            return Object.assign({}, fa, { images: fa.images.concat((lo.images || []).filter(i => !i.id)) });
        }).concat(local.filter(a => !a.id));
        // 封面：本地仍指向现存图片则保留（可能尚未落库），否则以服务端为准
        const paths = new Set(ctx.albums.flatMap(a => a.images).map(i => i.path).filter(Boolean));
        if (!ctx.formCover || !paths.has(ctx.formCover)) ctx.formCover = fresh.cover || null;
    }

    /** 单个子图集编辑块 HTML（名称 / 备注 / 上传 / 图片网格，含拖拽把手） */
    function albumBlockHTML(al, ai, formCover) {
        const isCover = p => p && p === formCover;
        const imgItems = al.images.map((im, i) =>
            `<div class="img-manage-item${isCover(im.path) ? " cover-item" : ""}" data-ai="${ai}" data-im="${i}" style="width:170px">` +
            (isCover(im.path) ? '<span class="cover-tag">封面</span>' : "") +
            '<span class="drag-handle img-drag-handle" title="拖拽调整图片顺序">⣿</span>' +
            `<img src="${imgUrl(im.path)}" onerror="imgErr(this)">` +
            `<input class="inp" style="font-size:12px;padding:4px 8px" placeholder="图注（如：战斗形态）" value="${esc(im.caption || "")}" data-cap="${im.id || "s" + i}">` +
            '<div class="flex gap-1">' +
            '<button type="button" class="btn btn-outline btn-xs" data-cover="1">设为封面</button>' +
            '<button type="button" class="btn btn-danger btn-xs" data-del="1">删除</button></div></div>').join("");
        return '<div class="album-block" data-ai="' + ai + '">' +
            '<div class="album-head">' +
            '<span class="drag-handle" title="拖拽调整子图集顺序">⣿</span>' +
            `<input class="inp album-name-inp" maxlength="50" value="${esc(al.name)}" title="子图集名称（不能为空）">` +
            '<span class="album-head-btns">' +
            '<button type="button" class="btn btn-outline btn-xs album-note-btn" title="编辑图集备注说明">📝 备注</button>' +
            '<button type="button" class="btn btn-danger btn-xs album-del" title="删除该子图集（图片随之一并移入回收站）">删除图集</button>' +
            '</span></div>' +
            `<div class="album-note-area${al.note ? "" : " hidden"}">` +
            `<textarea class="inp album-note-ta" maxlength="500" rows="2" placeholder="图集主题介绍（选填，最多可输入 500 字）">${esc(al.note)}</textarea>` +
            `<div class="text-xs text-muted note-counter">${(al.note || "").length} / 500</div></div>` +
            '<div class="flex gap-2 my-2">' +
            '<button type="button" class="btn btn-outline btn-xs al-upload">⬆ 上传图片（入本图集）</button>' +
            '<button type="button" class="btn btn-outline btn-xs al-upload-cover">⬆ 上传并设为封面</button></div>' +
            '<div class="album-imgs flex gap-3" style="flex-wrap:wrap">' +
            (al.images.length ? imgItems : '<div class="text-sm text-muted" style="width:100%">该子图集尚未上传图片</div>') +
            '</div></div>';
    }

    /** 渲染编辑弹窗内图集管理区（多子图集块 + 子图集间拖拽） */
    function renderAlbums() {
        const ctx = H.editCtx;
        if (!ctx) return;
        const box = $("#e-albums", ctx.mask);
        if (!box) return;
        box.innerHTML = ctx.albums.length
            ? ctx.albums.map((al, ai) => albumBlockHTML(al, ai, ctx.formCover)).join("")
            : '<div class="text-sm text-muted" style="padding:8px 0">暂无子图集，点击上方「＋ 新建子图集」创建分组（名称不能为空）。</div>';
        $$(".album-block", box).forEach(block => bindAlbumBlock(block));
        bindAlbumSort(box);
    }

    /** 绑定单个子图集块事件（名称 / 备注计数 / 删除 / 上传 / 图内图片） */
    function bindAlbumBlock(block) {
        const ctx = H.editCtx;
        if (!ctx) return;
        const ai = +block.dataset.ai;
        const al = ctx.albums[ai];
        if (!al) return;
        // 重命名：名称不能为空
        $(".album-name-inp", block).onchange = () => {
            const v = $(".album-name-inp", block).value.trim();
            if (!v) { toast("子图集名称不能为空", "error"); $(".album-name-inp", block).value = al.name; return; }
            al.name = v;
            markDirty();
        };
        // 备注开关（折叠/展开）
        $(".album-note-btn", block).onclick = () => {
            const area = $(".album-note-area", block);
            area.classList.toggle("hidden");
            if (!area.classList.contains("hidden")) $(".album-note-ta", block).focus();
        };
        // 备注输入：实时剩余字数计数器 + 保存时超限校验
        const ta = $(".album-note-ta", block), cnt = $(".note-counter", block);
        if (ta && cnt) {
            const upd = () => { cnt.textContent = ta.value.length + " / 500"; };
            ta.addEventListener("input", upd);
            ta.onchange = () => {
                if (ta.value.length > 500) { toast("图集备注最多可输入 500 字", "error"); ta.value = al.note; }
                else { al.note = ta.value; upd(); markDirty(); }
            };
        }
        // 删除子图集：二次确认，图片随图集移入回收站（保存后生效）
        $(".album-del", block).onclick = async () => {
            const v = await qmodal({
                title: "删除子图集确认",
                html: "<p>确定删除子图集「" + esc(al.name) + "」吗？</p><p class='text-sm text-muted'>图集内图片将随图集一并移入回收站，可在「图集回收站」中恢复。</p>",
                buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "删除", value: 1, type: "danger" }],
            });
            if (v !== 1) return;
            ctx.albums.splice(ai, 1);
            if (ctx.formCover && al.images.some(i => i.path === ctx.formCover)) ctx.formCover = null;
            renderAlbums();
            markDirty();
            toast("子图集已移入回收站，保存后生效", "ok");
        };
        // 上传（入本图集）
        $(".al-upload", block).onclick = () => pickAndUpload(false, al);
        $(".al-upload-cover", block).onclick = () => pickAndUpload(true, al);
        bindAlbumImages(block, al);
    }

    /** 绑定图集内图片事件（图注 / 设封面 / 软删 → 回收站 / 图内拖拽排序） */
    function bindAlbumImages(block, al) {
        const ctx = H.editCtx;
        if (!ctx) return;
        const imgsBox = $(".album-imgs", block);
        if (!imgsBox) return;
        // 图注修改：已有图即时保存到后端，新建暂存本地
        $$("[data-cap]", imgsBox).forEach(inp => {
            inp.onchange = async () => {
                const item = al.images[+inp.closest("[data-im]").dataset.im];
                if (!item) return;
                item.caption = inp.value;
                if (item.id) {
                    try {
                        await api("/api/images/" + item.id, { method: "PUT", body: { caption: item.caption } });
                        toast("图注已更新", "ok");
                    } catch (e) { toast(e.message, "error"); }
                } else markDirty();
            };
        });
        // 设为封面：已有角色即时调后端（携带当前编辑状态 id——封面只写入所属状态，不影响其他状态）；新建角色暂存
        $$("[data-cover]", imgsBox).forEach(b => b.onclick = async () => {
            const item = al.images[+b.closest("[data-im]").dataset.im];
            if (!item) return;
            ctx.formCover = item.path;
            if (ctx.char) {
                try {
                    await api(API_CHARS + "/" + ctx.char.id + "/cover",
                        { method: "POST", body: { path: item.path, state_id: ctx.stateId } });
                    toast("封面已更新（仅当前状态）", "ok");
                } catch (e) { toast(e.message, "error"); }
            }
            renderAlbums();
        });
        // 删除图片：软删除移入图集回收站（磁盘文件保留，可恢复 / 彻底删除）
        $$("[data-del]", imgsBox).forEach(b => b.onclick = async () => {
            const idx = +b.closest("[data-im]").dataset.im;
            const item = al.images[idx];
            if (!item) return;
            const v = await qmodal({
                title: "删除图片确认",
                html: "<p>确定把这张图片移出图集吗？</p><p class='text-sm text-muted'>图片将移入图集回收站，可在编辑页「图集回收站」中恢复。</p>",
                buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "删除", value: 1, type: "danger" }],
            });
            if (v !== 1) return;
            if (item.id) {
                try {
                    await api("/api/images/" + item.id, { method: "DELETE" });
                    toast("图片已移入图集回收站", "ok");
                } catch (e) { toast(e.message, "error"); return; }
            }
            // 本地同步删除，不整表重取图集：
            // ⚠ 此前删除已有图片后用服务端数据整体重建 ctx.albums，会把本次编辑会话
            //   尚未落库的子图集（新建图集及其图片、改名/备注/排序）全部丢弃——
            //   表现为「删除一张图片，整个子图集消失」。
            al.images.splice(idx, 1);
            // 封面回退同步：后端已自动回退为首图集首图，本地按剩余图片同口径计算
            if (ctx.formCover === item.path) {
                ctx.formCover = ctx.albums.flatMap(a => a.images).map(i => i.path).find(Boolean) || null;
            }
            renderAlbums();
            markDirty();
        });
        bindImageSort(imgsBox, al);
    }

    /** 子图集间拖拽排序（保存后按数组顺序写 sort_order） */
    function bindAlbumSort(box) {
        const ctx = H.editCtx;
        if (!ctx) return;
        let src = null;
        box.addEventListener("dragstart", (e) => {
            const h = e.target.closest(".album-head .drag-handle");
            if (!h) return;
            src = h.closest(".album-block");
            src.classList.add("dragging-row");
        });
        box.addEventListener("dragover", (e) => {
            if (!src) return;
            const target = e.target.closest(".album-block");
            if (!target || target === src) return;
            e.preventDefault();
            const rect = target.getBoundingClientRect();
            const before = e.clientY < rect.top + rect.height / 2;
            box.insertBefore(src, before ? target : target.nextSibling);
        });
        box.addEventListener("drop", (e) => {
            if (!src) return;
            e.preventDefault();
            ctx.albums = $$(".album-block", box).map(b => ctx.albums[+b.dataset.ai]);
            markDirty();
            renderAlbums();
        });
        box.addEventListener("dragend", () => {
            if (src) src.classList.remove("dragging-row");
            src = null;
        });
    }

    /** 图集内图片拖拽排序（同一子图集内调整顺序） */
    function bindImageSort(imgsBox, al) {
        const ctx = H.editCtx;
        if (!ctx) return;
        let src = null;
        imgsBox.addEventListener("dragstart", (e) => {
            const h = e.target.closest(".img-drag-handle");
            if (!h) return;
            src = h.closest(".img-manage-item");
            src.classList.add("dragging-row");
        });
        imgsBox.addEventListener("dragover", (e) => {
            if (!src) return;
            const target = e.target.closest(".img-manage-item");
            if (!target || target === src) return;
            e.preventDefault();
            e.stopPropagation();
            const rect = target.getBoundingClientRect();
            const before = e.clientX < rect.left + rect.width / 2;
            imgsBox.insertBefore(src, before ? target : target.nextSibling);
        });
        imgsBox.addEventListener("drop", (e) => {
            if (!src) return;
            e.preventDefault();
            e.stopPropagation();
            al.images = $$(".img-manage-item", imgsBox).map(it => al.images[+it.dataset.im]);
            markDirty();
            renderAlbums();
        });
        imgsBox.addEventListener("dragend", () => {
            if (src) src.classList.remove("dragging-row");
            src = null;
        });
    }

    /** 新建子图集弹窗（名称非空校验） */
    async function addAlbumModal() {
        const ctx = H.editCtx;
        if (!ctx) return;
        let nameInp = null;
        const v = await qmodal({
            title: "新建子图集",
            html: '<label class="lbl">子图集名称<span class="help-q" style="margin-left:6px" title="名称必填；备注可在创建后于图集块内补充（最多 500 字）">?</span></label>' +
                  '<input class="inp" id="na-name" maxlength="50" placeholder="必填，如：冬季立绘、日常服饰、战斗形态">',
            onMount(panel) { nameInp = $("#na-name", panel); if (nameInp) setTimeout(() => nameInp.focus(), 60); },
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                {
                    text: "创建", value: 1, type: "gold",
                    validate(panel) {
                        if (!$("#na-name", panel).value.trim()) { toast("子图集名称不能为空", "error"); return false; }
                        return true;
                    },
                },
            ],
        });
        if (v !== 1) return;
        const nm = (nameInp ? nameInp.value : "").trim();
        ctx.albums.push({ id: null, name: nm || "未命名图集", note: "", images: [] });
        renderAlbums();
        markDirty();
        toast("子图集已创建，可上传图片", "ok");
    }

    /** 图集回收站管理区：列出已删子图集/图片，支持恢复 / 彻底删除 */
    async function openAlbumRecycle() {
        const ctx = H.editCtx;
        if (!ctx || !ctx.char) { toast("请先保存档案，再管理图集回收站", "info"); return; }
        let data;
        try { data = await api(API_CHARS + "/" + ctx.char.id + "/recycle-gallery"); }
        catch (e) { toast(e.message, "error"); return; }
        const albums = data.albums || [], images = data.images || [];
        const rowHtml = (kind, id, inner) =>
            '<div class="rec-row" data-at="' + kind + '" data-id="' + id + '">' + inner +
            '<span style="flex:1"></span>' +
            '<button type="button" class="btn btn-outline btn-xs" data-r="1">恢复</button>' +
            '<button type="button" class="btn btn-danger btn-xs" data-p="1">彻底删除</button></div>';
        const html =
            '<div style="max-height:52vh;overflow:auto">' +
            (albums.length
                ? albums.map(a => rowHtml("a", a.id,
                    '<span style="font-weight:600">📁 ' + esc(a.name) + '</span>' +
                    '<span class="text-xs text-muted">（' + a.img_count + ' 张图 · ' + esc(a.deleted_at || "") + '）</span>')).join("")
                : "") +
            (images.length
                ? images.map(im => rowHtml("i", im.id,
                    '<img src="' + imgUrl(im.path) + '" style="width:36px;height:36px;object-fit:cover;border-radius:4px">' +
                    '<span class="text-xs">' + esc(im.caption || "（无图注）") + '</span>')).join("")
                : "") +
            (!albums.length && !images.length ? '<div class="text-sm text-muted" style="padding:8px 0">回收站暂无内容</div>' : "") +
            '</div>';
        await qmodal({
            title: "图集回收站（恢复 / 彻底删除）",
            wide: true,
            html,
            buttons: [{ text: "关闭", value: 0, type: "ghost" }],
            onMount(panel) {
                const doAction = async (btn, restore) => {
                    const row = btn.closest(".rec-row");
                    const ids = [+row.dataset.id];
                    const body = row.dataset.at === "a"
                        ? { album_ids: ids, image_ids: [] }
                        : { album_ids: [], image_ids: ids };
                    const url = API_CHARS + "/" + ctx.char.id + "/recycle-gallery/" + (restore ? "restore" : "purge");
                    try {
                        if (!restore) {
                            const c = await qmodal({
                                title: "彻底删除确认",
                                html: "<p>确定彻底删除吗？相关磁盘图片文件将一并清除，无法恢复。</p>",
                                buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "彻底删除", value: 1, type: "danger" }],
                            });
                            if (c !== 1) return;
                        }
                        await api(url, { method: "POST", body });
                        toast(restore ? "已恢复" : "已彻底删除", "ok");
                        row.remove();
                        // 同步编辑区图集状态
                        // ⚠ 必须携带当前编辑状态：不带 state 会拉到默认状态数据，
                        //   把编辑现场错误替换成另一套图集（后续保存将误删本状态全部子图集）
                        const fresh = await api(API_CHARS + "/" + ctx.char.id +
                            (ctx.stateId ? "?state=" + ctx.stateId : ""));
                        applyFreshAlbums(fresh);
                        renderAlbums();
                    } catch (e) { toast(e.message, "error"); }
                };
                $$("[data-r]", panel).forEach(b => b.onclick = () => doAction(b, true));
                $$("[data-p]", panel).forEach(b => b.onclick = () => doAction(b, false));
            },
        });
    }

    /** 选择文件并上传（asCover：上传成功后同时设为封面；al：上传归入的目标子图集） */
    function pickAndUpload(asCover, al) {
        const ctx = H.editCtx;
        if (!ctx) return;
        const inp = document.createElement("input");
        inp.type = "file";
        inp.accept = "image/jpeg,image/png,image/gif,image/webp";
        // 先挂到文档再触发 click：部分浏览器会忽略脱离文档的 file input 的点击，导致不弹文件选择框
        inp.style.display = "none";
        document.body.appendChild(inp);
        inp.onchange = async () => {
            const file = inp.files[0];
            inp.remove();
            if (!file) return;
            toast("正在上传并压缩图片…", "info");
            try {
                const r = await uploadFile(file, {
                    sub: "characters",
                    character_id: ctx.char ? ctx.char.id : undefined,
                    album_id: al && al.id ? al.id : undefined,
                    state_id: ctx.stateId || undefined,   // 编辑非默认状态时图片必须归属当前状态
                });
                const item = { id: r.image_id || null, path: r.path, caption: "" };
                // 归入目标子图集；无目标时归入首个（无任何图集则自动建「默认图集」）
                let target = al;
                if (!target) {
                    if (!ctx.albums.length) ctx.albums.push({ id: null, name: "默认图集", note: "", images: [] });
                    target = ctx.albums[0];
                }
                target.images.push(item);
                // 上传后自动入图集；若档案尚无封面则自动设为封面（仅当前编辑状态）
                if (!ctx.formCover || asCover) {
                    ctx.formCover = r.path;
                    if (ctx.char) {
                        await api(API_CHARS + "/" + ctx.char.id + "/cover",
                            { method: "POST", body: { path: r.path, state_id: ctx.stateId } });
                    }
                }
                renderAlbums();
                markDirty();
                toast(asCover ? "上传完成，已设为封面" : "图片已上传并压缩保存", "ok");
            } catch (e) {
                toast(e.message, "error");
            }
        };
        inp.click();
    }

    /* ---- 草稿：脏标记 + 自动保存 + 恢复 ---- */
    function markDirty() {
        if (!H.editCtx) return;
        H.editCtx.dirty = true;
        H.editCtx.dirtySeq = (H.editCtx.dirtySeq || 0) + 1;   // 序号：供 flushDraft 防止「飞行中的成功回调误清新修改」
        setDraftStatus("✎ 有修改，停止输入后自动保存", "pend");
        clearTimeout(H.editCtx.timer);
        H.editCtx.timer = setTimeout(flushDraft, 900);   // 停止输入 900ms 后自动保存
    }
    /** 草稿保存状态提示（展示于故事分支区顶部，三态：待保存/保存中/已保存·失败） */
    function setDraftStatus(text, cls) {
        if (!H.editCtx) return;
        const el = $("#e-draft-status", $(".modal-panel", H.editCtx.mask) || H.editCtx.mask);
        if (el) { el.textContent = text; el.className = "draft-status" + (cls ? " " + cls : ""); }
    }
    function collectDraft() {
        const ctx = H.editCtx, root = ctx.mask, p = $(".modal-panel", root) || root;
        if (!ctx.char && ctx.snapCurrentState) ctx.snapCurrentState();   // 新建态：先把当前 DOM 回存到当前状态快照
        const brRows = $$("#br-list .branch-ed-row", p);
        const story_branches = brRows.map(r => ({
            id: +(r.dataset.bid || 0) || null,
            title: $(".branch-title-inp", r).value.trim(),
            content: $(".br-ta", r).value,
        }));
        const data = {
            name: $("#e-name", p).value.trim(),
            intro: $("#e-intro", p).value,
            story: brRows[0] ? $(".br-ta", brRows[0]).value : "",   // 兼容旧字段：取第一个分支内容
            story_branches,
            status: $("#e-status", p).value,
            pinned: $("#e-pin", p).checked,
            // 档案编号：留空 = 后端置 NULL（显示回退角色 ID）；填写须为正整数
            archive_no: $("#e-arch-no", p).value.trim() || null,
            tags: $$(".tag-chip.on", p).map(c => +c.dataset.id),
            groups: $$(".group-chip.on", p).map(c => +c.dataset.id),
            // 绑定：世界观为角色级（全部状态共享）；故事合集为状态级（含出场身份 role_tag）
            world_ids: $$(".world-chip.on", p).map(c => +c.dataset.id),
            collections: $$(".col-chip.on", p).map(c => ({
                collection_id: +c.dataset.id,
                role_tag: $(".col-role-sel", c) ? $(".col-role-sel", c).value : "",
            })),
            attrs: $$("#attr-list .attr-row", p).map(r => ({
                key: $(".attr-key", r).value,
                value: $(".attr-val", r).value,
            })),
            // 人际关系（单向好感度）：留空的好感度保存时按默认 50 落库（含指向状态）
            affections: ctx.aff.map(a => ({
                id: a.id, to_id: a.to_id, to_state_id: a.to_state_id || null,
                value: a.value, note: a.note || "", rel_group: a.rel_group || "其他",
            })),
            // 人际关系分组展示顺序（状态维度；随草稿与保存全链路携带）
            aff_group_order: (ctx.affGroupOrder || []).filter(x => typeof x === "string"),
            // 多子图集全量结构（含已有 id，供草稿恢复与保存同步）
            albums: ctx.albums.map(al => ({
                id: al.id,
                name: al.name,
                note: al.note || "",
                images: al.images.map(im => ({ id: im.id, path: im.path, caption: im.caption || "" })),
            })),
            // 兼容旧字段：扁平新图（仅未落库的）
            images: ctx.albums.flatMap(al => al.images.filter(i => !i.id)).map(i => ({ path: i.path, caption: i.caption || "" })),
            cover: ctx.formCover,
        };
        if (!ctx.char) {
            // 新建态：全部状态（各自独立的简介/生存状态/标签/分组/属性/分支/图集/好感/封面）
            // 随档案一并提交，后端按序建状态并落库（不传时后端按单默认状态创建，旧行为不变）
            data.states = ctx.states.map(s => {
                const sp = s.snap || {};
                return {
                    name: s.name,
                    is_default: s.is_default || 0,
                    intro: sp.intro || "",
                    status: sp.status && STATUS_MAP[sp.status] ? sp.status : "alive",
                    tags: sp.tags || [],
                    groups: sp.groups || [],
                    collections: sp.collections || [],
                    attrs: sp.attrs || [],
                    story_branches: (sp.branches || []).map(b => ({ id: null, title: b.title || "", content: b.content || "" })),
                    albums: sp.albums || [],
                    affections: sp.affections || [],
                    aff_group_order: sp.affGroupOrder || [],
                    cover: sp.cover || null,
                };
            });
        }
        return data;
    }
    /** 草稿落库（失败时指数退避重试最多 3 次；内容始终保留在页面与数据模型中，不会因失败丢失）。
        返回 Promise<boolean>：本次落库是否成功（供状态切换前「先保存再切换」等待判定）。
        丢脏竞态防护：以 dirtySeq 快照判定——POST 飞行期间若又发生 markDirty（序号已变），
        成功回调不得把新修改的脏标记清掉（否则该次修改不会再被自动保存，且状态栏误显「已保存」） */
    function flushDraft() {
        if (!H.editCtx || !H.editCtx.dirty) return Promise.resolve(false);
        const seq = H.editCtx.dirtySeq = (H.editCtx.dirtySeq || 0) + 1;
        setDraftStatus("⟳ 正在自动保存…", "saving");
        const payload = collectDraft();
        return api("/api/drafts/" + H.editCtx.draftKey, { method: "POST", body: payload }).then(() => {
            if (!H.editCtx) return true;
            if (H.editCtx.dirtySeq === seq) {   // 飞行期间无新修改：干净收尾
                H.editCtx.dirty = false;
                H.editCtx._draftRetry = 0;
                setDraftStatus("✓ 已自动保存 " + new Date().toTimeString().slice(0, 8), "ok");
            } else {                          // 飞行期间又有新修改：保留脏标记，交由新定时器继续自动保存
                setDraftStatus("✎ 有修改，停止输入后自动保存", "pend");
            }
            return true;
        }).catch(() => {
            if (!H.editCtx) return false;
            H.editCtx._draftRetry = (H.editCtx._draftRetry || 0) + 1;
            if (H.editCtx._draftRetry <= 3) {
                setDraftStatus("⚠ 自动保存失败，第 " + H.editCtx._draftRetry + " 次重试…", "err");
                clearTimeout(H.editCtx.timer);
                H.editCtx.timer = setTimeout(flushDraft, 3000 * H.editCtx._draftRetry);
            } else {
                setDraftStatus("⚠ 自动保存失败，内容仍在页面，请稍后手动保存", "err");
            }
            return false;
        });
    }
    /** 用草稿内容填充表单 */
    function fillEditForm(d) {
        const ctx = H.editCtx, p = $(".modal-panel", ctx.mask) || ctx.mask;
        if (d.name !== undefined) $("#e-name", p).value = d.name || "";
        if (d.intro !== undefined) $("#e-intro", p).value = d.intro || "";
        if (Array.isArray(d.story_branches) && d.story_branches.length) {
            ctx.branches = d.story_branches.map(b => ({ id: b.id || null, title: b.title || "", content: b.content || "", _k: ++ctx.brK }));
            if (ctx.renderBranches) ctx.renderBranches();
        } else if (d.story != null && d.story !== "") {
            ctx.branches = [{ id: null, title: "", content: d.story, _k: ++ctx.brK }];
            if (ctx.renderBranches) ctx.renderBranches();
        }
        if (d.status) { $("#e-status", p).value = STATUS_MAP[d.status] ? d.status : "alive"; syncStatusSegUI(p); }
        $("#e-pin", p).checked = !!d.pinned;
        if (d.archive_no !== undefined && $("#e-arch-no", p)) $("#e-arch-no", p).value = d.archive_no || "";
        $$(".tag-chip", p).forEach(c => c.classList.toggle("on", (d.tags || []).includes(+c.dataset.id)));
        $$(".group-chip", p).forEach(c => c.classList.toggle("on", (d.groups || []).includes(+c.dataset.id)));
        if (H.editCtx) H.editCtx.refreshSelCounts && H.editCtx.refreshSelCounts();
        // 恢复绑定草稿：世界观（角色级）+ 故事合集（状态级，含出场身份下拉）
        if (Array.isArray(d.world_ids)) {
            $$(".world-chip", p).forEach(c => c.classList.toggle("on", d.world_ids.includes(+c.dataset.id)));
        }
        if (Array.isArray(d.collections)) {
            $$(".col-chip", p).forEach(c => {
                const cb = d.collections.find(x => +x.collection_id === +c.dataset.id);
                c.classList.toggle("on", !!cb);
                const rs = $(".col-role-sel", c);
                if (rs) rs.value = cb ? (cb.role_tag || "") : "";
            });
        }
        if (Array.isArray(d.attrs) && d.attrs.length) {
            const list = $("#attr-list", p);
            list.innerHTML = d.attrs.map(a => attrRowHTML(a.key || "", a.value || "")).join("");
            // 重新绑定属性行事件（删除按钮 + 拖拽抓手）
            $$(".attr-row", list).forEach(row => {
                $(".attr-del", row).onclick = () => {
                    row.remove();
                    if (!$$(".attr-row", list).length) showAttrEmpty(list);
                    markDirty();
                };
                const handle = $(".drag-handle", row);
                if (handle) {
                    handle.draggable = true;
                    handle.addEventListener("dragstart", () => row.classList.add("dragging-row"));
                    handle.addEventListener("dragend", () => row.classList.remove("dragging-row"));
                }
            });
        }
        // 恢复人际关系草稿数据
        if (Array.isArray(d.affections)) {
            // 草稿仅存 to_state_id；状态名缺失时由 charMap 兜底推导（保证恢复后徽标显示）
            const stNameOf = (a) => {
                if (a.to_state_name) return a.to_state_name;
                const info = ctx.charMap[a.to_id];
                const sts = (info && info.states) || [];
                return (sts.find(s => Number(s.id) === Number(a.to_state_id)) || {}).name || null;
            };
            ctx.aff = d.affections.map(a => ({
                id: a.id, to_id: a.to_id, to_state_id: a.to_state_id || null,
                value: a.value, note: a.note || "", rel_group: a.rel_group || "其他",
                created_at: a.created_at || null,
                to_state_name: stNameOf(a),
                _t: a.created_at ? new Date(String(a.created_at).replace(" ", "T")).getTime() : Date.now(),
                _k: ++ctx.affK,
            }));
            ctx.affExpanded = ctx.aff.length <= 5;
            ctx.affCollapsed.clear(); ctx.affManualOpen.clear();   // 载入新现场（切状态/恢复草稿），折叠状态回默认
            // 分组展示顺序：草稿携带则还原（旧草稿无该字段时保留服务端已存顺序），撤销栈清空
            if (Array.isArray(d.aff_group_order)) {
                ctx.affGroupOrder = d.aff_group_order.filter(x => typeof x === "string");
            }
            ctx.affOrderUndo = []; ctx.affOrderRedo = [];
            ctx.affSort = "manual";
            if (ctx.renderAffEdit) ctx.renderAffEdit();
        }
        if (Array.isArray(d.albums)) {
            ctx.albums = d.albums.map(a => ({
                id: a.id || null,
                name: (a.name || "").trim() || "未命名图集",
                note: a.note || "",
                images: (a.images || []).filter(i => i.path).map(i => ({ id: i.id || null, path: i.path, caption: i.caption || "" })),
            }));
        } else if (Array.isArray(d.images) && d.images.length) {
            ctx.albums = [{ id: null, name: "默认图集", note: "", images: d.images.map(i => ({ id: null, path: i.path, caption: i.caption || "" })) }];
        }
        if (d.cover !== undefined) ctx.formCover = d.cover;
        // 新建态多状态草稿恢复：还原虚拟状态列表与各状态快照，并把默认状态应用到表单
        if (!ctx.char && Array.isArray(d.states) && d.states.length && ctx.applyStateSnap) {
            ctx.stateK = 0;
            ctx.states = d.states.map(s => ({
                key: "n" + (++ctx.stateK), id: null,
                name: s.name || "默认状态", is_default: s.is_default ? 1 : 0,
                snap: {
                    intro: s.intro || "", status: s.status || "alive",
                    tags: s.tags || [], groups: s.groups || [],
                    collections: s.collections || [],
                    attrs: s.attrs || [],
                    branches: s.story_branches || [], albums: s.albums || [],
                    affections: s.affections || [], affGroupOrder: s.aff_group_order || [],
                    cover: s.cover || null,
                },
            }));
            const cur = ctx.states.find(s => s.is_default) || ctx.states[0];
            ctx.stateKey = cur.key;
            ctx.stateName = cur.name;
            ctx.applyStateSnap(cur);
            if (ctx.refreshEditStateUI) ctx.refreshEditStateUI();
        }
        renderAlbums();
        H.editCtx.dirty = false;
        toast("已恢复上次编辑的草稿", "info");
    }

    /* ---- 保存 ---- */
    /** 删除某角色全部状态的编辑草稿（编辑期间切换状态会按状态分键留存多份；含旧版不分键的遗留 char_<id>） */
    function deleteAllCharDrafts(ctxObj) {
        const keys = [ctxObj.draftKey];
        if (ctxObj.char) {
            keys.push("char_" + ctxObj.char.id);
            (ctxObj.states || []).forEach(s => { if (s.id != null) keys.push("char_" + ctxObj.char.id + "_s" + s.id); });
        }
        keys.forEach(k => api("/api/drafts/" + k, { method: "DELETE" }).catch(() => {}));
    }
    async function saveEdit() {
        const ctx = H.editCtx;
        const p = $(".modal-panel", ctx.mask) || ctx.mask;
        const name = $("#e-name", p).value.trim();
        if (!name) {
            toast("角色名称为必填项", "error");
            const nameReq = $("#e-name", p);
            openGrpOf(nameReq);   // 基本信息组收起时先展开，否则 focus() 无效
            nameReq.focus();
            return;
        }
        // 档案编号校验：填写时必须为正整数（留空 = 回退角色 ID）
        const archNoRaw = $("#e-arch-no", p).value.trim();
        if (archNoRaw && (!/^\d+$/.test(archNoRaw) || parseInt(archNoRaw, 10) <= 0)) {
            toast("档案编号需为正整数，或留空使用角色 ID", "warn");
            const archInp = $("#e-arch-no", p);
            openGrpOf(archInp);
            archInp.focus();
            return;
        }
        const body = collectDraft();
        if (ctx.stateId) body.state_id = ctx.stateId;   // 保存到当前编辑的角色状态（多状态隔离）
        const firstAlImg = body.albums && body.albums.length ? body.albums.flatMap(a => a.images)[0] : null;
        if (!body.cover && firstAlImg) body.cover = firstAlImg.path;   // 新建且无封面时用第一张图
        try {
            let id;
            if (ctx.char) {
                await api(API_CHARS + "/" + ctx.char.id, { method: "PUT", body }, "char-save");
                id = ctx.char.id;
                toast("角色档案已保存", "ok");
            } else {
                const r = await api(API_CHARS, { method: "POST", body }, "char-save");
                id = r.id;
                toast("角色档案已创建", "ok");
            }
            // 清理草稿并关闭：编辑期间切换过状态会按状态分键留存多份草稿，全部删除
            // （否则其他状态的陈旧草稿遗留，下次打开会误弹「发现未保存的草稿」）
            deleteAllCharDrafts(ctx);
            H.editCtx.dirty = false;
            closeEdit();
            await loadData();
            openChar(id, undefined, ctx.stateId || undefined);   // 保存后直接打开新档案查看（停留在所编辑的状态）
        } catch (e) {
            toast(e.message, "error");
            // 角色名重名等名称校验失败：聚焦并全选名称输入框，红框警示便于快速改名
            const msg = String(e.message || "");
            if (msg.includes("已被现有档案占用") || msg.includes("已存在同名角色")) {
                const nameInp = $("#e-name", p);
                if (nameInp) {
                    openGrpOf(nameInp);
                    nameInp.focus();
                    try { nameInp.select(); } catch (_) { /* 旧浏览器 */ }
                    nameInp.classList.add("inp-error");
                    setTimeout(() => nameInp.classList.remove("inp-error"), 8000);
                }
            }
        }
    }

    /** 关闭编辑弹窗（已确认无未保存修改时使用） */
    function closeEdit() {
        if (!H.editCtx) return;
        const mask = H.editCtx.mask;
        if (H.editCtx._interceptor) document.removeEventListener("mousedown", H.editCtx._interceptor, true);
        clearTimeout(H.editCtx.timer);
        window.SHORTCUT_HANDLERS.save = null;   // 解除 Ctrl+S 保存快捷键
        H.editCtx = null;
        closeModal(mask);
    }

    /** 尝试关闭编辑弹窗：存在未保存修改时给出三选一确认 */
    async function tryCloseEdit() {
        if (!H.editCtx) return;
        if (!H.editCtx.dirty) { closeEdit(); return; }
        const v = await qmodal({
            title: "有未保存的修改",
            html: "<p>当前档案还有未保存的修改内容。</p>" +
                  "<p class='text-sm text-muted'>· 保存草稿：保留本次修改，下次打开时可恢复<br>" +
                  "· 放弃修改：丢弃本次修改并继续关闭<br>· 继续编辑：回到编辑弹窗</p>",
            buttons: [
                { text: "继续编辑", value: 2, type: "ghost" },
                { text: "放弃修改", value: 0, type: "danger" },
                { text: "保存草稿", value: 1, type: "primary" },
            ],
        });
        if (v === 2) return;
        if (v === 1) {
            await api("/api/drafts/" + H.editCtx.draftKey, { method: "POST", body: collectDraft() }).catch(() => {});
            toast("草稿已保存，下次打开该档案时可恢复", "ok");
            H.editCtx.dirty = false;
            closeEdit();
        } else if (v === 0) {
            deleteAllCharDrafts(H.editCtx);   // 放弃修改：本次会话切换状态时按状态留存的多份草稿一并丢弃
            H.editCtx.dirty = false;
            closeEdit();
        }
    }

    /* ================= 十三、删除档案（软删除 → 回收站，可恢复） ================= */

    async function confirmDeleteChar(char) {
        if (!window.EDIT_MODE) return;
        const v = await qmodal({
            title: "移入回收站确认",
            html: '<div class="warn-box mb-3">📦 角色将被<b>移入回收站</b>，数据不会丢失，可在回收站中恢复或彻底删除。</div>' +
                  `<p>确定将角色档案「<b>${esc(char.name)}</b>」移入回收站吗？</p>` +
                  '<p class="text-sm text-muted">该角色的标签、分组、属性与关联人物关系会一并暂时收起；' +
                  '恢复角色时，双方都在库的关系将自动恢复。标签本身不会进入回收站。</p>',
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                { text: "移入回收站", value: 1, type: "danger" },
            ],
        });
        if (v !== 1) return;
        try {
            await api(API_CHARS + "/" + char.id, { method: "DELETE" }, "char-del");
            toast("已移入回收站，可在「回收站」页面恢复", "ok");
            closeDrawer();
            await loadData();
        } catch (e) { toast(e.message, "error"); }
    }

    /* ================= 十四、批量操作 ================= */

    function enterBatch() {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，请先切换到编辑模式", "warn"); return; }
        st.batch = true;
        st.sel.clear();
        batchBar.classList.add("show");
        render();
    }
    function exitBatch() {
        st.batch = false;
        st.sel.clear();
        batchBar.classList.remove("show");
        render();
    }
    function updateBatchUI() {
        batchCountEl.textContent = st.sel.size;
        $$(".char-card", galleryEl).forEach(card => {
            const id = +card.dataset.id;
            card.classList.toggle("selected-card", st.sel.has(id));
            const chk = $(".char-card-check", card);
            if (chk) chk.checked = st.sel.has(id);
        });
    }
    function batchSelIds() { return [...st.sel]; }

    /** 批量单选弹窗：返回选中值（取消返回 null） */
    async function batchPickValue(title, chips) {
        return new Promise(resolve => {
            const mask = openModal({
                title,
                html: `<div class="chips-row">${chips}</div>`,
                onMount(panel) {
                    $$(".chip[data-v]", panel).forEach(c => c.onclick = () => {
                        const on = c.classList.toggle("on");
                        if (on) $$(".chip[data-v]", panel).forEach(x => { if (x !== c) x.classList.remove("on"); });
                    });
                    $(".modal-foot", panel.parentNode).innerHTML =
                        '<button class="btn btn-outline btn-sm" id="bp-cancel">取消</button>' +
                        '<button class="btn btn-sm" id="bp-ok">确定</button>';
                    $("#bp-cancel").onclick = () => { closeModal(mask); resolve(null); };
                    $("#bp-ok").onclick = () => {
                        const on = $(".chip.on[data-v]", panel);
                        if (!on) { toast("请先选择一个选项", "warn"); return; }
                        const v = on.dataset.v;
                        closeModal(mask);
                        resolve(isNaN(+v) ? v : +v);
                    };
                },
            });
            mask.addEventListener("mousedown", e => { if (e.target === mask) { closeModal(mask); resolve(null); } });
            const c = $(".modal-close", mask);   // ✕ 关闭同样需要 resolve，避免调用方永久挂起
            if (c) c.onclick = () => { closeModal(mask); resolve(null); };
        });
    }

    /** 批量操作统一执行器 */
    async function runBatch(action, extra) {
        const ids = batchSelIds();
        if (!ids.length) { toast("未选择任何角色，请先勾选角色卡片", "warn"); return; }
        try {
            await api("/api/batch", { method: "POST", body: { ids, action, ...extra } }, "batch-op");
            toast("批量操作完成", "ok");
            await loadData();
            // 刷新后保留仍存在的选中项
            const alive = new Set(st.chars.map(c => c.id));
            st.sel = new Set(ids.filter(id => alive.has(id)));
            updateBatchUI();
        } catch (e) { toast(e.message, "error"); }
    }

    async function batchTagsFlow() {
        const mode = await qmodal({
            title: "批量标签",
            html: "<p>为选中角色统一添加或移除某个标签。</p>",
            buttons: [
                { text: "取消", value: null, type: "ghost" },
                { text: "移除标签", value: "remove", type: "danger" },
                { text: "添加标签", value: "add", type: "primary" },
            ],
        });
        if (!mode) return;
        const tagId = await batchPickValue("选择要" + (mode === "add" ? "添加" : "移除") + "的标签",
            st.tags.map(t => `<span class="chip" data-v="${t.id}">${esc(t.name)}</span>`).join("") ||
            '<span class="text-sm text-muted">暂无标签，请先在编辑器中新建</span>');
        if (tagId === null || tagId === undefined) return;
        await runBatch(mode === "add" ? "add_tag" : "remove_tag", { tag_id: tagId });
    }

    async function batchGroupsFlow() {
        const mode = await qmodal({
            title: "批量分组",
            html: "<p>将选中角色统一加入或移出某个故事分组。</p>",
            buttons: [
                { text: "取消", value: null, type: "ghost" },
                { text: "移出分组", value: "remove", type: "danger" },
                { text: "加入分组", value: "add", type: "primary" },
            ],
        });
        if (!mode) return;
        const gid = await batchPickValue("选择目标分组",
            st.groups.map(g => `<span class="chip" data-v="${g.id}">${esc(g.name)}</span>`).join("") ||
            '<span class="text-sm text-muted">暂无分组，请先创建故事分组</span>');
        if (gid === null || gid === undefined) return;
        await runBatch(mode === "add" ? "add_group" : "remove_group", { group_id: gid });
    }

    async function batchStatusFlow() {
        const s = await batchPickValue("批量修改状态",
            [["alive", "存活"], ["dead", "死亡"], ["missing", "失踪"], ["unknown", "未知"]]
                .map(([k, v]) => `<span class="chip" data-v="${k}">${v}</span>`).join(""));
        if (s === null || s === undefined) return;
        await runBatch("set_status", { status: s });
    }

    async function batchDeleteFlow() {
        const ids = batchSelIds();
        if (!ids.length) { toast("未选择任何角色，请先勾选角色卡片", "warn"); return; }
        const v = await qmodal({
            title: "批量删除确认",
            html: '<div class="warn-box strong mb-3">⚠ 删除操作不可恢复！</div>' +
                  `<p>即将删除 <b>${ids.length}</b> 名角色档案，其图集、属性、关联关系将被级联删除。</p>`,
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                { text: `确认删除 ${ids.length} 名角色`, value: 1, type: "danger" },
            ],
        });
        if (v !== 1) return;
        try {
            const r = await api("/api/batch", { method: "POST", body: { ids, action: "delete" } }, "batch-op");
            toast(r.msg || "批量删除完成", "ok");
            exitBatch();
            await loadData();
        } catch (e) { toast(e.message, "error"); }
    }

    /* ================= 十六、拖拽排序（编辑模式，非批量） ================= */

    /* ---- 可拖性判定：所有排序只在「无筛选的完整视图」下开放 ----
       S1 修复：筛选/搜索/星标/虚拟组视图下 st.chars 是子集，整段重编号会静默
       打乱全局顺序 —— 前端显式禁用并给出原因，后端再做全集校验兜底。 */
    /** 除「当前所在分组」以外的筛选是否启用（组内排序要求组条件之外无其他筛选） */
    function otherFiltersActive() {
        return !!(st.filters.q || st.filters.tags.size || st.filters.status ||
                  st.filters.collections.size || st.filters.worlds.size ||
                  st.filters.starred || st.filters.multistate || st.filters.stateName);
    }
    /** 当前视图是否允许发起拖拽：返回 null=允许；否则返回给用户看的禁用原因 */
    function dragBlockReason() {
        if (st.batch) return "批量选择模式下不可拖拽排序";
        if (st.hscroll) return "横廊视图不支持拖拽排序";
        if (st.view === "storygroups") {
            if (!st.groupStack.active) {
                if (hasFilters()) return "分组总览带筛选时不可拖拽：清除筛选后可调整分组顺序";
                return null;   // 分组间排序（gstack）
            }
            if (st.groupStack.virtual)
                return "「未分配故事分组」是筛选视图：拖拽会打乱首页全局顺序，已停用";
            if (otherFiltersActive())
                return "分组内带筛选时不可拖拽：请先清除搜索/标签等筛选";
            return null;       // 组内排序（gmember）
        }
        if (hasFilters()) return "筛选视图下拖拽会打乱全局顺序，已停用：清除筛选后可调整";
        return null;           // 首页全局排序（char）
    }
    /** 置顶守卫：置顶角色始终排在最前（ORDER BY pinned DESC），禁止拖拽跨越该边界 */
    function pinViolation(order) {
        let seenFree = false;
        for (const id of order) {
            const c = st.chars.find(x => x.id === id);
            if (!c) continue;
            if (c.pinned) { if (seenFree) return true; }
            else seenFree = true;
        }
        return false;
    }

    /* ---- 拖拽视口边缘自动滚动：卡片拖到视口上/下边缘时页面平滑跟随滚动 ----
       · 速度 = 边缘深度比例的缓入曲线（越深入边缘越快，浅入慢速防误触）
       · 滚动导致内容位移后立即补一次命中排序，保证被拖卡片实时跟随、始终可见
       · lastX 供命中判定使用：纵向覆盖的多张卡中取横向最近者（瀑布流/多列防跨列误判） */
    const DRAG_SCROLL = { edgeUp: 96, edgeDown: 84, maxSpeed: 16, raf: 0, lastY: -1, lastX: -1 };

    /** 命中排序：把被拖卡插入命中卡前/后（dragover 与自动滚动共用）
        ① X 向参与命中：纵向覆盖的卡里取横向最近者（修复瀑布流/多列只看 Y 的跨列误判）
        ② 末位兜底：光标越过全部卡片下缘（画廊底部空白）→ 视为「移到最后一位」
        ③ 幂等守卫：已在目标相邻位则不搬运，避免反复 insertBefore 触发重排抖动 */
    function dragMoveReorder(clientY, clientX) {
        if (st.dragSrc === null) return;
        const isG = st.dragKind === "gstack";
        const cards = $$(isG ? ".gstack-card" : ".char-card", galleryEl);
        const keyOf = c => (isG ? c.dataset.gid : c.dataset.id);
        let target = null, bestDx = Infinity;
        for (const c of cards) {
            if (keyOf(c) == st.dragSrc) continue;
            if (isG && c.dataset.virtual === "1") continue;   // 不越过固定的虚拟组
            const r = c.getBoundingClientRect();
            if (clientY < r.top || clientY >= r.bottom) continue;
            const dx = (clientX == null) ? 0 :
                (clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0);
            if (dx < bestDx) { bestDx = dx; target = c; }
        }
        if (!target && clientX != null) {   // 末位兜底：找当前可见的最下方卡
            let last = null, lastBottom = -1;
            for (const c of cards) {
                if (keyOf(c) == st.dragSrc) continue;
                if (isG && c.dataset.virtual === "1") continue;
                const bottom = c.getBoundingClientRect().bottom;
                if (clientY >= bottom && bottom > lastBottom) { last = c; lastBottom = bottom; }
            }
            target = last;
        }
        if (!target) return;
        const rect = target.getBoundingClientRect();
        const before = clientY < rect.top + rect.height / 2;
        const srcSel = isG ? '.gstack-card[data-gid="' + st.dragSrc + '"]'
                           : '.char-card[data-id="' + st.dragSrc + '"]';
        const src = $(srcSel, galleryEl);
        if (!src || src === target) return;
        const already = before ? (src.nextElementSibling === target)
                               : (target.nextElementSibling === src);
        cards.forEach(c => c.classList.remove("drag-over"));
        target.classList.add("drag-over");
        if (!already) galleryEl.insertBefore(src, before ? target : target.nextSibling);
    }

    /** 自动滚动主循环：随拖拽全程运行，离开边缘自然减速为 0 */
    function dragAutoScrollTick() {
        if (st.dragSrc === null) { DRAG_SCROLL.raf = 0; return; }
        const y = DRAG_SCROLL.lastY, x = DRAG_SCROLL.lastX;
        const vh = window.innerHeight;
        let speed = 0;
        if (y >= 0 && y <= vh) {
            const upDepth = DRAG_SCROLL.edgeUp - y;              // 进入上缘区的深度（px）
            const dnDepth = y - (vh - DRAG_SCROLL.edgeDown);     // 进入下缘区的深度（px）
            if (upDepth > 0) {
                speed = -Math.pow(upDepth / DRAG_SCROLL.edgeUp, 1.4) * DRAG_SCROLL.maxSpeed;
            } else if (dnDepth > 0) {
                speed = Math.pow(dnDepth / DRAG_SCROLL.edgeDown, 1.4) * DRAG_SCROLL.maxSpeed;
            }
        }
        if (speed !== 0) {
            const before = window.scrollY;
            // behavior:"instant" 绕过 html 的 scroll-behavior:smooth：
            // 平滑动画会让 scrollY 延迟更新，导致补排序永远不触发、且动画互相打断拖慢滚速。
            // 防御：个别旧浏览器不识别 "instant" 枚举会抛 TypeError —— 若不捕获，异常会跳过
            // 函数末尾的 requestAnimationFrame，rAF 滚动链就此断裂（表现为拖拽中完全不自动滚动）
            try {
                window.scrollBy({ top: speed, left: 0, behavior: "instant" });
            } catch (_) {
                window.scrollBy(0, speed);
            }
            if (window.scrollY !== before) dragMoveReorder(y, x);   // 滚动生效后立即补排序（不依赖浏览器 dragover 节流）
        }
        DRAG_SCROLL.raf = requestAnimationFrame(dragAutoScrollTick);
    }
    function dragAutoScrollStart() {
        DRAG_SCROLL.lastY = -1; DRAG_SCROLL.lastX = -1;
        if (!DRAG_SCROLL.raf) DRAG_SCROLL.raf = requestAnimationFrame(dragAutoScrollTick);
    }
    function dragAutoScrollStop() {
        if (DRAG_SCROLL.raf) { cancelAnimationFrame(DRAG_SCROLL.raf); DRAG_SCROLL.raf = 0; }
        DRAG_SCROLL.lastY = -1; DRAG_SCROLL.lastX = -1;
    }

    /* 手柄模式（对齐标签/分组管理弹窗的 [data-drag] 方案）：
       仅 ⠿ 手柄可发起拖拽 —— 消除「整卡可拖」与卡内标签/分组 chip 点击的手势冲突 */
    galleryEl.addEventListener("mousedown", (e) => {
        const h = e.target.closest(".char-drag-handle");
        if (!h) return;
        if (window.EDIT_MODE && !st.batch && dragBlockReason() === null) {
            const card = h.closest(".char-card");
            if (card) card.draggable = true;
        }
    });

    galleryEl.addEventListener("dragstart", (e) => {
        if (!window.EDIT_MODE || st.batch) return;
        const reason = dragBlockReason();
        if (reason) { e.preventDefault(); toast(reason, "warn"); return; }
        // 故事分组一级页：拖动分组卡片排序（虚拟组固定不可拖动）
        if (st.view === "storygroups" && !st.groupStack.active) {
            const gcard = e.target.closest(".gstack-card");
            if (!gcard || gcard.dataset.virtual === "1") return;
            st.dragKind = "gstack"; st.dragGid = null;
            st.dragSrc = +gcard.dataset.gid;
            st.dragCommitted = false;
            st.dragOrigOrder = $$(".gstack-card", galleryEl)
                .filter(c => c.dataset.virtual !== "1").map(c => +c.dataset.gid);
            st.suppressClick = true;
            setTimeout(() => (st.suppressClick = false), 120);   // 拖拽结束后短暂抑制 click
            gcard.classList.add("dragging");
            e.dataTransfer.effectAllowed = "move";
            try { e.dataTransfer.setData("text/plain", String(gcard.dataset.gid)); } catch (_) { /* IE 兜底 */ }
            dragAutoScrollStart();
            return;
        }
        const card = e.target.closest(".char-card");
        if (!card) return;
        // 分组二级页拖动 = 组内独立排序；其余走全局/首页排序
        st.dragKind = st.view === "storygroups" && st.groupStack.active ? "gmember" : "char";
        st.dragGid = st.dragKind === "gmember" && !st.groupStack.virtual ? st.groupStack.gid : null;
        st.dragSrc = +card.dataset.id;
        st.dragCommitted = false;
        st.dragOrigOrder = $$(".char-card", galleryEl).map(c => +c.dataset.id);
        st.suppressClick = true;
        setTimeout(() => (st.suppressClick = false), 120);   // 拖拽结束后短暂抑制 click
        card.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("text/plain", String(card.dataset.id)); } catch (_) { /* IE 兜底 */ }
        dragAutoScrollStart();
    });
    galleryEl.addEventListener("dragover", (e) => {
        if (st.dragSrc === null) return;
        e.preventDefault();   // 允许在卡片区域放置（drop）
    });
    /* 关键：光标位置监听必须挂在 document 级 ——
       拖到视口顶部时命中的是吸顶导航 #topbar（sticky, z-index:90, 高度可换行至 132px，
       完全覆盖 96px 上缘触发区），事件冒泡链不经过 galleryEl；
       若只监听 galleryEl，lastY 冻结在导航下沿，向上自动滚动永不触发（下缘无遮挡故正常）。
       document 级监听覆盖所有命中目标，位置记录与命中排序在任何元素上都持续生效。 */
    document.addEventListener("dragover", (e) => {
        if (st.dragSrc === null) return;
        e.preventDefault();           // 全程保持「可放置」光标，避免顶部区域出现禁止符号
        DRAG_SCROLL.lastY = e.clientY;
        DRAG_SCROLL.lastX = e.clientX;
        dragMoveReorder(e.clientY, e.clientX);
    });
    galleryEl.addEventListener("drop", async (e) => {
        if (st.dragSrc === null) return;
        e.preventDefault();
        st.dragCommitted = true;   // 正常 drop：dragend 不再做「取消还原」
        if (st.dragKind === "gstack") {
            $$(".gstack-card", galleryEl).forEach(c => c.classList.remove("drag-over"));
            const ids = $$(".gstack-card", galleryEl)
                .filter(c => c.dataset.virtual !== "1").map(c => +c.dataset.gid);
            // 顺序未变化（拖回原位/原紧邻落点）：不保存、不提示成功
            const orig = st.dragOrigOrder || [];
            const groupsChanged = !(orig.length === ids.length && orig.every((v, i) => v === ids[i]));
            if (groupsChanged) {
                try {
                    const r = await api("/api/groups/reorder",
                        { method: "POST", body: { ids } }, "home-reorder");
                    // 以后端权威顺序回写（空分组不在 order 中，保持原相对序殿后）
                    const pos = new Map((r.order || ids).map((id, i) => [id, i]));
                    st.groups.sort((a, b) =>
                        (pos.has(a.id) ? pos.get(a.id) : Number.MAX_SAFE_INTEGER) -
                        (pos.has(b.id) ? pos.get(b.id) : Number.MAX_SAFE_INTEGER));
                    renderGroupStack();
                    toast("分组排序已保存", "ok");
                } catch (err) {
                    renderGroupStack();   // 失败回滚：按 st.groups 重绘还原
                    toast(err.message, "error");
                }
            }
            st.dragSrc = null; st.dragKind = null;
            return;
        }
        $$(".char-card", galleryEl).forEach(c => c.classList.remove("drag-over"));
        const order = $$(".char-card", galleryEl).map(c => +c.dataset.id);
        const orig = st.dragOrigOrder || [];
        const charsChanged = !(orig.length === order.length && orig.every((v, i) => v === order[i]));
        if (!charsChanged) {   // 未发生有效排序：仅清理拖拽状态
            st.dragSrc = null; st.dragKind = null;
            return;
        }
        const isGmember = st.dragKind === "gmember" && st.dragGid != null;
        // 置顶守卫：仅作用于首页全局排序（全局展示序 ORDER BY pinned DESC，置顶必须最前）。
        // 组内排序是独立的 cg.sort_order 维度——列表展示（组内独立序优先，无冲突才回退置顶/全局序）
        // 与后端保存均不按置顶排列，套用全局守卫会对「置顶角色不在组内最前」的分组形成死锁：
        // 该组内任何拖拽都会被判定违规（用户被迫逐个取消置顶才能排序）。
        if (!isGmember && pinViolation(order)) {
            render();   // st.chars 未动，render 即还原
            toast("置顶角色始终排在最前：请先在编辑弹窗取消置顶，再调整其后的顺序", "warn");
            st.dragSrc = null; st.dragKind = null;
            return;
        }
        const url = isGmember ? "/api/groups/" + st.dragGid + "/members/reorder"
                              : "/api/characters/reorder";
        try {
            const r = await api(url, { method: "POST", body: { ids: order } }, "home-reorder");
            // 成功：以后端权威顺序回写并重绘（所见即所存，兼容任何服务端归一化结果）
            const pos = new Map((r.order || order).map((id, i) => [id, i]));
            st.chars.sort((a, b) =>
                (pos.has(a.id) ? pos.get(a.id) : Number.MAX_SAFE_INTEGER) -
                (pos.has(b.id) ? pos.get(b.id) : Number.MAX_SAFE_INTEGER));
            render();
            toast(isGmember ? "组内排序已保存" : "首页排序已保存", "ok");
        } catch (err) {
            if (err && err.locked) { toast("上一次排序仍在保存中，请稍后再拖", "warn"); }
            else {
                render();   // 失败回滚：st.chars 仍是保存前顺序，重绘即还原 DOM
                toast(err.message + "（排序未保存，已恢复原顺序）", "error");
            }
        }
        st.dragSrc = null; st.dragKind = null;
    });
    galleryEl.addEventListener("dragend", () => {
        dragAutoScrollStop();   // 显式停掉自动滚动循环（拖拽中断/取消也走这里）
        const wasActive = st.dragSrc !== null, committed = st.dragCommitted;
        st.dragSrc = null; st.dragKind = null; st.dragGid = null;
        $$(".char-card, .gstack-card", galleryEl).forEach(c => c.classList.remove("dragging", "drag-over"));
        $$(".char-card", galleryEl).forEach(c => (c.draggable = false));   // 手柄模式：用完即关
        // N3 修复：ESC 取消 / 在画廊外松手（drop 未触发）→ 还原为拖拽前顺序
        if (wasActive && !committed) {
            if (st.view === "storygroups" && !st.groupStack.active) renderGroupStack();
            else render();
        }
    });


    return {
        openTagManager,
        openGroupManager,
        openCharOrderManager,
        openEdit,
        collectDraft,
        confirmDeleteChar,
        enterBatch,
        exitBatch,
        updateBatchUI,
        batchSelIds,
        runBatch,
        batchTagsFlow,
        batchGroupsFlow,
        batchStatusFlow,
        batchDeleteFlow,
        dragBlockReason,
    };
};
