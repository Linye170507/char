/* ====================================================================
   home-tools.js —— 首页独立工具模块（自 app.js 按功能拆分）
   · 批量角色拼接图 generateCollage
   · 档案完成度雷达 openCompletenessRadar（详情抽屉调用）
   · 资料完成度仪表盘 openCompletenessDashboard
   · 首页完成度速览卡 initCompletenessWidget / refreshCompletenessWidget
   · 角色对比 openCompareModal
   · 档案集合书导出 exportCollectionBook（单张长图）
   依赖（common.js 全局）：api / toast / openModal / closeModal / $ / $$ /
     escapeHtml / imgUrl / imgErr / DEFAULT_IMG；页面级：html2canvas / echarts。
   宿主能力（app.js 状态与回调）经 HomeTools.init(...) 注入：
     getChars() → 首页角色摘要列表；apiChars → 角色API前缀；
     openEdit(char) / openChar(id) → 跳编辑器 / 打开档案抽屉。
   ==================================================================== */

window.HomeTools = (() => {
    "use strict";

    const esc = escapeHtml;
    const C = { getChars: () => [], apiChars: "/api/characters",
                openEdit: () => {}, openChar: () => {} };

    /** 宿主能力注入（app.js 启动时调用一次） */
    function init(host) { Object.assign(C, host); }

    let collageUrl = null;   // 拼接图 objectURL（跨次导出复用与释放，替代 base64 进 DOM）

    async function generateCollage(ids) {
        if (!window.EDIT_MODE) return;
        if (!ids.length) { toast("未选择任何角色，请先勾选角色卡片", "warn"); return; }
        if (ids.length > 200) {
            toast("一次最多拼接 200 名角色，以免生成超大图片造成浏览器卡顿", "warn");
            return;
        }
        const chars = C.getChars().filter(c => ids.includes(c.id));
        if (!chars.length) { toast("所选角色不存在，请刷新后重试", "warn"); return; }
        toast(`正在合成拼接图（共 ${chars.length} 名角色，数量多时需稍候）…`, "info");

        // 加载全部立绘（失败自动使用默认占位图，容错）
        const loadImg = (src) => new Promise(res => {
            const im = new Image();
            im.crossOrigin = "anonymous";
            im.onload = () => res(im);
            im.onerror = () => { im.src = DEFAULT_IMG; im.onerror = null; };
            im.src = src;
        });
        const imgs = await Promise.all(chars.map(c => loadImg(imgUrl(c.cover_eff || c.cover))));

        // 网格排布：列数 = ceil(sqrt(n))，自动适配 2×2 / 3×3 等
        const n = chars.length;
        const cols = Math.min(n, Math.ceil(Math.sqrt(n)));   // 列数
        const rows = Math.ceil(n / cols);                    // 行数
        // 大数量时自动收缩单元格尺寸，控制画布总像素量（保证导出性能，同时维持清晰度）
        let cellW = 560, cellH = 700, gap = 36, pad = 48, headH = 120;
        if (n > 60) { cellW = 400; cellH = 500; gap = 24; pad = 40; headH = 100; }
        else if (n > 12) { cellW = 480; cellH = 600; gap = 30; pad = 44; headH = 110; }
        const imgH = cellH - Math.round(cellH * 0.27);       // 立绘区高度（名字条占约 27%）
        const nameOff = Math.round(cellH * 0.157);           // 名字条上沿偏移
        const nameH = Math.round(nameOff * 0.56);            // 名字条高度
        const nameInset = Math.round(cellW * 0.0786);        // 名字条左右内缩
        const nameFont = nameOff >= 100 ? 28 : (nameOff >= 90 ? 25 : 22);
        const W = pad * 2 + cols * cellW + (cols - 1) * gap;
        const H = pad * 2 + headH + rows * cellH + (rows - 1) * gap;

        const canvas = document.createElement("canvas");
        canvas.width = W; canvas.height = H;
        const ctx2 = canvas.getContext("2d");
        // 档案纸底色（非纯白，沿用系统米白纸感）
        ctx2.fillStyle = "#faf6ea";
        ctx2.fillRect(0, 0, W, H);
        // 顶部标题条
        ctx2.fillStyle = "#4a3520";
        ctx2.font = "bold 34px 'PingFang SC','Microsoft YaHei',sans-serif";
        ctx2.textAlign = "center";
        ctx2.fillText((window.SETTINGS.system_name || "角色档案展柜系统") + " · 角色合集", W / 2, pad + 52);
        ctx2.fillStyle = "#8d7c60";
        ctx2.font = "20px 'PingFang SC','Microsoft YaHei',sans-serif";
        ctx2.fillText(`共 ${n} 名角色 · 本地档案`, W / 2, pad + 88);

        const roundRect = (x, y, w, h, r) => {
            ctx2.beginPath();
            ctx2.moveTo(x + r, y);
            ctx2.arcTo(x + w, y, x + w, y + h, r);
            ctx2.arcTo(x + w, y + h, x, y + h, r);
            ctx2.arcTo(x, y + h, x, y, r);
            ctx2.arcTo(x, y, x + w, y, r);
            ctx2.closePath();
        };
        chars.forEach((c, i) => {
            const col = i % cols, row = Math.floor(i / cols);
            const x = pad + col * (cellW + gap);
            const y = pad + headH + row * (cellH + gap);
            // 单元纸卡底
            ctx2.fillStyle = "#fdf9ef";
            roundRect(x, y, cellW, cellH, 24);
            ctx2.fill();
            ctx2.strokeStyle = "#c8b78f"; ctx2.lineWidth = 3;
            roundRect(x, y, cellW, cellH, 24);
            ctx2.stroke();
            // 立绘（保持比例 contain 居中；图片尺寸异常时跳过绘制，容错）
            const im = imgs[i];
            const m = Math.round(cellW * 0.06);
            const maxW = cellW - m * 2, maxH = imgH;
            if (im.width && im.height) {
                const sc = Math.min(maxW / im.width, maxH / im.height);
                const dw = im.width * sc, dh = im.height * sc;
                ctx2.drawImage(im, x + (cellW - dw) / 2, y + m + (maxH - dh) / 2, dw, dh);
            }
            // 底部名字条（档案标签风格）
            ctx2.fillStyle = "#7a5c3a";
            roundRect(x + nameInset, y + cellH - nameOff, cellW - nameInset * 2, nameH, 12);
            ctx2.fill();
            ctx2.fillStyle = "#fdf8ec";
            ctx2.font = `bold ${nameFont}px 'PingFang SC','Microsoft YaHei',sans-serif`;
            ctx2.fillText(truncateText(ctx2, c.name || "未命名角色", cellW - nameInset * 2 - 24),
                x + cellW / 2, y + cellH - nameOff + nameH / 2 + nameFont * 0.35);
        });

        // toBlob + objectURL：避免数十 MB base64 字符串进 DOM（大画布低端机卡顿根因）
        const blob = await new Promise(res => canvas.toBlob(res, "image/png"));
        if (collageUrl) { URL.revokeObjectURL(collageUrl); }   // 释放上一次导出的 URL
        collageUrl = URL.createObjectURL(blob);
        const fname = window.safeFileName((window.SETTINGS.system_name || "角色档案") + "_角色拼接图", "角色拼接图") + ".png";
        openModal({
            title: "批量拼接图预览",
            html: `<div class="text-center"><img src="${collageUrl}" style="max-width:100%;max-height:64vh;border-radius:6px;box-shadow:var(--shadow-md)"></div>` +
                  `<div class="text-xs text-muted text-center mt-3">${cols} × ${rows} 网格排布 · ${n} 名角色 · 点击下方按钮保存 PNG</div>`,
            onMount(panel) {
                $(".modal-foot", panel.parentNode).innerHTML =
                    `<a class="btn btn-gold btn-sm" download="${fname}" href="${collageUrl}" id="collage-dl">⬇ 下载 PNG</a>`;
                $("#collage-dl", panel.parentNode).addEventListener("click", () => {
                    setTimeout(() => URL.revokeObjectURL(collageUrl), 30000);   // 下载触发后延迟释放
                }, { once: true });
            },
        });
    }
    /** 文本超宽截断加省略号 */
    function truncateText(c2d, text, maxW) {
        let t = text;
        while (c2d.measureText(t).width > maxW && t.length > 1) t = t.slice(0, -2) + "…";
        return t;
    }

    function openCompletenessRadar(char) {
        const { dims, score, missing } = window.computeProfileCompleteness(char);
        const DIM_LABEL = Object.fromEntries(window.COMPLETENESS_DIMS);
        const GO_EDIT = { intro: "简介", story: "故事", tags: "标签",
                          groups: "故事分组", relations: "人际关系", gallery: "图集", attrs: "属性" };
        const list = window.COMPLETENESS_DIMS.map(([k, label]) => {
            const v = dims[k];
            const mark = v === 1 ? '<span style="color:#3d8b5e">✔</span>'
                : '<span style="color:#a89a86">✘ 缺失</span>';
            const go = missing.includes(k)
                ? '<button type="button" class="btn btn-outline btn-xs ev-go-edit" data-dim="' + k + '">去补充 →</button>'
                : "";
            return '<div class="ev-check-row"><span>' + (DIM_LABEL[k] || k) + '</span>' + mark + go + '</div>';
        }).join("");
        openModal({
            title: "📊 档案完成度 · " + (char.name || "未命名角色"),
            wide: true,
            html: '<div class="flex gap-3" style="flex-wrap:wrap;align-items:flex-start">' +
                    '<div id="radar-box" style="width:320px;height:300px;"></div>' +
                    '<div style="flex:1;min-width:220px;">' +
                        '<div class="text-center" style="font-size:34px;font-weight:800;color:var(--brown-d)">' + score + '</div>' +
                        '<div class="text-xs text-muted text-center mb-2">完成度总分（七维均值 ×100）</div>' + list + '</div>' +
                  '</div>',
            onMount: (panel) => {
                if (typeof echarts !== "undefined") {
                    const chart = echarts.init($("#radar-box", panel));
                    chart.setOption({
                        radar: { indicator: window.COMPLETENESS_DIMS.map(([k, l]) => ({ name: l, max: 1 })),
                                 radius: 90, axisName: { color: "#8a7150", fontSize: 11 } },
                        series: [{ type: "radar",
                            data: [{ value: window.COMPLETENESS_DIMS.map(([k]) => dims[k]),
                                     areaStyle: { color: "rgba(185,138,62,.35)" }, itemStyle: { color: "#b98a3e" } }],
                        }],
                    });
                }
                $$(".ev-go-edit", panel).forEach(b => {
                    b.onclick = () => { closeModal(panel.parentNode); C.openEdit(char); };
                });
            },
        });
    }

    async function openCompletenessDashboard() {
        let r;
        try { r = await api(C.apiChars + "/completeness"); }
        catch (e) { toast(e.message, "error"); return; }
        const byId = new Map((C.getChars() || []).map(c => [c.id, c]));
        openModal({
            title: "📊 资料完成度仪表盘",
            wide: true,
            html:
                '<div class="flex items-center gap-2 mb-3" style="flex-wrap:wrap">' +
                    '<span class="text-sm">全员平均 <b>' + r.avg + '</b> 分 · 共 ' + r.characters.length + ' 名角色（升序：最缺先补）</span>' +
                    '<input type="text" id="comp-search" class="inp inp-sm" style="margin-left:auto;width:220px;text-align:left" placeholder="🔍 搜索角色名称…" />' +
                '</div>' +
                '<div style="max-height:56vh;overflow:auto;">' +
                r.characters.map(c =>
                    '<div class="comp-row" data-name="' + escapeHtml((c.name || "").toLowerCase()) + '">' +
                        '<span class="comp-name aff-link" data-goto="' + c.id + '">' + escapeHtml(c.name) + '</span>' +
                        '<span class="comp-bar"><span class="comp-bar-fill" style="width:' + c.score + '%"></span></span>' +
                        '<span class="text-xs text-muted" style="width:44px;text-align:right">' + c.score + '</span>' +
                        '<span class="comp-miss">' + (c.missing || []).map(m =>
                            '<span class="comp-miss-badge">' + escapeHtml(r.dims[m] || m) + '</span>').join("") +
                            ((c.missing || []).length ? "" : '<span style="color:#3d8b5e">✔ 齐备</span>') + '</span>' +
                        '<button type="button" class="btn btn-outline btn-xs comp-go" data-goto="' + c.id + '">去补充</button>' +
                    '</div>').join("") +
                '<div id="comp-empty" class="text-sm text-muted" style="display:none;text-align:center;padding:28px 0">未找到匹配的角色</div>' +
                '</div>',
            onMount: (panel) => {
                $$(".comp-go", panel).forEach(b => {
                    b.onclick = () => {
                        const c = byId.get(+b.dataset.goto);
                        closeModal(panel.parentNode);
                        if (c) C.openEdit(c);
                        else toast("该角色数据未加载，请刷新首页后重试", "warn");
                    };
                });
                $$(".comp-name", panel).forEach(el => {
                    el.style.cursor = "pointer";
                    el.onclick = () => {
                        const c = byId.get(+el.dataset.goto);
                        closeModal(panel.parentNode);
                        if (c) C.openChar(c.id);
                    };
                });
                /* 名称搜索：数据已全量返回，纯前端子串过滤（不区分大小写），零请求开销 */
                const search = $("#comp-search", panel);
                const rows = $$(".comp-row", panel);
                const empty = $("#comp-empty", panel);
                if (search) search.oninput = () => {
                    const q = (search.value || "").trim().toLowerCase();
                    let shown = 0;
                    rows.forEach(el => {
                        const hit = !q || (el.dataset.name || "").indexOf(q) >= 0;
                        el.style.display = hit ? "" : "none";
                        if (hit) shown++;
                    });
                    if (empty) empty.style.display = shown ? "none" : "";
                };
            },
        });
    }

    async function openCompareModal() {
        const opts = [];
        (C.getChars() || []).filter(c => !c.deleted).forEach(c => {
            (c.states || [{ id: 0, name: "默认状态" }]).forEach(s => {
                opts.push('<option value="' + c.id + '|' + s.id + '">' +
                    esc(c.name || "未命名角色") + "（" + esc(s.name || "默认状态") + "）</option>");
            });
        });
        if (opts.length < 2) { toast("至少需要两个角色/状态才能对比", "warn"); return; }
        openModal({
            title: "⚖ 角色对比",
            xwide: true,
            html:
                '<div class="flex items-center gap-2 mb-3" style="flex-wrap:wrap">' +
                    '<select id="cmp-a" class="inp inp-sm" style="max-width:220px">' + opts.join("") + "</select>" +
                    '<span class="text-muted">vs</span>' +
                    '<select id="cmp-b" class="inp inp-sm" style="max-width:220px">' + opts.join("") + "</select>" +
                    '<button type="button" class="btn btn-outline btn-sm" id="cmp-go">开始对比</button>' +
                '</div>' +
                '<div id="cmp-body"><div class="text-sm text-muted">选择两个对象后点击「开始对比」。</div></div>',
            onMount: (panel) => {
                $("#cmp-go", panel).onclick = async () => {
                    const [ca, sa] = $("#cmp-a", panel).value.split("|");
                    const [cb, sb] = $("#cmp-b", panel).value.split("|");
                    const body = $("#cmp-body", panel);
                    body.innerHTML = '<div class="loading-tip">加载档案中…</div>';
                    try {
                        const [A, B] = await Promise.all([
                            api(C.apiChars + "/" + ca + (sa && sa !== "0" ? "?state=" + sa : "")),
                            api(C.apiChars + "/" + cb + (sb && sb !== "0" ? "?state=" + sb : "")),
                        ]);
                        const tagsOf = (c) => (c.tags || []).map(t => t.name);
                        const inter = tagsOf(A).filter(t => tagsOf(B).includes(t));
                        const affKeys = (c) => new Set([
                            ...(c.affections || []).map(r => String(r.to_id)),       // TA 对别人
                            ...(c.aff_in || []).map(r => String(r.from_id)),         // 别人对 TA
                        ]);
                        const affA = affKeys(A), affB = affKeys(B);
                        const nameOf = (id) => (C.getChars() || []).find(c => String(c.id) === String(id));
                        const commonAff = [...affA].filter(x => affB.has(x))
                            .map(x => (nameOf(x) || {}).name || "角色#" + x);
                        const colsOf = (c) => new Set((c.collections || []).map(x => String(x.id)));
                        const commonCols = [...colsOf(A)].filter(x => colsOf(B).has(x))
                            .map(x => ((A.collections || []).find(y => String(y.id) === x) || {}).name || "合集");
                        const row = (label, va, vb, hl) =>
                            '<tr' + (hl ? ' style="background:rgba(185,138,62,.10)"' : "") + '><th>' + label + '</th><td>' + va + '</td><td>' + vb + '</td></tr>';
                        body.innerHTML =
                            '<table class="attr-table"><thead><tr><th>维度</th><th>' + esc(A.name || "?") +
                            '</th><th>' + esc(B.name || "?") + '</th></tr></thead><tbody>' +
                            row("简介", esc((A.intro || "—")).slice(0, 80), esc((B.intro || "—")).slice(0, 80),
                                (A.intro || "") !== (B.intro || "")) +
                            row("故事字数", String((A.story_branches || []).reduce((n, b) => n + (b.content || "").length, 0)) +
                                " / " + String(((A.story || "") + "").length),
                                String((B.story_branches || []).reduce((n, b) => n + (b.content || "").length, 0)) +
                                " / " + String(((B.story || "") + "").length)) +
                            row("标签", tagsOf(A).map(esc).join("、") || "—", tagsOf(B).map(esc).join("、") || "—",
                                inter.length > 0) +
                            row("故事分组", (A.groups || []).map(g => esc(g.name)).join("、") || "—",
                                (B.groups || []).map(g => esc(g.name)).join("、") || "—") +
                            row("好感对象数", String(affA.size), String(affB.size), affA.size !== affB.size) +
                            row("共同好感对象", commonAff.length ? commonAff.map(esc).join("、") : "—",
                                "共 " + commonAff.length + " 人", commonAff.length > 0) +
                            row("登场合集", (A.collections || []).map(c => esc(c.name)).join("、") || "—",
                                (B.collections || []).map(c => esc(c.name)).join("、") || "—",
                                commonCols.length > 0) +
                            "</tbody></table>" +
                            (commonCols.length
                                ? '<div class="text-sm mt-2">🤝 共同出场合集：' + commonCols.map(esc).join("、") + '</div>'
                                : "");
                    } catch (e) {
                        body.innerHTML = '<div class="text-sm text-muted">加载失败：' + esc(e.message) + '</div>' +
                            '<pre class="text-xs text-muted" style="white-space:pre-wrap">' + esc(e.stack || "") + '</pre>';
                        console.error("对比构建失败", e);
                    }
                };
            },
        });
    }

    async function exportCollectionBook(ids) {
        if (typeof html2canvas === "undefined") {
            toast("截图组件（html2canvas）加载失败，请按 Ctrl+F5 强制刷新后重试", "error");
            return;
        }
        if (ids.length > 200) {
            toast("一次最多导出 200 名角色的集合书，请分批选择以保证生成成功", "warn");
            return;
        }
        const ts = new Date().toISOString().slice(0, 10).replace(/-/g, "");
        toast("正在生成集合书（封面页 + 目录页）…");
        // 离屏容器：所有页纵向拼接为一张长图（纯 block 版式，html2canvas 最可靠渲染模式）
        const book = document.createElement("div");
        book.style.cssText = "position:fixed;left:-9999px;top:0;width:760px;";
        document.body.appendChild(book);
        try {
            const addPage = (html) => {
                const el = document.createElement("div");
                el.className = "book-page";
                el.innerHTML = html;
                book.appendChild(el);
            };
            // 封面页
            addPage(
                '<div class="book-cover-ph">📚</div>' +
                '<div class="book-title">' + esc(window.SETTINGS.system_name || "角色档案展柜系统") + '</div>' +
                '<div class="book-sub">档案集合书 · 共 ' + ids.length + ' 名角色 · 生成于 ' + ts + '</div>');
            // 目录页（成品为单张长图无「页」概念，标注角色位次供对照）
            const names = [];
            for (const cid of ids) {
                const c = await api(C.apiChars + "/" + cid).catch(() => null);
                names.push({ id: cid, name: c ? (c.name || "未命名角色") : "角色#" + cid });
            }
            addPage(
                '<div class="book-title" style="font-size:26px">目 录</div>' +
                names.map((n, i) => '<div class="book-toc-row"><span>' + (i + 1) + '. ' + esc(n.name) + '</span>' +
                    '<span class="text-xs text-muted">第 ' + (i + 1) + ' 位角色</span></div>').join(""));
            // 每角色一页
            for (let i = 0; i < ids.length; i++) {
                toast("正在生成集合书（角色 " + (i + 1) + "/" + ids.length + "）…");
                const c = await api(C.apiChars + "/" + ids[i]).catch(() => null);
                if (!c) continue;
                const cov = c.cover || c.cover_eff || "";
                const story = (c.story_branches || []).map(b => b.title ? "【" + b.title + "】" + b.content : b.content).join("\n");
                // 超长故事显式标注截断，避免用户误以为已导出全文
                const CUT = 600;
                const storyText = story.length > CUT
                    ? story.slice(0, CUT) + "…（正文共 " + story.length + " 字，已截断，完整内容请导出档案书）"
                    : (story || "—");
                const aff = [...(c.affections || [])].map(r => (r.to_name || "?") + "：" + r.value +
                    (r.note ? "（" + r.note + "）" : "")).join("；") || "—";
                const affIn = [...(c.aff_in || [])].map(r => (r.from_name || "?") + "：" + r.value).join("；");
                // 绑定索引补齐（与档案书一致）：标签分组 / 参与的故事合集（含身份）/ 关联世界观
                const tagsLine = [(c.tags || []).map(t => t.name).join("、") || "—",
                    (c.groups || []).map(g => g.name).join("、") || "—"];
                const colsLine = (c.collections || []).map(k => k.name +
                    (k.role_tag ? "（" + ({ main: "主角", support: "配角", cameo: "路过" }[k.role_tag] || "") + "）" : "")).join("、") || "—";
                const worldsLine = (c.worlds || []).map(w => w.title).join("、") || "—";
                addPage(
                    '<div class="book-char-head"><img src="' + imgUrl(cov) + '" onerror="imgErr(this)">' +
                        '<div><div class="book-title" style="font-size:28px">' + esc(c.name || "未命名角色") + '</div>' +
                        '<div class="text-xs text-muted">完成度 ' +
                        window.computeProfileCompleteness(c).score + ' 分</div></div></div>' +
                    '<div class="book-sec">简介</div><div class="book-text">' + esc(c.intro || "—") + '</div>' +
                    '<div class="book-sec">标签与分组</div><div class="book-text">标签：' + esc(tagsLine[0]) +
                    '<br>分组：' + esc(tagsLine[1]) + '</div>' +
                    '<div class="book-sec">参与的故事合集</div><div class="book-text">' + esc(colsLine) + '</div>' +
                    '<div class="book-sec">关联世界观</div><div class="book-text">' + esc(worldsLine) + '</div>' +
                    '<div class="book-sec">人际关系</div><div class="book-text">' + esc(aff) +
                    (affIn !== "—" ? '<br>【别人对 TA】' + esc(affIn) : "") + '</div>' +
                    '<div class="book-sec">故事</div><div class="book-text">' + esc(storyText) + '</div>');
            }
            // 整册一次性截图为单张长图（异常时离屏节点必须清理，防止 DOM 残留）
            await window.forceLoadImages(book);
            const canvas = await html2canvas(book, { scale: 2, backgroundColor: "#fbf7ec", logging: false, useCORS: true });
            const blob = await new Promise(res => canvas.toBlob(res, "image/png"));
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.download = window.safeFileName("集合书_" + ts, "集合书") + ".png";
            a.href = url;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
            toast("集合书已导出为单张长图（封面页 + 目录页 + " + ids.length + " 个角色页）", "ok");
        } catch (e) {
            toast("集合书生成失败：" + (e && e.message ? e.message : "未知错误"), "error");
        } finally {
            book.remove();
        }
    }

    /* ================= 资料完成度速览卡（首页横幅右侧 #banner-comp） =================
       复用既有完成度口径：GET /api/characters/completeness 返回每个角色的七维
       打分（score 0~100）；「已完成所有资料编写」= 七维全齐，即 score === 100。
       速览卡展示：已完成角色占比（环形百分比）+ 已完成 N / M 个角色。
       app.js 的 loadData()（启动 / 保存 / 删除 / 批量 / 导入后）会调用
       refreshCompletenessWidget() 动态刷新；内置防抖合并连续刷新请求。 */
    let compTimer = null;

    function renderCompletenessWidget(r) {
        const ring = document.getElementById("banner-comp-ring");
        const pctEl = document.getElementById("banner-comp-pct");
        const sub = document.getElementById("banner-comp-sub");
        if (!ring || !pctEl || !sub) return;          // 非首页（无速览卡）直接跳过
        const list = r && Array.isArray(r.characters) ? r.characters : [];
        const total = list.length;
        const done = list.filter(c => (c.score || 0) >= 100).length;
        const pct = total ? Math.round(done * 100 / total) : 0;
        ring.style.setProperty("--comp-pct", pct);    // 驱动 conic-gradient 环形进度
        pctEl.textContent = pct + "%";
        sub.textContent = total ? "已完成 " + done + " / " + total + " 个角色" : "暂无角色档案";
    }

    async function refreshCompletenessWidget() {
        const ring = document.getElementById("banner-comp-ring");
        if (!ring) return;
        clearTimeout(compTimer);
        compTimer = setTimeout(async () => {          // 防抖：连续刷新合并为一次请求
            try { renderCompletenessWidget(await api(C.apiChars + "/completeness")); }
            catch (e) { /* 静默失败：速览卡保留上次数据，不干扰首页主流程 */ }
        }, 200);
    }

    function initCompletenessWidget() {
        const el = document.getElementById("banner-comp");
        if (!el) return;
        el.onclick = () => openCompletenessDashboard();
        el.onkeydown = (e) => {
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openCompletenessDashboard(); }
        };
    }

    return {
        init, generateCollage, truncateText, openCompletenessRadar,
        openCompletenessDashboard, openCompareModal, exportCollectionBook,
        initCompletenessWidget, refreshCompletenessWidget,
    };
})();
