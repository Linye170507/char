/* ====================================================================
   collections.js —— 故事合集模块脚本（合集列表页 + 合集阅读主页共用）
   --------------------------------------------------------------------
   功能：
     · 列表页：合集卡片（关联角色头像 / 世界观标签）、新建 / 设置 / 删除、
       拖拽排序（上限 50 个合集）
     · 阅读页：合集头部（角色→档案、世界观→资料）、章节目录、正文阅读区
     · 章节编辑：与角色故事同款富文本工具条（加粗/斜体/剧透/预览）、
       自动草稿保存与恢复、版本快照回滚、拖拽排序、回收站删除
   依赖：common.js 的 $ / $$ / api / toast / qmodal / openModal / closeModal /
        escapeHtml / imgUrl / imgErr / renderRich / applySpoilerState / foldLong
   ==================================================================== */

"use strict";

(async () => {
    // 等待公共初始化完成（系统设置、编辑模式、基础控件绑定）
    await window.commonReady;

    const listBox = $("#col-list");
    const detailBox = $("#col-detail");

    const MAX_COLLECTIONS = 50;   // 合集总数量上限
    const MAX_CHAPTERS = 1000;    // 单个合集章节上限（千章扩容：目录折叠/导出分卷配套就绪）
    const TOC_GROUP_N = 50;       // 目录分组大小（章节 > 50 时启用折叠分组渲染）
    const DOCX_VOL = 300;         // DOCX 全章合并单卷上限（超出分卷导出，与后端 DOCX_VOL_CHAPTERS 一致）
    const PDF_VOL = 500;          // PDF 打印单卷上限（超出分卷渲染，与后端 PDF_VOL_CHAPTERS 一致）

    /* ================= 公共小部件 ================= */

    /** 角色头像（有封面用图，否则文字占位）；带 data-char / data-state 便于点击跳转档案对应状态 */
    function avatarHtml(ch) {
        const name = ch.name || "?";
        const st = ch.state_id != null ? (' data-state="' + ch.state_id + '"') : "";
        if (ch.cover_eff || ch.cover) {
            return '<img class="col-avatar" data-char="' + ch.id + '"' + st + ' src="' + imgUrl(ch.cover_eff || ch.cover) +
                '" onerror="imgErr(this)" title="' + escapeHtml(name) + '">';
        }
        return '<span class="col-avatar col-avatar-ph" data-char="' + ch.id + '"' + st + ' title="' +
            escapeHtml(name) + '">' + escapeHtml(name[0]) + "</span>";
    }

    /** 出场身份标记（合集维度附属属性）：''=未设置无标签，main/support/cameo 三档浅色柔和标签 */
    const ROLE_NAMES = { main: "主角", support: "配角", cameo: "路过" };
    const ROLE_OPTS = [["", "未设置（默认）"], ["main", "主角"], ["support", "配角"], ["cameo", "路过"]];

    function roleTagHtml(tag) {
        if (!tag || !ROLE_NAMES[tag]) return "";
        return '<span class="rtag rtag-' + tag + '">' + ROLE_NAMES[tag] + "</span>";
    }

    /** 角色头像单元：头像 + 状态名子标签 + 下方出场身份小标签（未设置时仅头像） */
    function avatarCellHtml(ch) {
        return '<span class="col-avatar-cell">' + avatarHtml(ch) +
            (ch.state_name ? '<span class="col-avatar-state">' + escapeHtml(ch.state_name) + "</span>" : "") +
            roleTagHtml(ch.role_tag) + "</span>";
    }

    /** 合集封面回退链：自定义封面 > 绑定角色有效立绘（含图集首图）> 中性占位图（沿用故事分组封面约定） */
    function colCoverEff(c) {
        if (c.cover) return { src: imgUrl(c.cover), custom: true };
        const ch = (c.characters || []).find(x => x.cover_eff || x.cover);
        if (ch) return { src: imgUrl(ch.cover_eff || ch.cover), custom: false };
        return { src: DEFAULT_IMG, custom: false };
    }

    /** 合集克隆（复制绑定与世界观、章节正文；[img] 插图共享文件引用，不复制图片文件） */
    async function cloneCollection(col, onCloned) {
        if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
        const v = await qmodal({
            title: "克隆故事合集",
            html: '<p>将克隆合集「<b>' + escapeHtml(col.name || "未命名合集") + '</b>」：</p>' +
                  '<ul class="text-sm text-muted" style="padding-left:20px;line-height:1.9;">' +
                  '<li>复制名称（加「副本」）、简介、封面与角色 / 世界观绑定</li>' +
                  '<li>复制全部 ' + (col.chapter_count || 0) + ' 章正文（章节插图共享文件引用，不复制图片文件）</li>' +
                  '<li>版本快照不复制，克隆章节保存时重新起 v1</li></ul>',
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                { text: "开始克隆", value: 1, type: "primary" },
            ],
        });
        if (v !== 1) return;
        try {
            const r = await api("/api/collections/" + col.id + "/clone", { method: "POST" }, "col-clone");
            toast(r.msg || "合集已克隆", "ok");
            if (onCloned) onCloned();
        } catch (e) {
            if (e && e.locked) return;
            toast(e.message, "error");
        }
    }

    /** 世界观标签（跳转世界观资料详情页，锚点定位到对应卡片） */
    function worldTagHtml(w) {
        return '<a class="col-world-tag" href="/world#w' + w.id + '" title="跳转世界观资料详情">' +
            escapeHtml(w.title || "未命名资料") + "</a>";
    }

    /** 富文本选区包裹（setRangeText 保留 Ctrl+Z 撤销能力） */
    function wrapSelection(ta, open, close) {
        const s = ta.selectionStart, e = ta.selectionEnd;
        ta.setRangeText(open + ta.value.slice(s, e) + close, s, e, "end");
        ta.focus();
        ta.dispatchEvent(new Event("input", { bubbles: true }));
    }

    /* ================= 封面裁剪（16:9 预设比例，canvas 平移/缩放） ================= */

    /** 打开封面裁剪弹窗：图片 cover-fit 进 16:9 画布，拖动平移、滚轮/滑块缩放；
     *  确认后导出 1600×900 JPEG Blob（走上传接口），取消 / 关闭弹窗返回 null */
    /** 合集封面文件校验：JPG/PNG/WebP，单文件 ≤5MB（超限拦截提示） */
    function checkCoverFile(f) {
        const ext = (f.name.split(".").pop() || "").toLowerCase();
        if (!["jpg", "jpeg", "png", "webp"].includes(ext)) {
            toast("合集封面仅支持 JPG / PNG / WebP 格式", "warn");
            return false;
        }
        if (f.size > 5 * 1024 * 1024) {
            toast("封面图片不能超过 5MB，请压缩后重新上传", "warn");
            return false;
        }
        return true;
    }

    /* ================= 合集设置弹窗（新建 / 编辑共用） ================= */

    /* ---- 折叠分组：与「编辑角色档案 / 编辑资料条目」弹窗同构（展开态记忆于 localStorage） ---- */
    const COLSET_GRP_KEY = "oc_colset_grp";
    function colGrpDet(key, title, summaryExtra, bodyHtml) {
        let s = {};
        try { s = JSON.parse(localStorage.getItem(COLSET_GRP_KEY)) || {}; } catch (_) {}
        const openAttr = (s[key] === false) ? "" : " open";
        return '<details class="edit-grp" data-grp="' + key + '"' + openAttr + '>' +
            '<summary>' + escapeHtml(title) + (summaryExtra || "") + '<span class="chev">›</span></summary>' +
            '<div class="edit-grp-body">' + bodyHtml + '</div></details>';
    }
    /** 确保表单元素可见可聚焦：位于折叠分组内且分组收起时先展开（closed details 内 focus() 无效） */
    function openColGrpOf(el) {
        const det = el && el.closest ? el.closest("details.edit-grp") : null;
        if (det && !det.open) det.open = true;
    }

    /** 打开合集设置面板
     * @param {object|null} entry  编辑对象（新建时为 null）
     * @param {Function}    onSaved 保存成功后的回调（刷新当前页数据） */
    async function openColSettings(entry, onSaved) {
        if (!window.EDIT_MODE) {
            toast("当前为浏览模式，仅可查看，请先切换到编辑模式", "warn");
            return;
        }
        const [chars, worlds] = await Promise.all([
            api("/api/characters").catch(() => []),
            api("/api/world").catch(() => []),
        ]);
        // 绑定维度升级为「角色×角色状态」：同一角色不同状态可分别绑定、各自独立出场身份
        // key = cid_sid；entry.characters 每项含 state_id/state_name/role_tag（后端已按此维度返回）
        const bindings = new Map();
        ((entry && entry.characters) || []).forEach(c => {
            if (c.id == null) return;
            const sid = c.state_id || 0;
            bindings.set(c.id + "_" + sid, { character_id: c.id, state_id: sid, role_tag: c.role_tag || "" });
        });
        const worldSet = new Set(((entry && entry.worlds) || []).map(w => w.id));

        openModal({
            title: entry ? "合集设置" : "新建故事合集",
            wide: true,
            html:
                // ① 基本信息：名称 + 简介
                colGrpDet("base", "基本信息", "",
                    '<label class="lbl" for="cs-name">合集名称（必填）</label>' +
                    '<input id="cs-name" class="inp" maxlength="60" placeholder="例如：宿命之夜 · 正传" value="' +
                    escapeHtml((entry && entry.name) || "") + '">' +
                    '<label class="lbl" for="cs-intro" style="margin-top:12px;">简介（可选）</label>' +
                    '<textarea id="cs-intro" class="inp" rows="2" maxlength="200" placeholder="一句话介绍这个合集">' +
                    escapeHtml((entry && entry.intro) || "") + "</textarea>") +
                // ② 合集封面（上传 / 移除；保存后生效）
                colGrpDet("cover", "合集封面",
                    '<span class="help-q" style="margin-left:2px" title="可选 · 按图片原始比例自适应展示，不做固定比例裁剪；JPG / PNG / WebP，单张 ≤5MB；上传后点击保存生效">?</span>',
                    '<div class="cs-cover-box" id="cs-cover-box"></div>' +
                    '<div class="cs-cover-actions">' +
                        '<button type="button" class="btn btn-outline btn-sm" id="cs-cover-up">📤 上传 / 更换封面</button>' +
                        '<button type="button" class="btn btn-outline btn-sm" id="cs-cover-del">移除封面</button>' +
                        '<input type="file" id="cs-cover-file" accept=".jpg,.jpeg,.png,.webp" hidden>' +
                    "</div>") +
                // ③ 关联角色（角色×状态 绑定 + 出场身份 + 登场顺序拖拽）
                colGrpDet("chars", "关联角色",
                    '<span class="help-q" style="margin-left:2px" title="可复选；每个角色可设置其在该合集内的出场身份：主角 / 配角 / 路过（选填）；编辑模式下拖拽整行可调整登场顺序">?</span>',
                    '<div class="pick-box">' +
                        '<div class="pick-chips" id="cs-chars-rows"></div>' +
                        '<input class="inp pick-search" id="cs-chars-s" placeholder="搜索角色名称…">' +
                        '<label class="dim-ms" style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-size:12.5px;margin-top:6px;white-space:nowrap">' +
                        '<input type="checkbox" id="cs-chars-ms">🎭 多角色状态（≥2 套）</label>' +
                        '<div class="wc-grpbar" id="cs-chars-grpbar"></div>' +
                        '<div class="wc-grpbar" id="cs-chars-worldbar" style="margin-top:6px;"></div>' +
                        '<div class="pick-list" id="cs-chars-l"></div>' +
                    "</div>") +
                // ④ 绑定世界观（软关联）
                colGrpDet("worlds", "绑定世界观",
                    '<span class="help-q" style="margin-left:2px" title="软关联 · 解绑仅取消引用，不删除资料本体">?</span>',
                    '<div class="pick-box">' +
                        '<div class="pick-chips" id="cs-worlds-sel"></div>' +
                        '<input class="inp pick-search" id="cs-worlds-s" placeholder="搜索世界观名称…">' +
                        '<div class="pick-list" id="cs-worlds-l"></div>' +
                    "</div>"),
            onMount: (panel) => {
                initSettings(panel, chars, worlds, bindings, worldSet, entry, onSaved);
            },
        });
    }

    function initSettings(panel, chars, worlds, bindings, worldSet, entry, onSaved) {
        const mask = panel.parentNode;   // panel 直接挂在 mask 下
        const nameInp = $("#cs-name", panel);
        const introInp = $("#cs-intro", panel);
        let coverPath = (entry && entry.cover) || "";   // 当前弹窗内的封面状态（保存时随表单提交）

        /* ---- 折叠分组：展开态记忆（localStorage，与角色 / 世界观编辑弹窗同构） ---- */
        $$(".edit-grp", panel).forEach(det => det.addEventListener("toggle", () => {
            let s = {};
            try { s = JSON.parse(localStorage.getItem(COLSET_GRP_KEY)) || {}; } catch (_) {}
            s[det.dataset.grp] = det.open;
            try { localStorage.setItem(COLSET_GRP_KEY, JSON.stringify(s)); } catch (_) {}
        }));

        bindRolePicker(panel, chars, bindings, worlds);   // worlds：弹窗已加载的世界观全量列表（世界观筛选条用）
        bindPick({
            sel: $("#cs-worlds-sel", panel),
            s: $("#cs-worlds-s", panel),
            l: $("#cs-worlds-l", panel),
            set: worldSet,
            all: worlds.map(w => ({ id: w.id, label: w.title || "未命名资料" })),
        });

        /* ---- 封面区：预览 / 上传 / 移除 ---- */
        const coverBox = $("#cs-cover-box", panel);
        const coverDel = $("#cs-cover-del", panel);
        const coverFile = $("#cs-cover-file", panel);

        function renderCoverBox() {
            coverBox.innerHTML = coverPath
                ? '<img src="' + imgUrl(coverPath) + '" onerror="imgErr(this)" alt="封面预览">'
                : '<div class="cs-cover-ph"><span class="cs-cover-ph-icon">🖼</span>尚未设置封面<span>支持 JPG / PNG / WebP，按原图比例自适应展示</span></div>';
            coverDel.style.display = coverPath ? "" : "none";
        }
        $("#cs-cover-up", panel).onclick = () => coverFile.click();
        coverDel.onclick = () => {
            coverPath = "";
            renderCoverBox();
            toast("已移除封面（点击保存后生效）", "ok");
        };
        coverFile.onchange = async (ev) => {
            const f = ev.target.files && ev.target.files[0];
            ev.target.value = "";   // 允许重复选择同一文件
            if (!f || !checkCoverFile(f)) return;
            try {
                toast("正在上传封面…");
                // 不再强制 16:9 裁剪：保留原图，展示端按图片实际比例自适应
                const up = await uploadFile(f, { sub: "collections" });
                coverPath = up.path || "";
                renderCoverBox();
                toast("封面已上传，保存后生效", "ok");
            } catch (err) {
                toast(err.message || "封面上传失败", "error");
            }
        };
        renderCoverBox();

        const foot = $(".modal-foot", mask);
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn btn-outline";
        cancelBtn.textContent = "取消";
        cancelBtn.onclick = () => closeModal(mask);

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "btn";
        saveBtn.textContent = "保存";
        saveBtn.onclick = async () => {
            const name = nameInp.value.trim();
            if (!name) {
                toast("合集名称为必填项", "warn");
                openColGrpOf(nameInp);   // 基本信息组收起时先展开，否则 focus() 无效
                nameInp.focus();
                return;
            }
            const body = {
                name: name,
                intro: introInp.value,
                cover: coverPath,          // 封面随保存提交（""=移除封面）
                bindings: Array.from(bindings.values()),
                world_ids: Array.from(worldSet),
            };
            try {
                if (entry) {
                    await api("/api/collections/" + entry.id, { method: "PUT", body: body }, "col-save");
                    toast("合集设置已保存", "ok");
                } else {
                    await api("/api/collections", { method: "POST", body: body }, "col-save");
                    toast("故事合集已创建", "ok");
                }
                closeModal(mask);
                if (onSaved) onSaved();
            } catch (e) {
                if (e && e.locked) return;
                toast(e.message, "error");
            }
        };

        // 底部提示（与角色 / 世界观编辑弹窗同款布局）：生效时机说明
        const footHint = document.createElement("span");
        footHint.className = "edit-foot-warn";
        footHint.textContent = "💡 封面上传与绑定修改将在点击「保存」后生效";
        foot.appendChild(footHint);
        foot.appendChild(cancelBtn);
        foot.appendChild(saveBtn);
    }

    /** 角色×状态复选 + 出场身份下拉：
     * 已绑定的每个条目一行：角色名 + 状态下拉（该角色各状态）+ 身份下拉（未设置/主角/配角/路过）+ 解除按钮；
     * 同一角色不同状态可分别加入合集、各自独立身份；候选列表按名称搜索添加（默认该角色默认状态）；
     * 绑定维度仅随本合集保存，解绑即清除。 */
    function bindRolePicker(panel, chars, bindings, worlds) {
        const rowsEl = $("#cs-chars-rows", panel);
        const s = $("#cs-chars-s", panel);
        const l = $("#cs-chars-l", panel);
        const grpBar = $("#cs-chars-grpbar", panel);
        const msCb = $("#cs-chars-ms", panel);
        let curGrp = "__all__";   // 当前故事分组筛选（__all__=全部 / __none__=未分组 / 分组名）
        let curWorld = "__all__"; // 当前世界观筛选（__all__=全部 / 世界观条目 id 字符串）
        let rowsFolded = true;    // 绑定行折叠状态（超过 6 条时默认收起）

        /** 当前筛选条件（关键词 + 多角色状态 + 故事分组 + 世界观资料）下的全部可添加候选 */
        function filteredCands() {
            const q = s.value.trim().toLowerCase();
            const msOn = !!(msCb && msCb.checked);
            return chars.filter(o => {
                if (!candAvail(o)) return false;
                if (!(o.name || "").toLowerCase().includes(q)) return false;
                if (msOn && (o.states || []).length <= 1) return false;
                const gs = (o.groups || []).map(g => g.name);
                if (curGrp === "__all__") { /* 分组不筛 */ }
                else if (curGrp === "__none__" ? gs.length !== 0 : !gs.includes(curGrp)) return false;
                if (curWorld !== "__all__" && !(o.worlds || []).some(w => w && String(w.id) === curWorld)) return false;
                return true;
            });
        }
        /** 渲染故事分组筛选 chips（候选角色所涉分组的并集）；点击切换筛选，「全部」即清空筛选。
            附全选/全不选：全选=将当前筛选结果全部加入合集；全不选=清空全部绑定（需确认） */
        function renderGrpChips() {
            const names = [...new Set(chars.flatMap(o => (o.groups || []).map(g => g.name)))]
                .sort((a, b) => a.localeCompare(b, "zh-CN"));
            grpBar.innerHTML = '<span class="wc-grp-label">📚 故事分组</span>' +
                '<button type="button" class="wc-grpchip' + (curGrp === "__all__" ? " on" : "") + '" data-g="__all__" title="清空分组筛选，显示全部角色">全部</button>' +
                names.map(g => '<button type="button" class="wc-grpchip' + (curGrp === g ? " on" : "") +
                    '" data-g="' + escapeHtml(g) + '" title="仅显示「' + escapeHtml(g) + '」分组下的角色">' + escapeHtml(g) + "</button>").join("") +
                '<button type="button" class="wc-grpchip' + (curGrp === "__none__" ? " on" : "") + '" data-g="__none__" title="仅显示未加入任何故事分组的角色">未分组</button>' +
                '<span style="flex:1"></span>' +
                '<span class="wc-grp-label" id="cs-bind-count">已绑定 ' + bindings.size + '</span>' +
                '<button type="button" class="btn btn-outline btn-xs" id="cs-selall" title="将当前筛选结果（关键词 + 分组 + 世界观）中的全部角色加入合集">☑ 全选当前结果</button>' +
                '<button type="button" class="btn btn-danger btn-xs" id="cs-selnone" title="解除全部已绑定角色（需二次确认，不可撤销）">☐ 全不选（清空绑定）</button>';
            $$(".wc-grpchip", grpBar).forEach(chip => chip.onclick = () => {
                curGrp = chip.dataset.g;
                $$(".wc-grpchip", grpBar).forEach(x => x.classList.toggle("on", x === chip));
                renderCand();
            });
            if (msCb) msCb.addEventListener("change", renderCand);
            $("#cs-selall", grpBar).onclick = () => {
                const cand = filteredCands();
                if (!cand.length) { toast("当前筛选结果中没有可添加的角色", "warn"); return; }
                cand.forEach(o => pickChar(o));
                renderRows(); renderCand();
                toast("已全选当前结果：加入 " + cand.length + " 个角色（累计已绑定 " + bindings.size + "）", "ok");
            };
            $("#cs-selnone", grpBar).onclick = async () => {
                if (!bindings.size) { toast("当前没有已绑定的角色", "info"); return; }
                const v = await qmodal({
                    title: "清空绑定确认",
                    html: '<div class="warn-box mb-3">将解除本合集内全部 <b>' + bindings.size + '</b> 条角色绑定（含出场身份配置），且<b>不可撤销</b>。</div>' +
                          "<p>确定清空全部绑定吗？</p>",
                    buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "清空绑定", value: 1, type: "danger" }],
                });
                if (v !== 1) return;
                bindings.clear();
                renderRows(); renderCand();
                toast("已清空全部绑定（尚未保存前可重新添加）", "ok");
            };
        }

        /** 角色候选可用性：存在尚未绑定的状态才可继续添加 */
        function candAvail(o) {
            const states = (o.states && o.states.length) ? o.states : [{ id: 0, name: "默认状态" }];
            return states.some(st => !bindings.has(o.id + "_" + st.id));
        }
        /** 添加角色（默认取默认状态，无默认状态取首个） */
        function pickChar(o) {
            const states = (o.states && o.states.length) ? o.states : [{ id: 0, name: "默认状态" }];
            const def = states.find(st => st.is_default) || states[0];
            bindings.set(o.id + "_" + def.id, { character_id: o.id, state_id: def.id, role_tag: "" });
        }

        function renderRows() {
            rowsEl.innerHTML = "";
            bindings.forEach((b, key) => {
                const o = chars.find(x => x.id === b.character_id);
                if (!o) return;
                const states = (o.states && o.states.length) ? o.states : [{ id: 0, name: "默认状态" }];
                const stLabel = (states.find(st => String(st.id) === String(b.state_id)) || {}).name || "默认状态";
                const row = document.createElement("div");
                row.className = "col-role-row";
                row.title = o.name || "未命名角色";
                row.dataset.bkey = key;   // 拖拽排序按 DOM 顺序取此 key 重排 bindings
                row.innerHTML =
                    '<span class="drag-handle" title="拖拽调整登场顺序" aria-hidden="true">⠿</span>' +
                    (o.cover_eff || o.cover
                        ? '<img class="col-role-avatar" src="' + imgUrl(o.cover_eff || o.cover) + '" onerror="imgErr(this)" alt="" title="' +
                          escapeHtml(o.name || "未命名角色") + '（' + escapeHtml(stLabel) + '）">'
                        : '<span class="col-role-avatar col-role-avatar-ph" title="' +
                          escapeHtml(o.name || "未命名角色") + '（' + escapeHtml(stLabel) + '）">' +
                          escapeHtml((o.name || "?")[0]) + "</span>") +
                    '<span class="col-role-name">' + escapeHtml(o.name || "未命名角色") + "</span>" +
                    '<select class="inp col-state-sel" title="该角色在本合集内使用的角色状态（不同状态可独立绑定）">' +
                        states.map(st =>
                            '<option value="' + st.id + '"' + (String(st.id) === String(b.state_id) ? " selected" : "") + ">" +
                            escapeHtml(st.name || "默认状态") + (st.is_default ? "（默认）" : "") + "</option>").join("") +
                    "</select>" +
                    '<select class="inp col-role-sel" title="设置该角色在本合集内的出场身份（选填）">' +
                        ROLE_OPTS.map(([v, label]) =>
                            '<option value="' + v + '"' + (b.role_tag === v ? " selected" : "") + ">" +
                            label + "</option>").join("") +
                    "</select>" +
                    '<button type="button" class="pick-x" title="解除绑定（身份配置一并删除）">✕</button>';
                $(".col-state-sel", row).onchange = (e) => {
                    const nsid = +e.target.value;
                    const nkey = o.id + "_" + nsid;
                    if (nkey !== key && bindings.has(nkey)) {
                        toast("该角色此状态已绑定，请先解除后重试", "warn");
                        renderRows(); return;
                    }
                    bindings.delete(key);
                    b.state_id = nsid;
                    bindings.set(nkey, b);
                    renderRows();
                };
                $(".col-role-sel", row).onchange = (e) => { b.role_tag = e.target.value; };
                $(".pick-x", row).onclick = (e) => {
                    e.stopPropagation();
                    bindings.delete(key);
                    renderRows();
                    renderCand();
                };
                /* 拖拽排序（仅编辑模式）：与详情页登场角色头像行完全同模式。
                   落位仅重排 bindings 的插入顺序，随「保存」统一提交——
                   后端 _set_col_chars 按提交顺序写入 sort_order，与头像行拖拽共用同一持久化字段 */
                row.addEventListener("mousedown", (e) => {
                    row.draggable = window.EDIT_MODE && !e.target.closest("select, button");
                });
                row.addEventListener("dragstart", () => {
                    row.classList.add("dragging-row");
                    window.__colRoleDrag = row;
                    window.__colRoleDragOrder = $$(".col-role-row", rowsEl).map(r => r.dataset.bkey);
                });
                row.addEventListener("dragend", () => {
                    row.classList.remove("dragging-row");
                    $$(".col-role-row", rowsEl).forEach(x => x.classList.remove("drag-over"));
                });
                row.addEventListener("dragover", (e) => {
                    if (!window.__colRoleDrag || window.__colRoleDrag === row) return;
                    e.preventDefault();
                    row.classList.add("drag-over");
                });
                row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
                row.addEventListener("drop", (e) => {
                    if (!window.__colRoleDrag || window.__colRoleDrag === row) return;
                    e.preventDefault();
                    row.classList.remove("drag-over");
                    const dragged = window.__colRoleDrag;
                    const prevOrder = window.__colRoleDragOrder;
                    window.__colRoleDrag = null;
                    window.__colRoleDragOrder = null;
                    const rect = row.getBoundingClientRect();
                    const before = e.clientY < rect.top + rect.height / 2;
                    rowsEl.insertBefore(dragged, before ? row : row.nextSibling);
                    // 按 DOM 顺序重排 bindings 插入顺序（保存时按该顺序提交）
                    const order = $$(".col-role-row", rowsEl).map(r => r.dataset.bkey);
                    const same = order.length === (prevOrder || []).length &&
                        order.every((k, i) => k === prevOrder[i]);
                    if (same) return;   // 拖回原位：不提示
                    const pend = [];
                    order.forEach(k => {
                        const v = bindings.get(k);
                        if (v) { bindings.delete(k); pend.push([k, v]); }
                    });
                    pend.forEach(([k, v]) => bindings.set(k, v));
                    toast("顺序已调整，点击保存生效", "ok");
                });
                rowsEl.appendChild(row);
            });
            if (!bindings.size) {
                rowsEl.innerHTML = '<div class="text-xs text-muted" style="padding:4px 2px">尚未绑定角色；从下方搜索添加（可绑定同一角色的多套状态）</div>';
            }
            // 关联角色过多时折叠（默认超过 6 条收起，可自由展开 / 收起）
            const n = bindings.size;
            let tg = $("#cs-rows-toggle");
            if (!tg) {
                tg = document.createElement("div");
                tg.id = "cs-rows-toggle";
                rowsEl.parentNode.insertBefore(tg, rowsEl.nextSibling);
            }
            if (n > 6) {
                rowsEl.classList.toggle("rows-folded", rowsFolded);
                tg.innerHTML = '<button type="button" class="btn btn-outline btn-xs" style="margin-top:6px">' +
                    (rowsFolded ? "␡ 展开全部绑定（共 " + n + " 条）" : "␡ 收起绑定列表") + "</button>";
                tg.querySelector("button").onclick = () => { rowsFolded = !rowsFolded; renderRows(); };
            } else {
                rowsEl.classList.remove("rows-folded");
                tg.innerHTML = "";
            }
            const bc = $("#cs-bind-count", grpBar);   // 绑定计数随增删实时同步
            if (bc) bc.textContent = "已绑定 " + bindings.size;
        }

        /** 渲染世界观筛选 chips（复用弹窗已加载的 worlds 列表，与分组条同款交互）：
            选中某条目后候选仅显示关联该世界观的角色（world_ids），与分组 / 关键词 AND 组合 */
        function renderWorldChips() {
            const wb = $("#cs-chars-worldbar", panel);
            if (!wb) return;
            const items = (worlds || []).filter(w => w && w.id != null);
            if (!items.length) { wb.innerHTML = ""; return; }
            wb.innerHTML = '<span class="wc-grp-label">📜 世界观</span>' +
                '<button type="button" class="wc-grpchip' + (curWorld === "__all__" ? " on" : "") +
                '" data-w="__all__" title="清空世界观筛选，显示全部角色">全部</button>' +
                items.map(w => {
                    const nm = (w.title || w.name || "未命名").trim() || "未命名";
                    return '<button type="button" class="wc-grpchip' + (curWorld === String(w.id) ? " on" : "") +
                        '" data-w="' + w.id + '" title="仅显示关联「' + escapeHtml(nm) + '」的角色">' +
                        escapeHtml(nm) + "</button>";
                }).join("");
            $$(".wc-grpchip", wb).forEach(chip => chip.onclick = () => {
                curWorld = chip.dataset.w;
                $$(".wc-grpchip", wb).forEach(x => x.classList.toggle("on", x === chip));
                renderCand();
            });
        }

        function renderCand() {
            const q = s.value.trim().toLowerCase();
            l.innerHTML = "";
            // 故事分组筛选 + 关键词搜索 AND 组合（互不冲突）
            const cand = filteredCands().slice(0, 30);
            if (!cand.length) {
                l.innerHTML = '<div class="text-xs text-muted" style="padding:6px 10px">' +
                    (q ? "没有匹配的角色" : curGrp === "__all__" && curWorld === "__all__"
                        ? "没有更多角色可添加（该角色状态已全部绑定）"
                        : "当前筛选条件下暂无可添加的角色，可调整分组 / 世界观筛选或点「全部」恢复") + "</div>";
                return;
            }
            cand.forEach(o => {
                const it = document.createElement("div");
                it.className = "pick-item";
                it.innerHTML =
                    (o.cover_eff || o.cover
                        ? '<img class="col-role-avatar" src="' + imgUrl(o.cover_eff || o.cover) + '" onerror="imgErr(this)" alt="">'
                        : '<span class="col-role-avatar col-role-avatar-ph">' + escapeHtml((o.name || "?")[0]) + "</span>") +
                    '<span>' + escapeHtml(o.name || "未命名角色") + "</span>";
                it.onclick = () => { pickChar(o); renderRows(); renderCand(); };
                l.appendChild(it);
            });
        }

        s.addEventListener("input", renderCand);
        renderRows();
        renderGrpChips();
        renderWorldChips();
        renderCand();
    }

    /** 复选选择器：已选 chips + 搜索 + 候选列表，状态统一由 set 维护 */
    function bindPick(b) {
        b.s.addEventListener("input", () => b.render());
        b.render = () => {
            // 已选 chips（可点 ✕ 移除）
            b.sel.innerHTML = "";
            b.set.forEach(id => {
                const o = b.all.find(x => x.id === id);
                if (!o) return;
                const chip = document.createElement("span");
                chip.className = "chip";
                chip.innerHTML = escapeHtml(o.label) +
                    '<button type="button" class="pick-x" title="移除">✕</button>';
                $(".pick-x", chip).onclick = (e) => {
                    e.stopPropagation();
                    b.set.delete(o.id);
                    b.render();
                };
                b.sel.appendChild(chip);
            });
            // 候选列表（排除已选 + 关键词过滤，最多 30 条）
            const q = b.s.value.trim().toLowerCase();
            b.l.innerHTML = "";
            const cand = b.all.filter(o => !b.set.has(o.id) &&
                (o.label || "").toLowerCase().includes(q)).slice(0, 30);
            if (!cand.length) {
                b.l.innerHTML = '<div class="text-xs text-muted" style="padding:6px 10px">' +
                    (q ? "没有匹配的条目" : "没有更多可选项") + "</div>";
                return;
            }
            cand.forEach(o => {
                const it = document.createElement("div");
                it.className = "pick-item";
                it.textContent = o.label;
                it.onclick = () => { b.set.add(o.id); b.render(); };
                b.l.appendChild(it);
            });
        };
        b.render();
    }

    /* ================= 删除合集（共用） ================= */
    async function delCollection(c, onDeleted) {
        if (!window.EDIT_MODE) {
            toast("当前为浏览模式，仅可查看", "warn");
            return;
        }
        const v = await qmodal({
            title: "删除合集确认",
            html: '<div class="warn-box mb-3">📦 合集「' + escapeHtml(c.name || "未命名合集") +
                '」及其全部章节将被<b>移入回收站</b>，可在回收站中恢复或彻底删除。</div>' +
                '<p class="text-sm text-muted">删除后，角色档案【相关故事】与世界观【关联的故事合集】中将不再显示该合集。</p>',
            buttons: [
                { text: "取消", value: 0, type: "ghost" },
                { text: "移入回收站", value: 1, type: "danger" },
            ],
        });
        if (v !== 1) return;
        try {
            await api("/api/collections/" + c.id, { method: "DELETE" }, "col-del");
            toast("合集已移入回收站，可在回收站恢复", "ok");
            if (onDeleted) onDeleted();
        } catch (e) {
            if (e && e.locked) return;
            toast(e.message, "error");
        }
    }

    /* ================= 合集列表页 ================= */
    if (listBox) initListPage();

    function initListPage() {
        const newBtn = $("#col-new");
        const searchEl = $("#col-search");
        const sortEl = $("#col-sort");
        const countEl = $("#col-count");
        let cols = [];
        const batch = { on: false, sel: new Set() };   // 批量操作状态（仅编辑模式）

        function updateNewBtn() {
            if (!newBtn) return;
            const full = cols.length >= MAX_COLLECTIONS;
            newBtn.disabled = full;
            newBtn.title = full ? "已达最大合集数量（" + MAX_COLLECTIONS + " 个），无法继续新建" : "";
        }

        async function loadList() {
            listBox.innerHTML = '<div class="loading-tip">正在加载合集…</div>';
            try {
                cols = await api("/api/collections");
            } catch (e) {
                listBox.innerHTML = '<div class="empty-tip">' +
                    '<div class="empty-icon">⚠️</div>' +
                    '<div class="empty-main">加载失败</div>' +
                    '<div class="empty-sub">' + escapeHtml(e.message || "网络异常") + "</div>" +
                    "</div>";
                toast(e.message, "error");
                return;
            }
            renderList();
        }

        /* 展示列表：每次渲染时从唯一数据源 cols 实时计算筛选与排序
           （关键词/排序值直接读 DOM，不另存状态副本，杜绝「状态旁路」渲染空集的缺陷）。
           搜索范围：合集名称 / 简介 / 登场角色名（前端过滤，无需请求后端）。 */
        function displayList() {
            const kw = (searchEl && searchEl.value.trim().toLowerCase()) || "";
            const sort = (sortEl && sortEl.value) || "";
            let list = cols;
            if (kw) {
                list = list.filter(c =>
                    (c.name || "").toLowerCase().includes(kw) ||
                    (c.intro || "").toLowerCase().includes(kw) ||
                    (c.characters || []).some(ch => (ch.name || "").toLowerCase().includes(kw)));
            }
            if (sort === "name") {
                list = [...list].sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh-CN"));
            } else if (sort === "updated") {
                list = [...list].sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
            } else if (sort === "chapters") {
                list = [...list].sort((a, b) => (b.chapter_count || 0) - (a.chapter_count || 0));
            }
            return list;
        }

        function renderList() {
            listBox.innerHTML = "";
            const list = displayList();
            if (countEl) {
                const kw = (searchEl && searchEl.value.trim()) || "";
                const sort = (sortEl && sortEl.value) || "";
                countEl.textContent = (kw || sort)
                    ? "显示 " + list.length + " / " + cols.length + " 个"
                    : "共 " + cols.length + " 个";
            }
            if (!cols.length) {
                listBox.innerHTML = '<div class="empty-tip">' +
                    '<div class="empty-icon">📖</div>' +
                    '<div class="empty-main">暂无故事合集</div>' +
                    '<div class="empty-sub">' +
                    (window.EDIT_MODE ? "点击右上角「＋ 新建故事合集」，创作多角色联动的故事" : "切换编辑模式后可创建故事合集") +
                    "</div></div>";
            } else if (!list.length) {
                listBox.innerHTML = '<div class="empty-tip">' +
                    '<div class="empty-icon">🔍</div>' +
                    '<div class="empty-main">未找到匹配的合集</div>' +
                    '<div class="empty-sub">换个关键词试试吧</div>' +
                    "</div>";
            } else {
                list.forEach(c => listBox.appendChild(buildCard(c)));
            }
            updateNewBtn();
            // 批量模式：重渲染后恢复勾选态（列表重建不丢失已选）
            listBox.classList.toggle("batch-mode", batch.on);
            if (batch.on) {
                $$(".col-card", listBox).forEach(cd => {
                    const on = batch.sel.has(+cd.dataset.id);
                    cd.classList.toggle("selected-card", on);
                    const cb = $(".cb-check", cd);
                    if (cb) cb.checked = on;
                });
            }
        }

        function buildCard(c) {
            const card = document.createElement("div");
            card.className = "col-card paper";
            card.dataset.id = c.id;

            const chars = c.characters || [];
            const worlds = c.worlds || [];
            const avHtml = chars.slice(0, 8).map(avatarCellHtml).join("") +
                (chars.length > 8
                    ? '<span class="col-avatar col-avatar-ph" title="还有 ' + (chars.length - 8) +
                      ' 名角色">+' + (chars.length - 8) + "</span>"
                    : "");

            card.innerHTML =
                // 横向卡片布局：封面缩略图居左，核心信息（标题/章节/角色/操作）居右，
                // 恢复「先看到可决策信息、封面作视觉锚点」的主次关系
                '<input type="checkbox" class="cb-check" title="选中该合集（批量操作）">' +
                '<div class="col-card-main">' +
                  '<a class="col-card-cover" href="/collections/' + c.id + '" title="进入合集">' +
                    '<img src="' + colCoverEff(c).src + '" onerror="imgErr(this)" alt="合集封面"' +
                    (c.cover ? "" : ' title="未设置自定义封面，显示绑定角色立绘"') + "></a>" +
                  '<div class="col-card-body">' +
                    '<div class="col-card-top">' +
                        '<span class="drag-handle col-drag" data-edit-only title="拖拽调整合集展示顺序">⠿</span>' +
                        '<a class="col-card-name" href="/collections/' + c.id + '">' +
                            escapeHtml(c.name || "未命名合集") + "</a>" +
                        '<span class="chip chip-static">' + (c.chapter_count || 0) + " 章</span>" +
                        '<span class="text-xs text-muted">更新于 ' + escapeHtml(c.updated_at || "—") + "</span>" +
                        '<span style="flex:1"></span>' +
                        '<button type="button" class="btn btn-outline btn-xs col-clone" data-edit-only title="克隆合集（含章节正文，插图共享文件引用）">⧉ 克隆</button>' +
                        '<button type="button" class="btn btn-outline btn-xs col-settings" data-edit-only>⚙ 设置</button>' +
                        '<button type="button" class="btn btn-danger btn-xs col-del" data-edit-only>删除</button>' +
                    "</div>" +
                    (c.intro ? '<div class="col-card-intro text-sm text-muted">' + escapeHtml(c.intro) + "</div>" : "") +
                    '<div class="col-card-foot">' +
                        (chars.length
                            ? '<div class="col-chars"><span class="col-label">登场角色</span>' +
                              '<span class="col-avatars">' + avHtml + "</span></div>"
                            : "") +
                        (worlds.length
                            ? '<div class="col-worlds"><span class="col-label">世界观</span>' +
                              worlds.map(worldTagHtml).join("") + "</div>"
                            : "") +
                    "</div>" +
                  "</div>" +
                "</div>";

            // 点击角色头像 → 跳转角色档案
            card.addEventListener("click", (e) => {
                const a = e.target.closest("[data-char]");
                if (a) { window.JUMP.openChar(+a.dataset.char, a.dataset.state ? +a.dataset.state : undefined); return; }
            });
            $(".col-clone", card).onclick = (e) => {
                e.stopPropagation();
                cloneCollection(c, loadList);
            };
            $(".col-settings", card).onclick = (e) => {
                e.stopPropagation();
                openColSettings(c, loadList);
            };
            $(".col-del", card).onclick = (e) => {
                e.stopPropagation();
                delCollection(c, loadList);
            };
            bindCardDrag(card);
            // 批量模式复选框：change 事件同步选择集（卡片点击选择由列表级捕获委托处理）
            const cb = $(".cb-check", card);
            if (cb) cb.addEventListener("change", () => {
                if (!batch.on) { cb.checked = false; return; }
                setBatchSel(c.id, cb.checked, card);
            });
            return card;
        }

        /* 合集卡拖拽排序（仅编辑模式；顺序变更后立即保存）。
           搜索/排序激活时禁止拖拽：此时可见卡片只是子集，若以子集顺序覆盖
           cols 会丢失被过滤的合集——手动序调整仅在默认视图下开放 */
        function dragViewBlocked() {
            return !!((searchEl && searchEl.value.trim()) || (sortEl && sortEl.value) || batch.on);
        }
        function bindCardDrag(card) {
            const handle = $(".col-drag", card);
            if (!handle) return;
            handle.draggable = true;
            handle.addEventListener("dragstart", () => {
                if (!window.EDIT_MODE) return;
                if (dragViewBlocked()) {
                    toast("请清除搜索并切回「默认排序」后再拖拽调整顺序", "warn");
                    return;
                }
                card.classList.add("dragging-row");
                window.__colDrag = card;
            });
            handle.addEventListener("dragend", () => {
                card.classList.remove("dragging-row");
                $$(".col-card", listBox).forEach(x => x.classList.remove("drag-over"));
            });
            card.addEventListener("dragover", (e) => {
                if (!window.__colDrag || window.__colDrag === card) return;
                e.preventDefault();
                card.classList.add("drag-over");
            });
            card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
            card.addEventListener("drop", async (e) => {
                if (!window.__colDrag || window.__colDrag === card) return;
                e.preventDefault();
                card.classList.remove("drag-over");
                const rect = card.getBoundingClientRect();
                const before = e.clientY < rect.top + rect.height / 2;
                if (before) listBox.insertBefore(window.__colDrag, card);
                else listBox.insertBefore(window.__colDrag, card.nextSibling);
                window.__colDrag = null;

                const ids = $$(".col-card", listBox).map(x => +x.dataset.id);
                // 顺序未变化（如拖回原位/放到原紧邻位置）：不保存、不提示成功
                const prevIds = cols.map(c => c.id);
                if (prevIds.length === ids.length && prevIds.every((v, i) => v === ids[i])) return;
                const map = new Map(cols.map(c => [c.id, c]));
                cols = ids.map(i => map.get(i)).filter(Boolean);
                try {
                    await api("/api/collections/reorder", { method: "POST", body: { ids } }, "col-order");
                    toast("展示排序已保存", "ok");
                    // 手动序已保存：按当前筛选/排序规则重渲染（默认序下即新手动序；
                    // 搜索/排序激活时保持该视图语义，不因拖拽 DOM 顺序被打乱）
                    renderList();
                } catch (err) {
                    toast(err.message, "error");
                    loadList();
                }
            });
        }

        newBtn.addEventListener("click", () => {
            if (!window.EDIT_MODE) {
                toast("当前为浏览模式，仅可查看", "warn");
                return;
            }
            if (cols.length >= MAX_COLLECTIONS) {
                toast("已达最大合集数量（" + MAX_COLLECTIONS + " 个），无法继续新建", "warn");
                return;
            }
            openColSettings(null, loadList);
        });

        /* 顶部工具栏：搜索（300ms 防抖，纯前端过滤即时生效）与排序切换 */
        let kwTimer = null;
        if (searchEl) searchEl.addEventListener("input", () => {
            clearTimeout(kwTimer);
            kwTimer = setTimeout(renderList, 300);
        });
        if (sortEl) sortEl.addEventListener("change", renderList);

        /* ---------------- 批量操作（仅编辑模式；交互口径同角色首页批量模式） ---------------- */
        const batchBtn = $("#col-batch-btn");
        const batchBar = $("#col-batch-bar");

        function setBatchSel(cid, on, card) {
            if (on) batch.sel.add(cid); else batch.sel.delete(cid);
            if (card) {
                card.classList.toggle("selected-card", on);
                const cb = $(".cb-check", card);
                if (cb) cb.checked = on;
            }
            updateBatchBar();
        }

        function updateBatchBar() {
            if (!batchBar) return;
            batchBar.classList.toggle("show", batch.on);
            const cnt = $(".b-count", batchBar);
            if (cnt) cnt.textContent = "已选 " + batch.sel.size + " 个";
        }

        function clearBatchUI() {
            $$(".col-card", listBox).forEach(cd => {
                cd.classList.remove("selected-card");
                const cb = $(".cb-check", cd);
                if (cb) cb.checked = false;
            });
        }

        function enterBatch() {
            if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
            batch.on = true;
            batch.sel.clear();
            clearBatchUI();
            listBox.classList.add("batch-mode");
            updateBatchBar();
            toast("批量模式：点击卡片勾选合集，完成后在上方操作条执行操作", "ok");
        }

        function exitBatch() {
            batch.on = false;
            batch.sel.clear();
            clearBatchUI();
            listBox.classList.remove("batch-mode");
            updateBatchBar();
        }

        if (batchBtn) batchBtn.onclick = enterBatch;
        const cbExit = $("#cb-exit");
        if (cbExit) cbExit.onclick = exitBatch;
        const cbSelall = $("#cb-selall");
        if (cbSelall) cbSelall.onclick = () => {
            $$(".col-card", listBox).forEach(cd => setBatchSel(+cd.dataset.id, true, cd));
        };
        const cbInvert = $("#cb-invert");
        if (cbInvert) cbInvert.onclick = () => {
            $$(".col-card", listBox).forEach(cd => setBatchSel(+cd.dataset.id, !batch.sel.has(+cd.dataset.id), cd));
        };
        const cbClear = $("#cb-clear");
        if (cbClear) cbClear.onclick = () => {
            batch.sel.clear();
            clearBatchUI();
            updateBatchBar();
        };
        const cbDel = $("#cb-del");
        if (cbDel) cbDel.onclick = async () => {
            if (!batch.sel.size) { toast("请先勾选要删除的合集", "warn"); return; }
            const v = await qmodal({
                title: "批量删除确认",
                html: '<div class="warn-box mb-3">📦 所选 <b>' + batch.sel.size +
                      '</b> 个合集及其全部章节将被<b>移入回收站</b>，可在回收站恢复或彻底删除。</div>' +
                      '<p class="text-sm text-muted">删除后，角色档案【相关故事】与世界观【关联的故事合集】中将不再显示这些合集。</p>',
                buttons: [{ text: "取消", value: 0, type: "ghost" }, { text: "移入回收站", value: 1, type: "danger" }],
            });
            if (v !== 1) return;
            try {
                const r = await api("/api/collections/batch", {
                    method: "POST",
                    body: { ids: [...batch.sel], action: "delete" },
                }, "col-batch");
                toast((r && r.message) || "批量删除完成", "ok");
                batch.sel.clear();
                updateBatchBar();
                // 重新拉取（默认手动序变化），筛选/排序管线自动生效；批量模式保持开启便于连续操作
                await loadList();
            } catch (e) {
                if (e && e.locked) return;
                toast(e.message, "error");
            }
        };

        // 批量模式：捕获阶段委托——点卡片任意处（复选框除外）即切换勾选，
        // 阻止卡片内链接（封面/标题跳转）与按钮的原有行为
        listBox.addEventListener("click", (e) => {
            if (!batch.on) return;
            const card = e.target.closest(".col-card");
            if (!card) return;
            if (e.target.closest(".cb-check")) return;   // 复选框自身走 change 事件
            e.preventDefault();
            e.stopPropagation();
            setBatchSel(+card.dataset.id, !batch.sel.has(+card.dataset.id), card);
        }, true);

        loadList();
    }

    /* ================= 合集阅读主页 ================= */
    if (detailBox) initDetailPage();

    function initDetailPage() {
        const CID = +location.pathname.split("/").pop();
        let col = null;        // 合集数据（含章节目录）
        let curSel = null;     // 当前选中章节 id
        let curData = null;    // 当前章节完整数据（含 content）
        let isNew = false;     // 是否处于「新建章节」状态（尚无 ID）
        let draftTimer = null;

        /* 头部操作统一事件委托（避免重复绑定） */
        detailBox.addEventListener("click", (e) => {
            const a = e.target.closest("[data-char]");
            if (a) { window.JUMP.openChar(+a.dataset.char, a.dataset.state ? +a.dataset.state : undefined); return; }
            const setBtn = e.target.closest(".col-set");
            if (setBtn) { openColSettings(col, load); return; }
            const delBtn = e.target.closest(".col-del");
            if (delBtn) { delCollection(col, () => { location.href = "/collections"; }); return; }
            const newBtn = e.target.closest(".ch-new");
            if (newBtn) { startNewChapter(); return; }
            const resBtn = e.target.closest(".col-resume");
            if (resBtn) {
                const r = readResume();
                if (r) {
                    selectChapter(r.chid).then(() =>
                        setTimeout(() => window.scrollTo(0, r.scrollY || 0), 300));
                }
                return;
            }
            if (e.target.closest(".col-relgraph")) { openRelGraphModal(); return; }
            if (e.target.closest(".col-mentions")) { openMentionsModal(); return; }
            if (e.target.closest(".col-share")) { downloadShareCard(); return; }
            const relHead = e.target.closest("#col-rel-head");
            if (relHead) { toggleRelated(); return; }
        });

        /* ---- 续读 / 已读 / 字数格式化（P1-B 扩容配套阅读体验） ---- */
        function fmtNum(n) {
            n = n || 0;
            return n >= 10000 ? (n / 10000).toFixed(1).replace(/\.0$/, "") + " 万" : String(n);
        }
        function readKey() { return "oc_ch_read_" + CID; }
        function readSet() {
            try { return new Set(JSON.parse(localStorage.getItem(readKey()) || "[]")); }
            catch (_) { return new Set(); }
        }
        function markRead(id) {
            const s = readSet();
            const isNew = !s.has(id);
            s.add(id);
            try { localStorage.setItem(readKey(), JSON.stringify([...s])); } catch (_) { /* 忽略 */ }
            // 阅读进度日志（新章节打开时上报一次，浏览模式也生效；失败静默）
            if (isNew) {
                fetch("/api/collections/" + CID + "/read-log", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ chapter_id: id }),
                }).catch(() => {});
            }
        }
        function resumeKey() { return "oc_resume_" + CID; }
        function readResume() {
            try { return JSON.parse(localStorage.getItem(resumeKey()) || "null"); }
            catch (_) { return null; }
        }
        function saveResume(chid, scrollY) {
            try { localStorage.setItem(resumeKey(), JSON.stringify({ chid, scrollY, at: Date.now() })); }
            catch (_) { /* 忽略 */ }
        }
        /* 退出阅读（关闭 / 跳转 / 刷新 / 切模式导致的页面卸载）：把离开时所处的章节记为
           「上次读到」——下次回到阅读界面，胶囊显示章节 C、续读直达（含离开时的滚动位置）。
           仅浏览模式记录（编辑器打开不改变续读目标）；pagehide 在关闭/导航/前进后退均可靠触发 */
        window.addEventListener("pagehide", () => {
            if (!window.EDIT_MODE && curSel != null) saveResume(curSel, window.scrollY);
        });

        /** 续读胶囊实时刷新：章节跳转/内容加载完成后调用——
            标题同步为最近实际阅读章节（从 col.chapters 实时取，章节改名后也不再陈旧）；
            首次产生阅读记录时自动补建胶囊；章节被删除时移除胶囊。位置与样式保持不变 */
        function refreshResumePill() {
            const resume = readResume();
            const ch = resume && (col.chapters || []).find(c => c.id === resume.chid);
            let pill = $(".col-resume", detailBox);
            if (!ch) {
                if (pill) pill.remove();
                return;
            }
            if (!pill) {   // 此前无续读记录、页头未渲染过胶囊 → 在汇总条之后补建
                pill = document.createElement("a");
                pill.className = "col-resume";
                pill.href = "javascript:;";
                const summary = $(".col-summary", detailBox);
                if (summary && summary.parentNode) summary.parentNode.insertBefore(pill, summary.nextSibling);
                else detailBox.appendChild(pill);
            }
            const t = ch.title || "未命名章节";
            pill.innerHTML = "📖 上次读到《" + escapeHtml(t) + "》 → 续读";
            pill.title = "继续上次阅读位置：" + t;
        }

        /* document 级 dragover：拖拽章节时视口上/下缘自动滚动。
           吸顶导航 #topbar 实际高度可达 132px 完全覆盖视口上缘，
           监听只挂容器会导致向上自动滚动失效（历史事故），必须挂 document 级 */
        document.addEventListener("dragover", (e) => {
            if (!window.__chDrag) return;
            const topGuard = (($("#topbar") || {}).offsetHeight || 0) + 40;
            if (e.clientY < topGuard) window.scrollBy(0, -18);
            else if (e.clientY > window.innerHeight - 60) window.scrollBy(0, 18);
        });

        async function load() {
            detailBox.innerHTML = '<div class="loading-tip">正在加载合集…</div>';
            try {
                col = await api("/api/collections/" + CID);
            } catch (e) {
                detailBox.innerHTML = '<div class="empty-tip">' +
                    '<div class="empty-icon">📖</div>' +
                    '<div class="empty-main">合集不存在或已被删除</div>' +
                    '<div class="empty-sub">' + escapeHtml(e.message || "") + "</div>" +
                    '<a class="btn btn-sm" href="/collections" style="margin-top:12px">返回合集列表</a></div>';
                return;
            }
            renderHead();
            // 恢复锚点章节（#ch<id>）或默认选第一章
            let pick = null;
            const m = location.hash.match(/^#ch(\d+)$/);
            if (m) pick = col.chapters.find(c => c.id === +m[1]);
            if (!pick) pick = (col.chapters && col.chapters[0]) || null;
            // 初始恢复属于「恢复现场」而非阅读行为：不写入续读记录（否则编辑模式保存新章后
            // 一切浏览模式，"上次读到"就会被尚未阅读过的新章顶掉）
            await selectChapter(pick ? pick.id : null, { trackResume: false });
        }

        function renderHead() {
            const chars = col.characters || [];
            const worlds = col.worlds || [];
            const chapters = col.chapters || [];
            const full = chapters.length >= MAX_CHAPTERS;
            const avHtml = chars.map(avatarCellHtml).join("");
            const lastUp = chapters.length
                ? chapters.reduce((a, b) => ((a.updated_at || "") > (b.updated_at || "") ? a : b)).updated_at || "—"
                : "—";
            const resume = readResume();
            const resumeCh = resume && chapters.find(c => c.id === resume.chid);
            const resumeHtml = resumeCh
                ? '<a class="col-resume" href="javascript:;" title="继续上次阅读位置">📖 上次读到《' +
                  escapeHtml(resumeCh.title || "未命名章节") + "》 → 续读</a>"
                : "";

            detailBox.innerHTML =
                '<div class="col-head paper">' +
                    '<div class="col-head-cover"><img src="' + colCoverEff(col).src +
                      '" onerror="imgErr(this)" alt="合集封面"' +
                      (col.cover ? "" : ' title="未设置自定义封面，显示绑定角色立绘"') + '></div>' +
                    '<div class="flex items-center gap-2" style="flex-wrap:wrap">' +
                        '<h2 class="col-name">' + escapeHtml(col.name || "未命名合集") + "</h2>" +
                        '<span class="chip chip-static">' + col.chapter_count + " 章</span>" +
                        '<span style="flex:1"></span>' +
                        '<button type="button" class="btn btn-outline btn-sm col-share" title="生成 3:4 合集分享卡 PNG">🖼 分享卡</button>' +
                        '<button type="button" class="btn btn-outline btn-sm col-relgraph" title="查看绑定角色之间的关系子图（只读）">🕸 关系图</button>' +
                        '<button type="button" class="btn btn-outline btn-sm col-mentions" title="章节×角色 出场提及索引（按正文子串计数，不承诺出场权威性）">👥 提及索引</button>' +
                        '<button type="button" class="btn btn-outline btn-sm col-set" data-edit-only>⚙ 合集设置</button>' +
                        '<button type="button" class="btn btn-danger btn-sm col-del" data-edit-only>删除合集</button>' +
                    "</div>" +
                    (col.intro ? '<div class="col-intro text-sm">' + escapeHtml(col.intro) + "</div>" : "") +
                    // 合集汇总条（总字数 / 均章字数 / 最近更新）+ 续读胶囊
                    '<div class="col-summary text-xs text-muted">总字数约 ' +
                        fmtNum(col.word_total) + " 字 · 均章 " + fmtNum(col.word_avg) +
                        " 字 · 最近更新 " + escapeHtml(lastUp) + "</div>" +
                    resumeHtml +
                    (chars.length
                        ? '<div class="col-chars"><span class="col-label">登场角色 · 点击跳转角色档案' +
                          (window.EDIT_MODE ? "（编辑模式：拖拽头像可调整顺序）" : "") + "</span>" +
                          '<span class="col-avatars">' + avHtml + "</span></div>"
                        : "") +
                    (worlds.length
                        ? '<div class="col-worlds"><span class="col-label">绑定世界观 · 点击跳转资料详情</span>' +
                          worlds.map(worldTagHtml).join("") + "</div>"
                        : "") +
                "</div>" +
                '<div class="col-body">' +
                    '<div class="col-toc paper">' +
                        '<div class="col-toc-head">' +
                            '<button type="button" class="btn btn-sm ch-new" data-edit-only' +
                            (full ? " disabled" : "") +
                            (full ? ' title="该合集章节数已达上限（' + MAX_CHAPTERS + ' 章）"' : "") +
                            ">＋ 新建章节</button>" +
                            '<span class="col-toc-title">章节目录</span>' +
                            '<div class="ch-search-wrap">' +
                                '<input class="inp ch-search" placeholder="🔍 搜索章节标题 / 正文…">' +
                                '<div class="ch-search-drop hidden"></div>' +
                            "</div>" +
                            '<button type="button" class="btn btn-outline btn-sm ch-tocview" title="切换 目录 / 时间线 视图">' +
                                (tocView() === "tl" ? "☰ 目录" : "📈 时间线") + "</button>" +
                            '<button type="button" class="btn btn-outline btn-sm ch-random" title="随机翻开一章">🎲</button>' +
                            '<button type="button" class="btn btn-outline btn-sm ch-import" data-edit-only title="从 txt / md 文件批量导入章节">⇪ 导入</button>' +
                        "</div>" +
                        '<div id="ch-dir"></div>' +
                        '<div class="col-related-sec">' +
                            '<div class="col-related-head" id="col-rel-head">📚 相关角色故事' +
                                '<span class="text-xs text-muted" style="font-weight:400">（绑定角色的故事分支，点击跳转档案）</span></div>' +
                            '<div id="col-related" class="hidden"></div>' +
                        "</div>" +
                    "</div>" +
                    '<div class="col-reader paper" id="col-reader"></div>' +
                "</div>";
            bindSearch();
            bindTocTools();
            bindAvatarDrag();
        }

        /* 登场角色头像拖拽排序（仅编辑模式）：落位后按 DOM 顺序整体提交新顺序，
           与合集卡/章节目录拖拽同模式（HTML5 draggable + reorder API） */
        function bindAvatarDrag() {
            if (!window.EDIT_MODE) return;
            const wrap = $(".col-avatars", detailBox);
            if (!wrap) return;
            const cells = $$(".col-avatar-cell", wrap);
            const key = (c) => c.id + ":" + (c.state_id || 0);
            cells.forEach((cell) => {
                cell.draggable = true;
                cell.addEventListener("dragstart", () => {
                    cell.classList.add("dragging-row");
                    window.__colCharDrag = cell;
                });
                cell.addEventListener("dragend", () => {
                    cell.classList.remove("dragging-row");
                    cells.forEach((x) => x.classList.remove("drag-over"));
                });
                cell.addEventListener("dragover", (e) => {
                    if (!window.__colCharDrag || window.__colCharDrag === cell) return;
                    e.preventDefault();
                    cell.classList.add("drag-over");
                });
                cell.addEventListener("dragleave", () => cell.classList.remove("drag-over"));
                cell.addEventListener("drop", async (e) => {
                    if (!window.__colCharDrag || window.__colCharDrag === cell) return;
                    e.preventDefault();
                    cell.classList.remove("drag-over");
                    const dragged = window.__colCharDrag;
                    window.__colCharDrag = null;
                    const rect = cell.getBoundingClientRect();
                    const before = e.clientX < rect.left + rect.width / 2;
                    if (before) wrap.insertBefore(dragged, cell);
                    else wrap.insertBefore(dragged, cell.nextSibling);
                    // 按 DOM 顺序生成 (character_id, state_id) 全序列表
                    const order = $$(".col-avatar-cell", wrap).map((c2) => {
                        const av = $("[data-char]", c2);
                        return [+av.dataset.char, av.dataset.state ? +av.dataset.state : 0];
                    });
                    const chars = col.characters || [];
                    const same = order.length === chars.length &&
                        chars.every((c, i) => key(c) === order[i][0] + ":" + order[i][1]);
                    if (same) return;   // 拖回原位：不请求不提示
                    try {
                        await api("/api/collections/" + CID + "/characters/reorder",
                            { method: "POST", body: { order } }, "col-chars-order");
                        // 本地同步重排 col.characters（列表卡片 / 相关故事侧栏等后续渲染同步生效）。
                        // ⚠ 不要调用 renderHead()：它重建整个 detailBox（含 .col-body 章节目录与阅读区），
                        // 会把已渲染的章节列表清空；头像行 DOM 已由上方 insertBefore 反映新顺序
                        const map = new Map(chars.map((c) => [key(c), c]));
                        col.characters = order.map(([cid2, sid2]) => map.get(cid2 + ":" + sid2)).filter(Boolean);
                        toast("登场角色顺序已保存", "ok");
                    } catch (err) {
                        toast(err.message, "error");
                        load();
                    }
                });
            });
        }

        /* ---- 千章目录分组折叠（> TOC_GROUP_N 章启用，仅展开组生成 DOM 节点） ---- */
        function tocExpKey() { return "oc_toc_exp_" + CID; }
        function tocOpenSet() {
            try { return new Set(JSON.parse(localStorage.getItem(tocExpKey()) || "[]")); }
            catch (_) { return new Set(); }
        }
        function tocSaveOpen(set) {
            try { localStorage.setItem(tocExpKey(), JSON.stringify([...set])); } catch (_) { /* 忽略 */ }
        }
        function toggleGroup(gi) {
            const s = tocOpenSet();
            if (s.has(gi)) s.delete(gi); else s.add(gi);
            tocSaveOpen(s);
            renderToc();
        }

        /* ---- 合集内全文搜索（目录顶部搜索框） ---- */
        function bindSearch() {
            const inp = $(".ch-search", detailBox), drop = $(".ch-search-drop", detailBox);
            if (!inp || !drop) return;
            let timer = null;
            inp.addEventListener("input", () => {
                clearTimeout(timer);
                const q = inp.value.trim();
                if (!q) { drop.classList.add("hidden"); return; }
                timer = setTimeout(async () => {
                    try {
                        const hits = await api("/api/collections/" + CID + "/search?q=" +
                            encodeURIComponent(q));
                        const chapLen = (col.chapters || []).length;
                        const idxOf = new Map((col.chapters || []).map((c, i) => [c.id, i]));
                        drop.innerHTML = hits.length
                            ? hits.map(h =>
                                '<div class="ch-search-hit" data-chid="' + h.chapter_id + '">' +
                                    '<div class="ch-search-t">第 ' + (idxOf.get(h.chapter_id) + 1) +
                                    " / " + chapLen + " 章 · " + escapeHtml(h.title) + "</div>" +
                                    '<div class="ch-search-s text-xs text-muted">' +
                                    escapeHtml(h.snippet).replace(/\u0001([^\u0001]*)\u0001/g, "<mark>$1</mark>") +
                                    "</div></div>").join("")
                            : '<div class="text-xs text-muted" style="padding:8px 10px;">无匹配章节</div>';
                        drop.classList.remove("hidden");
                    } catch (_) { drop.classList.add("hidden"); }
                }, 300);
            });
            inp.addEventListener("keydown", (e) => {
                if (e.key === "Escape") drop.classList.add("hidden");
            });
            drop.addEventListener("click", (e) => {
                const hit = e.target.closest(".ch-search-hit");
                if (!hit) return;
                drop.classList.add("hidden");
                inp.value = "";
                selectChapter(+hit.dataset.chid);
            });
            document.addEventListener("click", (ev) => {
                if (!ev.target.closest(".ch-search-wrap")) drop.classList.add("hidden");
            });
        }

        /* ---- 目录视图切换 / 随机一章 / 批量导入 ---- */
        function tocView() {
            try { return localStorage.getItem("oc_toc_view_" + CID) === "tl" ? "tl" : "list"; }
            catch (_) { return "list"; }
        }
        function bindTocTools() {
            const tv = $(".ch-tocview", detailBox);
            if (tv) tv.onclick = () => {
                try { localStorage.setItem("oc_toc_view_" + CID, tocView() === "tl" ? "list" : "tl"); }
                catch (_) { /* 忽略 */ }
                renderToc();
                tv.textContent = tocView() === "tl" ? "☰ 目录" : "📈 时间线";
            };
            const rnd = $(".ch-random", detailBox);
            if (rnd) rnd.onclick = () => {
                const chs = col.chapters || [];
                if (!chs.length) { toast("该合集还没有章节", "warn"); return; }
                selectChapter(chs[Math.floor(Math.random() * chs.length)].id);
            };
            const imp = $(".ch-import", detailBox);
            if (imp) imp.onclick = () => {
                if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
                openImportModal();
            };
        }

        /** 批量导入章节（txt/md 多文件，单文件可按 --- 分割；编辑模式专属） */
        function openImportModal() {
            openModal({
                title: "批量导入章节（txt / md）",
                html:
                    '<div class="mb-3"><input type="file" id="ch-imp-file" class="inp" multiple accept=".txt,.md,.markdown,text/plain"></div>' +
                    '<div class="text-xs text-muted">支持多文件；单文件内可用<b>独立成行的 ---</b> 分割多章，每段首个非空行（≤80 字）作为章节标题。' +
                    "UTF-8 / GBK 编码均可，单文件 ≤2MB，一次 ≤50 个文件；导入后超过合集章节数上限（" + MAX_CHAPTERS + " 章）会被整体拒绝。</div>",
                onMount: (panel) => {
                    const foot = $(".modal-foot", panel.parentNode);
                    const cancel = document.createElement("button");
                    cancel.type = "button";
                    cancel.className = "btn btn-outline";
                    cancel.textContent = "取消";
                    cancel.onclick = () => closeModal(panel.parentNode);
                    const go = document.createElement("button");
                    go.type = "button";
                    go.className = "btn btn-gold";
                    go.textContent = "开始导入";
                    go.onclick = async () => {
                        const files = $("#ch-imp-file", panel).files;
                        if (!files.length) { toast("请先选择文件", "warn"); return; }
                        const fd = new FormData();
                        [...files].forEach(f => fd.append("file", f));
                        go.disabled = true;
                        go.textContent = "导入中…";
                        try {
                            const res = await fetch("/api/collections/" + CID + "/chapters/import",
                                { method: "POST", body: fd });
                            const data = await res.json().catch(() => null);
                            if (!res.ok || !data || data.ok === false) {
                                throw new Error((data && data.error) || ("HTTP " + res.status));
                            }
                            toast(data.msg || "导入完成", "ok");
                            closeModal(panel.parentNode);
                            await load();
                        } catch (e) {
                            toast(e.message, "error");
                            go.disabled = false;
                            go.textContent = "开始导入";
                        }
                    };
                    foot.appendChild(cancel);
                    foot.appendChild(go);
                },
            });
        }

        /* ---- 3:4 合集分享卡（纯 block DOM 内存重建 + 离屏挂载 + html2canvas） ---- */
        function ensureHtml2canvas() {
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

        async function downloadShareCard() {
            let box = null;
            try {
                toast("正在生成分享卡…");
                await ensureHtml2canvas();
                const chars = col.characters || [];
                const cov = colCoverEff(col);
                // 分享卡专用头像单元：纯 inline-block 垂直堆叠（头像/状态名/身份标签互不重叠，
                // 不复用页面 avatarCellHtml，避免 html2canvas 对 flex/绝对定位的渲染错位）。
                // 占位头像与身份标签先输出空壳（data-ph / data-role），挂载前由 canvas 位图替换
                const avCell = (c) => {
                    const name = c.name || "?";
                    const av = (c.cover_eff || c.cover)
                        ? '<span class="sc-av"><img src="' + imgUrl(c.cover_eff || c.cover) + '" onerror="imgErr(this)" alt=""></span>'
                        : '<span class="sc-av sc-av-ph" data-ph="' + escapeHtml(name[0]) + '"></span>';
                    const role = c.role_tag && ROLE_NAMES[c.role_tag]
                        ? '<span class="sc-role sc-role-' + c.role_tag + '" data-role="' + escapeHtml(ROLE_NAMES[c.role_tag]) + '" data-key="' + c.role_tag + '"></span>'
                        : '<span class="sc-role sc-role-none">&nbsp;</span>';
                    return '<span class="sc-cell">' + av +
                        '<span class="sc-state">' + escapeHtml(c.state_name || name) + "</span>" + role + "</span>";
                };
                box = document.createElement("div");
                box.className = "share-card col-share-card";
                // 高度随内容自适应：名称长度与出场角色数量不受限
                box.style.cssText = "position:fixed;left:-9999px;top:0;width:600px;";
                box.innerHTML =
                    '<div class="share-card-inner">' +
                        '<div class="share-cover"><img src="' + cov.src + '" onerror="imgErr(this)" alt="封面"></div>' +
                        '<div class="share-name">' + escapeHtml(col.name || "未命名合集") + "</div>" +
                        (col.intro ? '<div class="share-meta" style="margin-top:4px">' + escapeHtml(col.intro) + "</div>" : "") +
                        '<div class="share-meta">共 ' + (col.chapter_count || 0) +
                            " 章 · 约 " + fmtNum(col.word_total) + " 字</div>" +
                        (chars.length
                            ? '<div class="share-avatars">' + chars.map(avCell).join("") + "</div>" +
                              '<div class="share-meta" style="margin-top:2px">登场角色 ' + chars.length + " 名</div>"
                            : "") +
                        '<div class="share-foot">' + escapeHtml(window.SETTINGS.system_name || "") + " · 故事合集</div>" +
                    "</div>";
                // ---- 占位头像与身份标签 → canvas 位图 ----
                // html2canvas 对 CJK 文字的基线/字距度量与浏览器存在 1-2px 系统性偏差，
                // 调行高与内边距无法根治；canvas 位图会被 html2canvas 1:1 复制，所见即所得。
                // 文字按「字形墨迹包围盒中心 = 几何中心」自校准绘制，实现双向精准居中。
                const fontStack = getComputedStyle(document.body).fontFamily || "sans-serif";
                const inkCenterFill = (ctx, txt, cx, cy) => {
                    ctx.textAlign = "center"; ctx.textBaseline = "middle";
                    const m = ctx.measureText(txt);
                    if (m.actualBoundingBoxAscent === undefined) { ctx.fillText(txt, cx, cy); return; }
                    const ax = cx - (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2;
                    const ay = cy - (m.actualBoundingBoxDescent - m.actualBoundingBoxAscent) / 2;
                    ctx.fillText(txt, ax, ay);
                };
                const roundRectPath = (ctx, x, y, w, h, r) => {
                    ctx.beginPath();
                    ctx.moveTo(x + r, y);
                    ctx.arcTo(x + w, y, x + w, y + h, r);
                    ctx.arcTo(x + w, y + h, x, y + h, r);
                    ctx.arcTo(x, y + h, x, y, r);
                    ctx.arcTo(x, y, x + w, y, r);
                    ctx.closePath();
                };
                $$(".sc-av-ph", box).forEach((sp) => {
                    const cv = document.createElement("canvas");
                    cv.width = 104; cv.height = 104;      // 2x 位图：与导出 scale:2 对齐，1:1 呈现
                    cv.className = "sc-av sc-av-cv";
                    cv.style.cssText = "width:52px;height:52px;display:block;margin:0 auto;";
                    const ctx = cv.getContext("2d");
                    ctx.beginPath(); ctx.arc(52, 52, 50.5, 0, Math.PI * 2);
                    ctx.fillStyle = "#efe6d2"; ctx.fill();
                    ctx.lineWidth = 3; ctx.strokeStyle = "#d8c9a8"; ctx.stroke();   // 3px@2x = 1.5px CSS 边框
                    ctx.font = "700 40px " + fontStack;
                    ctx.fillStyle = "#6b5433";
                    inkCenterFill(ctx, sp.dataset.ph || "?", 52, 52);
                    sp.replaceWith(cv);
                });
                const ROLE_COLORS = {
                    main:    { text: "#6b5433", bg: "rgba(185, 138, 62, .16)", line: "rgba(185, 138, 62, .35)" },
                    support: { text: "#5a6b4a", bg: "rgba(90, 107, 74, .12)",  line: "rgba(90, 107, 74, .3)" },
                    cameo:   { text: "#7a6a5a", bg: "rgba(122, 106, 90, .1)",  line: "rgba(122, 106, 90, .25)" },
                };
                $$(".sc-role[data-role]", box).forEach((sp) => {
                    const txt = sp.dataset.role || "";
                    const st = ROLE_COLORS[sp.dataset.key] || ROLE_COLORS.cameo;
                    const mctx = document.createElement("canvas").getContext("2d");
                    mctx.font = "600 22px " + fontStack;                 // 2x 的 11px 字号
                    const w = Math.ceil(mctx.measureText(txt).width) + 28;   // 左右内边距 7px（2x 即 14）
                    const cv = document.createElement("canvas");
                    cv.width = w; cv.height = 46;                        // 高 23px（2x=46）
                    cv.className = "sc-role-cv";
                    cv.style.cssText = "width:" + (w / 2) + "px;height:23px;display:inline-block;margin-top:3px;";
                    const ctx = cv.getContext("2d");
                    roundRectPath(ctx, 1, 1, w - 2, 44, 22);
                    ctx.fillStyle = st.bg; ctx.fill();
                    ctx.lineWidth = 2; ctx.strokeStyle = st.line; ctx.stroke();   // 2px@2x = 1px CSS 边框
                    ctx.font = "600 22px " + fontStack;
                    ctx.fillStyle = st.text;
                    inkCenterFill(ctx, txt, w / 2, 23);
                    sp.replaceWith(cv);
                });
                // ---- 出场角色状态名 → 单行文字位图 ----
                // .sc-state 为 nowrap + overflow:hidden 省略样式：html2canvas 的 CJK 基线偏差
                // 会把文字画低、越出盒底被剪（底部削平）；位图 1:1 复制根治，超宽省略号与 CSS 等效
                $$(".sc-state", box).forEach((el) => {
                    const cs = getComputedStyle(el);
                    const cv = window.fxExport.textLine((el.textContent || "").trim(), {
                        fs: parseFloat(cs.fontSize), weight: parseInt(cs.fontWeight, 10) || 400,
                        color: cs.color, w: el.clientWidth, h: el.clientHeight,
                    });
                    cv.style.cssText += "margin-top:" + cs.marginTop + ";";
                    el.replaceWith(cv);
                });
                document.body.appendChild(box);
                await window.forceLoadImages(box);
                const canvas = await html2canvas(box, {
                    scale: 2,
                    backgroundColor: "#fbf7ec",
                    logging: false,
                    useCORS: true,
                    height: box.scrollHeight + 2,      // 显式兜底：外框边线完整入图，不因舍入被裁
                    windowHeight: box.scrollHeight + 2,
                });
                const a = document.createElement("a");
                a.download = window.safeFileName((col.name || "合集") + "_分享卡", "合集_分享卡") + ".png";
                a.href = canvas.toDataURL("image/png");
                document.body.appendChild(a);
                a.click();
                a.remove();
                toast("分享卡已生成", "ok");
            } catch (e) {
                toast(e.message || "分享卡生成失败", "error");
            } finally {
                if (box) box.remove();
            }
        }

        /* ---- 相关角色故事侧栏（懒加载，只读索引） ---- */
        let relatedLoaded = false;
        function toggleRelated() {
            const box = $("#col-related", detailBox);
            if (!box) return;
            box.classList.toggle("hidden");
            if (relatedLoaded || box.classList.contains("hidden")) return;
            box.innerHTML = '<div class="loading-tip">正在检索故事分支…</div>';
            api("/api/collections/" + CID + "/related-stories").then(list => {
                relatedLoaded = true;
                if (!list.length) {
                    box.innerHTML = '<div class="text-xs text-muted" style="padding:4px 0;">该合集未绑定角色</div>';
                    return;
                }
                box.innerHTML = list.map(c =>
                    '<div class="col-related-char">' +
                        '<span class="col-related-name" data-char="' + c.character_id + '" data-state="' +
                            c.state_id + '" title="点击打开角色档案">' +
                            "👤 " + escapeHtml(c.name || "未命名角色") +
                            (c.state_name ? '（' + escapeHtml(c.state_name) + "）" : "") + "</span>" +
                        (c.branches.length
                            ? '<div class="col-related-branches">' + c.branches.map(b =>
                                '<span class="col-related-branch" data-char="' + c.character_id +
                                '" data-state="' + c.state_id + '" title="点击打开角色档案查看该分支">📄 ' +
                                escapeHtml(b.title || "未命名分支") + "</span>").join("") + "</div>"
                            : '<div class="text-xs text-muted">暂无故事分支</div>') +
                    "</div>").join("");
                $$(".col-related-name, .col-related-branch", box).forEach(el => {
                    el.onclick = () => window.JUMP.openChar(+el.dataset.char, +el.dataset.state || undefined);
                });
            }).catch(e => {
                box.innerHTML = '<div class="text-xs text-muted">加载失败：' + escapeHtml(e.message) + "</div>";
            });
        }

        /** O4：目录显示标题——同名「未命名章节」自动追加序号（纯显示层，不改库），
            避免 13 个同名项无法辨识（用户实测反馈） */
        let _dispTitles = new Map();
        function buildDisplayTitles(chapters) {
            const cnt = {};
            const map = new Map();
            chapters.forEach(ch => {
                const t = ch.title || "未命名章节";
                if (t !== "未命名章节") { map.set(ch.id, t); return; }
                cnt[t] = (cnt[t] || 0) + 1;
                map.set(ch.id, cnt[t] === 1 ? t : t + " · " + cnt[t]);
            });
            return map;
        }

        /** 单个目录条目：点击选中 / 组内拖拽（drop 后按全局数组重排）/「移动到…」跳位 */
        function tocItem(ch) {
            const it = document.createElement("div");
            it.className = "ch-dir-item" + (curSel === ch.id ? " on" : "");
            it.dataset.id = ch.id;
            const isRead = readSet().has(ch.id);
            it.innerHTML =
                '<span class="drag-handle ch-drag" data-edit-only title="拖拽调整章节顺序（组内）">⠿</span>' +
                '<span class="ch-dir-name">' + (isRead ? '<span class="ch-read-mark" title="已读">✓</span>' : "") +
                escapeHtml(_dispTitles.get(ch.id) || ch.title || "未命名章节") + "</span>" +
                '<span class="ch-dir-wc text-xs text-muted" title="剥离标记后字数">' +
                (ch.word_count ? fmtNum(ch.word_count) + " 字" : "") + "</span>" +
                '<button type="button" class="ch-move" data-edit-only title="移动到…（跨组精确跳位）">⇄</button>' +
                '<span class="ch-dir-time">' + escapeHtml(ch.updated_at || "") + "</span>";

            it.addEventListener("click", (e) => {
                if (e.target.closest(".ch-drag") || e.target.closest(".ch-move")) return;
                if (curSel === ch.id && !isNew) return;
                selectChapter(ch.id);
            });
            const mvBtn = $(".ch-move", it);
            if (mvBtn) mvBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
                openMoveToDialog(ch.id);
            });

            /* 章节拖拽排序（仅编辑模式；跨组长距移动用「移动到…」） */
            const handle = $(".ch-drag", it);
            if (handle) {
                handle.draggable = true;
                handle.addEventListener("dragstart", () => {
                    if (!window.EDIT_MODE) return;
                    it.classList.add("dragging-row");
                    window.__chDrag = ch.id;
                });
                handle.addEventListener("dragend", () => {
                    it.classList.remove("dragging-row");
                    $$(".ch-dir-item", detailBox).forEach(x => x.classList.remove("drag-over"));
                });
            }
            it.addEventListener("dragover", (e) => {
                if (!window.__chDrag || window.__chDrag === ch.id) return;
                e.preventDefault();
                it.classList.add("drag-over");
            });
            it.addEventListener("dragleave", () => it.classList.remove("drag-over"));
            it.addEventListener("drop", async (e) => {
                if (!window.__chDrag || window.__chDrag === ch.id) return;
                e.preventDefault();
                it.classList.remove("drag-over");
                const dragId = window.__chDrag;
                window.__chDrag = null;
                const rect = it.getBoundingClientRect();
                const before = e.clientY < rect.top + rect.height / 2;
                await applyChapterMove(dragId, ch.id, before);
            });
            return it;
        }

        /** 按新顺序持久化章节排序（重渲染目录 + 全量 ids 单请求） */
        async function persistChapterOrder(arr) {
            renderToc();
            try {
                await api("/api/collections/" + CID + "/chapters/reorder",
                    { method: "POST", body: { ids: arr.map(c => c.id) } }, "ch-order");
                toast("章节排序已自动保存", "ok");
            } catch (err) {
                toast(err.message, "error");
                load();
            }
        }

        /** 全局重排：把 srcId 移到 targetId 前/后（组内拖拽与「移动到…」共用）
            顺序未变化（拖回原位/原紧邻落点）时不发请求、不提示成功 */
        async function applyChapterMove(srcId, targetId, before) {
            const arr = col.chapters || [];
            const from = arr.findIndex(c => c.id === srcId);
            if (from < 0 || srcId === targetId || !arr.some(c => c.id === targetId)) return;
            const beforeIds = arr.map(c => c.id);
            const moved = arr.splice(from, 1)[0];
            let to = arr.findIndex(c => c.id === targetId);
            if (!before) to += 1;
            arr.splice(to, 0, moved);
            if (beforeIds.length === arr.length && beforeIds.every((v, i) => v === arr[i].id)) {
                renderToc();
                return;
            }
            await persistChapterOrder(arr);
        }

        function renderToc(opts) {
            const dir = $("#ch-dir", detailBox);
            if (!dir) return;
            const chapters = col.chapters || [];
            _dispTitles = buildDisplayTitles(chapters);
            dir.innerHTML = "";
            if (!chapters.length) {
                dir.innerHTML = '<div class="text-sm text-muted">暂无章节' +
                    (window.EDIT_MODE ? "，点击「＋ 新建章节」开始创作" : "") + "</div>";
                return;
            }
            if (tocView() === "tl") {
                /* 时间线视图（第二视图）：字数作节点权重；编辑模式支持整行自由拖拽排序 */
                const maxW = Math.max(1, ...chapters.map(c => c.word_count || 0));
                dir.innerHTML = '<div class="ch-timeline">' + chapters.map(ch => {
                    const w = ch.word_count || 0;
                    const size = 10 + Math.round(14 * w / maxW);
                    return '<div class="ch-tl-item' + (curSel === ch.id ? " on" : "") + '" data-id="' + ch.id + '"' +
                        (window.EDIT_MODE ? ' draggable="true"' : "") + '>' +
                        '<span class="ch-tl-dot" style="width:' + size + "px;height:" + size + 'px" title="约 ' +
                        fmtNum(w) + ' 字"></span>' +
                        '<span class="ch-tl-name">' + escapeHtml(_dispTitles.get(ch.id) || ch.title || "未命名章节") + "</span>" +
                        '<span class="ch-tl-wc text-xs text-muted">' + (w ? fmtNum(w) + " 字" : "") + "</span></div>";
                }).join("") + "</div>";
                $$(".ch-tl-item", dir).forEach(el => {
                    el.addEventListener("click", () => selectChapter(+el.dataset.id));
                    if (!window.EDIT_MODE) return;
                    el.addEventListener("dragstart", (e) => {
                        window.__chDrag = +el.dataset.id;
                        el.classList.add("dragging-row");
                        e.dataTransfer.effectAllowed = "move";
                    });
                    el.addEventListener("dragend", () => {
                        el.classList.remove("dragging-row");
                        $$(".ch-tl-item", dir).forEach(x => x.classList.remove("drag-over"));
                        window.__chDrag = null;
                    });
                    el.addEventListener("dragover", (e) => {
                        if (!window.__chDrag || window.__chDrag === +el.dataset.id) return;
                        e.preventDefault();
                        el.classList.add("drag-over");
                    });
                    el.addEventListener("dragleave", () => el.classList.remove("drag-over"));
                    el.addEventListener("drop", async (e) => {
                        e.preventDefault();
                        el.classList.remove("drag-over");
                        const dragId = window.__chDrag;
                        window.__chDrag = null;
                        if (!dragId || dragId === +el.dataset.id) return;
                        const rect = el.getBoundingClientRect();
                        await applyChapterMove(dragId, +el.dataset.id, e.clientY < rect.top + rect.height / 2);
                    });
                });
                return;
            }
            if (chapters.length <= TOC_GROUP_N) {
                chapters.forEach(ch => dir.appendChild(tocItem(ch)));
            } else {
                /* 千章折叠分组：分组头仅存文本节点，未展开组不生成章节子项 */
                const openSet = tocOpenSet();
                const curIdx = chapters.findIndex(c => c.id === curSel);
                if (curIdx >= 0) openSet.add(Math.floor(curIdx / TOC_GROUP_N));   // 当前章所在组自动展开
                for (let gi = 0; gi * TOC_GROUP_N < chapters.length; gi++) {
                    const g = chapters.slice(gi * TOC_GROUP_N, (gi + 1) * TOC_GROUP_N);
                    const open = openSet.has(gi);
                    const head = document.createElement("div");
                    head.className = "ch-group-head" + (open ? " open" : "");
                    head.innerHTML =
                        '<span class="ch-group-arrow">▸</span>第 ' + (gi * TOC_GROUP_N + 1) + "-" +
                        (gi * TOC_GROUP_N + g.length) + " 章" +
                        '<span class="ch-group-cnt">（' + g.length + " 章）</span>";
                    head.addEventListener("click", () => toggleGroup(gi));
                    // 分组头作为跨组拖放目标：拖到组头上半→该组第一章前，下半→该组末章后
                    head.addEventListener("dragover", (e) => {
                        if (!window.__chDrag) return;
                        e.preventDefault();
                        head.classList.add("drag-over");
                    });
                    head.addEventListener("dragleave", () => head.classList.remove("drag-over"));
                    head.addEventListener("drop", async (e) => {
                        head.classList.remove("drag-over");
                        const dragId = window.__chDrag;
                        if (!dragId || !g.length) return;
                        e.preventDefault();
                        window.__chDrag = null;
                        const rect = head.getBoundingClientRect();
                        const toFirst = e.clientY < rect.top + rect.height / 2;
                        const target = toFirst ? g[0].id : g[g.length - 1].id;
                        await applyChapterMove(dragId, target, toFirst);
                    });
                    dir.appendChild(head);
                    if (!open) continue;
                    const box = document.createElement("div");
                    box.className = "ch-group-body";
                    g.forEach(ch => box.appendChild(tocItem(ch)));
                    dir.appendChild(box);
                }
            }
            const on = $(".ch-dir-item.on", dir);
            if (on && opts && opts.scroll) on.scrollIntoView({ block: "nearest" });
        }

        /* 「移动到…」精确跳位对话框：按标题/序号搜索目标位置（跨组长距移动手段） */
        function openMoveToDialog(srcId) {
            const chapters = col.chapters || [];
            const src = chapters.find(c => c.id === srcId);
            if (!src) return;
            openModal({
                title: "移动「" + (src.title || "未命名章节") + "」到…",
                html:
                    '<div class="mb-3"><input class="inp mv-q" placeholder="按章节标题或序号搜索目标位置…"></div>' +
                    '<div class="mv-results" style="max-height:340px;overflow:auto"></div>',
                onMount: (panel) => {
                    const q = $(".mv-q", panel), box = $(".mv-results", panel);
                    const idxMap = new Map(chapters.map((c, i) => [c.id, i]));
                    const rowHtml = (ch) => {
                        const idx = idxMap.get(ch.id);
                        return '<div class="mv-row" data-id="' + ch.id + '">' +
                            '<span class="mv-idx">第 ' + (idx + 1) + " 章</span>" +
                            '<span class="mv-title">' + escapeHtml(ch.title || "未命名章节") + "</span>" +
                            (ch.id === srcId
                                ? '<span class="text-xs text-muted">（当前章节）</span>'
                                : '<span class="mv-acts">' +
                                  '<button type="button" class="btn btn-outline btn-xs" data-pos="before">移到它前面</button>' +
                                  '<button type="button" class="btn btn-outline btn-xs" data-pos="after">移到它后面</button>' +
                                  "</span>") +
                            "</div>";
                    };
                    const render = () => {
                        const kw = q.value.trim().toLowerCase();
                        const num = /^\d+$/.test(q.value.trim()) ? +q.value.trim() : null;
                        const list = kw
                            ? chapters.filter(c => (c.title || "未命名章节").toLowerCase().includes(kw))
                            : chapters.slice(0, 30);
                        box.innerHTML =
                            (num && num >= 1 && num <= chapters.length
                                ? '<div class="mb-2"><button type="button" class="btn btn-sm mv-direct">移到第 ' +
                                  num + " 章位置（插入为第 " + num + " 章）</button></div>"
                                : "") +
                            (list.length
                                ? list.map(rowHtml).join("")
                                : '<div class="text-sm text-muted">无匹配章节</div>');
                    };
                    q.addEventListener("input", render);
                    box.addEventListener("click", async (e) => {
                        if (e.target.closest(".mv-direct")) {
                            const n = +q.value.trim();
                            const arr = col.chapters;
                            const from = arr.findIndex(c => c.id === srcId);
                            if (from < 0) return;
                            closeModal(panel.parentNode);
                            const moved = arr.splice(from, 1)[0];
                            arr.splice(Math.min(Math.max(n - 1, 0), arr.length), 0, moved);
                            await persistChapterOrder(arr);
                            return;
                        }
                        const btn = e.target.closest("button[data-pos]");
                        const row = btn && btn.closest(".mv-row");
                        if (!row) return;
                        closeModal(panel.parentNode);
                        await applyChapterMove(srcId, +row.dataset.id, btn.dataset.pos === "before");
                    });
                    render();
                    q.focus();
                },
            });
        }

        /* ---- 合集关系子图（人际关系只读 / 自定义连线可编辑，支持导出图片）与出场提及索引 ---- */
        function openRelGraphModal() {
            if (typeof echarts === "undefined") {
                toast("图表组件（ECharts）未加载，请检查网络后刷新重试", "error");
                return;
            }
            openModal({
                title: "合集关系子图",
                wide: true,
                html:
                    '<div class="flex items-center gap-3 mb-2" style="flex-wrap:wrap">' +
                        '<label class="flex items-center gap-1 text-sm" style="cursor:pointer">' +
                            '<input type="radio" name="relgraph-mode" value="rel" checked> 人际关系（角色档案）</label>' +
                        '<label class="flex items-center gap-1 text-sm" style="cursor:pointer">' +
                            '<input type="radio" name="relgraph-mode" value="custom"> 自定义连线（可编辑）</label>' +
                        '<span style="flex:1"></span>' +
                        '<button type="button" class="btn btn-outline btn-xs" id="relgraph-export">⬇ 导出图片</button>' +
                    "</div>" +
                    '<div class="text-xs text-muted mb-2" id="relgraph-tip"></div>' +
                    '<div style="position:relative">' +
                        '<div id="col-rel-chart" style="width:100%;height:460px;"></div>' +
                        '<div id="relgraph-empty" class="hidden" style="position:absolute;inset:0;background:var(--paper,#fbf7ec)"></div>' +
                    "</div>",
                onMount: (panel) => {
                    const el = $("#col-rel-chart", panel);
                    const tipEl = $("#relgraph-tip", panel);
                    const emptyEl = $("#relgraph-empty", panel);
                    const chart = echarts.init(el);
                    let customSel = null;   // 自定义模式：已点选的第一个角色 node id（"c<cid>"）
                    let customNodes = [], customEdges = [];
                    const TIPS = {
                        rel: "节点为该合集绑定的角色（含角色状态）；连线 = 二者间的人际关系（角色档案的手工关系 + 档案好感派生，只读，互向合并为一条）。",
                        custom: "【用法】默认无连线：编辑模式下依次点击两个角色节点即可建立连线，可选择「双向 / A→单向 / B→单向」，单向连线带箭头、互逆两条可并存；点击连线可修改方向与备注或删除。连线仅保存在本合集页面呈现，不影响角色档案人际关系与任何正文。",
                    };
                    function showEmpty(html) {
                        emptyEl.innerHTML = html;
                        emptyEl.classList.remove("hidden");
                    }
                    function hideEmpty() { emptyEl.classList.add("hidden"); }

                    function baseSeries(nodes, links) {
                        return {
                            type: "graph", layout: "force", roam: true,
                            data: nodes, links: links,
                            force: { repulsion: 420, edgeLength: 130, gravity: 0.12 },
                            emphasis: { focus: "adjacency" },
                        };
                    }
                    /* 圆形头像：canvas 中心方形裁切封面 → 2x dataURL（同源图片，导出图片可用）；
                       加载失败返回 null，节点回退占位色块 */
                    function circleAvatar(url, size) {
                        return new Promise((resolve) => {
                            const img = new Image();
                            img.onload = () => {
                                try {
                                    const cv = document.createElement("canvas");
                                    cv.width = cv.height = size * 2;   // 2x 抗锯齿
                                    const ctx = cv.getContext("2d");
                                    ctx.beginPath();
                                    ctx.arc(size, size, size, 0, Math.PI * 2);
                                    ctx.clip();
                                    const s = Math.min(img.width, img.height);   // 中心方形裁切
                                    ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s,
                                                  0, 0, size * 2, size * 2);
                                    resolve(cv.toDataURL("image/png"));
                                } catch (_) { resolve(null); }
                            };
                            img.onerror = () => resolve(null);
                            img.src = imgUrl(url);
                        });
                    }
                    /* 节点样式：有封面 → 真实圆形立绘头像（image symbol），名称自动隐藏
                       （图像已可辨识角色，避免文字压图信息重复；hover tooltip 仍显示全名+状态）；
                       无封面 → 暖棕占位圆 + 描边层次（统一色调，不再落入 ECharts 默认蓝色盘）+ 名称标签；
                       selected（自定义模式点选态）保持金棕高亮 */
                    function nodeOption(n, selected) {
                        const o = {
                            id: n.id, name: n.name,
                            symbolSize: 46,
                            character_id: n.character_id,
                            state_name: n.state_name,
                            label: { show: !n.avatar, fontSize: 11 },
                            itemStyle: selected
                                ? { color: "#b98a3e", borderColor: "#6b5433", borderWidth: 3 }
                                : { color: "#d9c8a8", borderColor: "#c4ab7e", borderWidth: 2 },
                        };
                        if (n.avatar) o.symbol = "image://" + n.avatar;
                        return o;
                    }
                    function relLinks(edges) {
                        return edges.map(e => ({
                            source: e.source, target: e.target,
                            description: e.description,
                            lineStyle: {
                                color: e.color || "#8b7355",
                                width: 2,
                                curveness: 0.15,
                                type: e.bidirectional ? "solid" : "dashed",
                            },
                            symbol: e.bidirectional ? ["circle", "circle"] : ["circle", "arrow"],
                            symbolSize: e.bidirectional ? 4 : 7,
                        }));
                    }
                    async function renderRel() {
                        const g = await api("/api/collections/" + CID + "/relations-graph");
                        if (!g.nodes.length) {
                            showEmpty('<div class="empty-tip"><div class="empty-icon">🕸️</div>' +
                                '<div class="empty-main">该合集未绑定角色或无关系数据</div>' +
                                '<div class="empty-sub">在「⚙ 合集设置」中绑定角色后即可查看</div></div>');
                            return;
                        }
                        // 并行预处理圆形头像（失败自动回退占位色块）
                        await Promise.all(g.nodes.map(async n => {
                            if (n.cover) n.avatar = await circleAvatar(n.cover, 46);
                        }));
                        hideEmpty();
                        chart.clear();
                        chart.setOption({
                            tooltip: {
                                formatter: (p) => p.dataType === "edge"
                                    ? escapeHtml(p.data.description || "（无描述）")
                                    : escapeHtml(p.data.state_name
                                        ? p.data.name + "（" + p.data.state_name + "）"
                                        : p.data.name),
                            },
                            series: [baseSeries(
                                g.nodes.map(n => nodeOption(n, false)),
                                relLinks(g.edges))],
                        });
                    }

                    /* ---- 自定义连线模式 ---- */
                    async function renderCustom(keepSel) {
                        const [m, edgesRaw] = await Promise.all([
                            api("/api/collections/" + CID + "/mentions"),
                            api("/api/collections/" + CID + "/graph-edges"),
                        ]);
                        if (!(m.characters || []).length) {
                            showEmpty('<div class="empty-tip"><div class="empty-icon">🕸️</div>' +
                                '<div class="empty-main">该合集未绑定角色</div>' +
                                '<div class="empty-sub">在「⚙ 合集设置」中绑定角色后即可编辑连线</div></div>');
                            return;
                        }
                        hideEmpty();
                        customNodes = m.characters.map(c => ({
                            id: "c" + c.character_id, character_id: c.character_id,
                            name: c.name || "?",
                            state_name: ((c.states || [])[0] || {}).state_name,
                            cover: c.cover,
                        }));
                        // 并行预处理圆形头像（与人际关系模式同款视觉；失败自动回退占位色块）
                        await Promise.all(customNodes.map(async n => {
                            if (n.cover) n.avatar = await circleAvatar(n.cover, 46);
                        }));
                        if (!keepSel) customSel = null;
                        customEdges = (edgesRaw || []).map(e => ({
                            id: e.id,
                            from_char: Math.min(e.from_char, e.to_char),
                            to_char: Math.max(e.from_char, e.to_char),
                            direction: e.direction || "both",
                            note: e.note || "",
                        }));
                        drawCustom();
                    }
                    const DIR_LABEL = { both: "双向", ab: "单向 A→B", ba: "单向 B→A" };
                    function drawCustom() {
                        chart.clear();
                        chart.setOption({
                            tooltip: {
                                formatter: (p) => p.dataType === "edge"
                                    ? escapeHtml((p.data.dirLabel ? p.data.dirLabel + " · " : "") +
                                        (p.data.note ? "备注：" + p.data.note : "（无备注，点击连线可编辑）"))
                                    : escapeHtml(p.data.state_name
                                        ? p.data.name + "（" + p.data.state_name + "）"
                                        : p.data.name),
                            },
                            series: [baseSeries(
                                customNodes.map(n => nodeOption(n, customSel === n.id)),
                                customEdges.flatMap(e => {
                                    const lo = "c" + e.from_char, hi = "c" + e.to_char;
                                    // 方向渲染：both 单线无箭头；ab/ba 单线箭头指向被指方，
                                    // 互逆两条以反向弯曲错开呈现，互不遮挡
                                    const mk = (source, target, curveness) => ({
                                        source, target,
                                        id: e.id, direction: e.direction,
                                        dirLabel: DIR_LABEL[e.direction] || e.direction,
                                        from_char: e.from_char, to_char: e.to_char, note: e.note,
                                        lineStyle: { color: "#a07a4a", width: 2, curveness, type: "solid" },
                                        symbol: ["circle", "arrow"], symbolSize: [4, 8],
                                        label: e.note ? { show: true, formatter: "✎", fontSize: 12, color: "#8a7150" } : undefined,
                                    });
                                    if (e.direction === "ab") return [mk(lo, hi, 0.12)];
                                    if (e.direction === "ba") return [mk(hi, lo, 0.12)];
                                    return [mk(lo, hi, 0)];
                                }))],
                        });
                    }
                    async function saveEdge(fc, tc, note, direction) {
                        await api("/api/collections/" + CID + "/graph-edges",
                            { method: "POST", body: { from_char: fc, to_char: tc, note, direction } }, "graph-edge");
                        toast("连线已保存", "ok");
                        await renderCustom(true);
                    }
                    function askNote(fc, tc, existing, isEdit) {
                        // qmodal 点按钮即关闭弹窗，输入值需在关闭前捕获（document 级 input 监听）
                        let noteVal = existing ? existing.note : "";
                        let dirVal = existing ? (existing.direction || "both") : "both";
                        const nameOf = (cid) => escapeHtml((customNodes.find(n => n.character_id === cid) || {}).name || cid);
                        const onInput = (e) => { if (e.target && e.target.id === "ge-note") noteVal = e.target.value; };
                        const onDir = (e) => { if (e.target && e.target.name === "ge-dir") dirVal = e.target.value; };
                        document.addEventListener("input", onInput);
                        document.addEventListener("change", onDir);
                        const dirRadio = (val, label) =>
                            '<label class="flex items-center gap-1 text-sm" style="cursor:pointer">' +
                            '<input type="radio" name="ge-dir" value="' + val + '"' +
                            (dirVal === val ? " checked" : "") + "> " + label + "</label>";
                        const dirLine = isEdit
                            ? '<div class="flex items-center gap-3 text-sm mb-2" style="flex-wrap:wrap"><span class="text-muted">连线方向</span>' +
                              dirRadio("both", "双向") + dirRadio("ab", nameOf(fc) + " → " + nameOf(tc)) +
                              dirRadio("ba", nameOf(tc) + " → " + nameOf(fc)) + "</div>"
                            : '<div class="flex items-center gap-3 text-sm mb-2" style="flex-wrap:wrap"><span class="text-muted">连线方向</span>' +
                              '<label class="flex items-center gap-1 text-sm" style="cursor:pointer">' +
                              '<input type="radio" name="ge-dir" value="both" checked> 双向</label>' +
                              '<label class="flex items-center gap-1 text-sm" style="cursor:pointer">' +
                              '<input type="radio" name="ge-dir" value="ab"> ' + nameOf(fc) + " → " + nameOf(tc) + "（单向）</label>" +
                              '<label class="flex items-center gap-1 text-sm" style="cursor:pointer">' +
                              '<input type="radio" name="ge-dir" value="ba"> ' + nameOf(tc) + " → " + nameOf(fc) + "（单向）</label></div>";
                        qmodal({
                            title: isEdit ? "编辑连线" : "建立连线",
                            html:
                                '<div class="text-sm mb-2">连接 <b>' +
                                nameOf(fc) + " — " + nameOf(tc) + "</b></div>" +
                                dirLine +
                                '<input class="inp" id="ge-note" maxlength="100" placeholder="连线备注（如：同门师兄弟 / 宿敌，≤100 字）" value="' +
                                escapeHtml(noteVal) + '">' +
                                '<div class="text-xs text-muted mt-2">同一对角色可同时存在两条互逆单向；改为「双向」会合并既有单向连线。</div>',
                            buttons: (isEdit
                                ? [{ text: "删除连线", value: "del", type: "danger" }]
                                : []).concat([
                                    { text: "取消", value: 0, type: "ghost" },
                                    { text: "保存", value: "save", type: "primary" },
                                ]),
                        }).then(async (v) => {
                            document.removeEventListener("input", onInput);
                            document.removeEventListener("change", onDir);
                            if (!v) return;
                            if (v === "del") {
                                try {
                                    await api("/api/collections/" + CID + "/graph-edges",
                                        { method: "DELETE", body: { id: existing.id } }, "graph-edge");
                                    toast("连线已删除", "ok");
                                    await renderCustom(true);
                                } catch (e) { toast(e.message, "error"); }
                                return;
                            }
                            await saveEdge(fc, tc, noteVal.trim(), dirVal);
                        });
                        // qmodal 渲染后聚焦输入框
                        setTimeout(() => { const i = $("#ge-note"); if (i) i.focus(); }, 120);
                    }
                    chart.on("click", async (p) => {
                        if (curMode !== "custom") return;
                        if (p.dataType === "edge") {
                            if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
                            const e = customEdges.find(x => x.id === p.data.id) ||
                                customEdges.find(x => x.from_char === p.data.from_char && x.to_char === p.data.to_char);
                            askNote(p.data.from_char, p.data.to_char, e, true);
                            return;
                        }
                        if (p.dataType === "node") {
                            if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看（编辑模式下点击两个节点建立连线）", "warn"); return; }
                            const nid = p.data.id;
                            if (!customSel) {
                                customSel = nid;
                                drawCustom();
                                return;
                            }
                            if (customSel === nid) { customSel = null; drawCustom(); return; }
                            const fc = +customSel.slice(1), tc = p.data.character_id;
                            customSel = null;
                            askNote(fc, tc, "", false);
                        }
                    });
                    let curMode = "rel";

                    async function switchMode(mode) {
                        curMode = mode;
                        tipEl.textContent = TIPS[mode] || "";
                        try {
                            if (mode === "rel") await renderRel();
                            else await renderCustom(false);
                        } catch (e) { toast(e.message, "error"); }
                    }
                    $$('input[name="relgraph-mode"]', panel).forEach(r => {
                        r.addEventListener("change", () => { if (r.checked) switchMode(r.value); });
                    });
                    $("#relgraph-export", panel).onclick = () => {
                        try {
                            const url = chart.getDataURL({ type: "png", pixelRatio: 2,
                                backgroundColor: getComputedStyle(document.documentElement).getPropertyValue("--paper").trim() || "#fbf7ec" });
                            const a = document.createElement("a");
                            a.download = window.safeFileName((col.name || "合集") + "_关系子图_" +
                                (curMode === "custom" ? "自定义连线" : "人际关系"), "合集_关系子图") + ".png";
                            a.href = url;
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                            toast("子图已导出", "ok");
                        } catch (e) { toast(e.message || "导出失败", "error"); }
                    };
                    switchMode("rel");
                    const onRz = () => chart.resize();
                    window.addEventListener("resize", onRz);
                    const obs = new MutationObserver(() => {
                        if (!document.body.contains(el)) {
                            window.removeEventListener("resize", onRz);
                            chart.dispose();
                            obs.disconnect();
                        }
                    });
                    obs.observe(document.body, { childList: true, subtree: true });
                },
            });
        }

        function openMentionsModal() {
            openModal({
                title: "角色出场索引",
                wide: true,
                html:
                    '<div class="text-xs text-muted mb-2">统计每个角色<b>出现在几个章节</b>。口径：未手动登记时按正文 + 标题的子串匹配自动统计' +
                    '（对话、闪回、同名碰撞均计数，不承诺出场权威性）；<b>手动登记</b>的章节以手动为准（含状态多选，不影响章节正文）。' +
                    '<button type="button" class="btn btn-outline btn-xs" id="mention-export" style="margin-left:8px">⬇ 导出图片</button></div>' +
                    '<div id="col-mention-box" class="loading-tip">正在扫描全部章节正文…</div>',
                onMount: (panel) => {
                    const box = $("#col-mention-box", panel);
                    let M = null;   // mentions 数据缓存

                    const stateName = (c, sid) => {
                        const st = (c.states || []).find(s => s.state_id === sid);
                        return st ? st.state_name : "状态#" + sid;
                    };
                    // 角色有效出场：手动登记非空则以手动为准，否则自动提及
                    function effective(c) {
                        const key = String(c.character_id);
                        const man = (M.manual || {})[key] || {};
                        const manCh = Object.keys(man);
                        if (manCh.length) {
                            return {
                                type: "manual",
                                entries: manCh.map(chid => ({
                                    chapter_id: +chid,
                                    state_ids: man[chid] || [],
                                })),
                            };
                        }
                        const autoCh = Object.keys((M.auto || {})[key] || {});
                        return {
                            type: "auto",
                            entries: autoCh.map(chid => ({
                                chapter_id: +chid,
                                count: (M.auto[key] || {})[chid] || 0,
                            })),
                        };
                    }
                    const chapById = () => new Map((M.chapters || []).map(ch => [ch.id, ch]));

                    function render() {
                        if (!(M.characters || []).length) {
                            box.className = "";
                            box.innerHTML = '<div class="empty-tip"><div class="empty-icon">👥</div>' +
                                '<div class="empty-main">该合集未绑定角色</div>' +
                                '<div class="empty-sub">在「⚙ 合集设置」中绑定角色后可生成出场索引</div></div>';
                            return;
                        }
                        box.className = "";
                        box.innerHTML = '<div class="mention-list">' + M.characters.map(c => {
                            const eff = effective(c);
                            const nCh = eff.entries.length;
                            return '<div class="mention-row" data-cid="' + c.character_id + '">' +
                                '<div class="mention-row-head">' +
                                    '<span class="mention-name">' + escapeHtml(c.name || "?") + "</span>" +
                                    (c.aliases.length ? '<span class="text-xs text-muted" title="别名：' +
                                        escapeHtml(c.aliases.join("、")) + '">别名 ' + c.aliases.length + " 个</span>" : "") +
                                    '<span class="chip chip-static text-xs">出现 ' + nCh + " 章</span>" +
                                    '<span class="text-xs ' + (eff.type === "manual" ? "mention-tag-man" : "mention-tag-auto") + '">' +
                                        (eff.type === "manual" ? "手动登记" : "自动统计") + "</span>" +
                                    '<span style="flex:1"></span>' +
                                    '<button type="button" class="btn btn-outline btn-xs mention-view">查看章节</button>' +
                                    '<button type="button" class="btn btn-outline btn-xs mention-edit" data-edit-only>编辑章节</button>' +
                                "</div>" +
                                '<div class="mention-detail hidden"></div>' +
                            "</div>";
                        }).join("") + "</div>";
                        $$(".mention-row", box).forEach(row => {
                            const c = M.characters.find(x => String(x.character_id) === row.dataset.cid);
                            const eff = effective(c);
                            const detail = $(".mention-detail", row);
                            $(".mention-view", row).onclick = () => {
                                if (detail.classList.contains("hidden")) {
                                    const cmap = chapById();
                                    detail.innerHTML = eff.entries.length
                                        ? eff.entries.map(en => {
                                            const ch = cmap.get(en.chapter_id);
                                            const idx = (M.chapters || []).findIndex(x => x.id === en.chapter_id);
                                            const stTags = eff.type === "manual"
                                                ? (en.state_ids || []).map(s =>
                                                    '<span class="rtag rtag-support">' + escapeHtml(stateName(c, s)) + "</span>").join("")
                                                : '<span class="text-xs text-muted">提及 ' + (en.count || 0) + " 次</span>";
                                            return '<div class="mention-ch-row"><span class="text-xs text-muted">第 ' +
                                                (idx + 1) + " 章</span> " + escapeHtml(ch ? ch.title : "已删除章节") +
                                                " " + stTags + "</div>";
                                        }).join("")
                                        : '<div class="text-xs text-muted" style="padding:4px 0">无出场记录</div>';
                                    detail.classList.remove("hidden");
                                } else {
                                    detail.classList.add("hidden");
                                }
                            };
                            $(".mention-edit", row).onclick = () => {
                                if (!window.EDIT_MODE) { toast("当前为浏览模式，仅可查看", "warn"); return; }
                                openAppearanceEditor(c);
                            };
                        });
                    }

                    /* ---- 单角色出场章节编辑（增 / 删 / 改状态多选；独立登记表，不影响正文） ---- */
                    function openAppearanceEditor(c) {
                        const cmap = chapById();
                        const eff = effective(c);
                        const multi = (c.states || []).length > 1;
                        const rowHtml = (en) => {
                            const ch = cmap.get(en.chapter_id);
                            const idx = (M.chapters || []).findIndex(x => x.id === en.chapter_id);
                            const stChips = multi
                                ? (c.states || []).map(s =>
                                    '<label class="ap-st-chip"><input type="checkbox" data-sid="' + s.state_id + '"' +
                                    ((en.state_ids || []).includes(s.state_id) ? " checked" : "") + ">" +
                                    escapeHtml(s.state_name || "状态#" + s.state_id) + "</label>").join("")
                                : "";
                            return '<div class="ap-row" data-chid="' + en.chapter_id + '">' +
                                '<span class="text-xs text-muted">第 ' + (idx + 1) + " 章</span>" +
                                '<span class="ap-title">' + escapeHtml(ch ? ch.title : "已删除章节") + "</span>" +
                                (multi ? '<span class="ap-states">' + stChips + "</span>" : "") +
                                '<button type="button" class="btn btn-outline btn-xs ap-del" title="移除该章出场登记">✕ 移除</button>' +
                                "</div>";
                        };
                        openModal({
                            title: "编辑出场章节 · " + (c.name || "?"),
                            wide: true,
                            html:
                                '<div class="text-xs text-muted mb-2">增删改仅作用于<b>出场登记</b>（独立记录），不会修改章节正文；' +
                                "登记后该角色的出场索引以手动为准。" +
                                (multi ? "该角色存在多个绑定状态，添加章节时需勾选出现的状态（可多选）。" : "") + "</div>" +
                                '<div id="ap-list">' + (eff.entries.length ? eff.entries.map(rowHtml).join("")
                                    : '<div class="ap-empty-tip text-sm text-muted mb-2">暂无出场章节，点击下方「添加章节」登记。</div>') + "</div>" +
                                '<div class="ap-add mt-3 pt-3" style="border-top:1px dashed rgba(139,115,85,.25)">' +
                                    '<div class="flex gap-2 items-center mb-2" style="flex-wrap:wrap">' +
                                        '<input class="inp inp-sm" id="ap-search" placeholder="搜索要添加的章节（标题 / 正文）…" style="max-width:260px">' +
                                        '<span class="text-xs text-muted">已有登记的章节不会重复出现在候选中</span>' +
                                    "</div>" +
                                    '<div id="ap-add-states" class="hidden" style="margin-bottom:6px"></div>' +
                                    '<div id="ap-candidates"></div>' +
                                "</div>",
                            onMount: (p2) => {
                                const mask = p2.parentNode;
                                const listEl = $("#ap-list", p2);
                                const candEl = $("#ap-candidates", p2);
                                const addStates = $("#ap-add-states", p2);
                                const searchInp = $("#ap-search", p2);

                                function bindRows(scope) {
                                    $$(".ap-row", scope || listEl).forEach(rw => {
                                        const chid = +rw.dataset.chid;
                                        $$(".ap-st-chip input", rw).forEach(cb => {
                                            cb.addEventListener("change", async () => {
                                                const sids = $$(".ap-st-chip input:checked", rw).map(x => +x.dataset.sid);
                                                try {
                                                    await api("/api/collections/" + CID + "/appearances",
                                                        { method: "DELETE", body: { chapter_id: chid, character_id: c.character_id } }, "ap-edit");
                                                    if (sids.length) {
                                                        await api("/api/collections/" + CID + "/appearances",
                                                            { method: "POST", body: { chapter_id: chid, character_id: c.character_id, state_ids: sids } }, "ap-edit");
                                                    }
                                                    const man = (M.manual || {})[String(c.character_id)] || {};
                                                    man[String(chid)] = sids;
                                                    M.manual[String(c.character_id)] = man;
                                                    toast("状态已更新", "ok");
                                                } catch (e) { toast(e.message, "error"); }
                                            });
                                        });
                                        $(".ap-del", rw).onclick = async () => {
                                            try {
                                                await api("/api/collections/" + CID + "/appearances",
                                                    { method: "DELETE", body: { chapter_id: chid, character_id: c.character_id } }, "ap-edit");
                                                rw.remove();
                                                const man = (M.manual || {})[String(c.character_id)] || {};
                                                delete man[String(chid)];
                                                if (!Object.keys(man).length) delete (M.manual || {})[String(c.character_id)];
                                                toast("已移除该章出场登记", "ok");
                                            } catch (e) { toast(e.message, "error"); }
                                        };
                                    });
                                }
                                bindRows();

                                async function refreshCandidates() {
                                    const q = searchInp.value.trim();
                                    const existing = new Set(Object.keys((M.manual || {})[String(c.character_id)] || {}).map(Number));
                                    const autoCh = new Set(Object.keys((M.auto || {})[String(c.character_id)] || {}).map(Number));
                                    let cands = (M.chapters || []).filter(ch => !existing.has(ch.id));
                                    if (q) {
                                        try {
                                            const hits = await api("/api/collections/" + CID + "/search?q=" +
                                                encodeURIComponent(q));
                                            const hitSet = new Set(hits.map(h => h.chapter_id));
                                            cands = cands.filter(ch => hitSet.has(ch.id) ||
                                                (ch.title || "").includes(q));
                                        } catch (_) { /* 搜索失败时退化为标题过滤 */ }
                                    }
                                    candEl.innerHTML = cands.length
                                        ? cands.slice(0, 30).map(ch =>
                                            '<div class="ap-cand" data-chid="' + ch.id + '">' +
                                                '<span class="ap-title">' + escapeHtml(ch.title) +
                                                (autoCh.has(ch.id) ? '<span class="text-xs text-muted">（正文自动提及）</span>' : "") +
                                                "</span>" +
                                                '<button type="button" class="btn btn-outline btn-xs ap-add-btn">＋ 登记</button></div>').join("")
                                        : '<div class="text-xs text-muted">无候选章节</div>';
                                    $$(".ap-cand", candEl).forEach(cd => {
                                        $(".ap-add-btn", cd).onclick = async () => {
                                            const chid = +cd.dataset.chid;
                                            let sids;
                                            if (multi) {
                                                const checked = $$("#ap-add-states input:checked").map(x => +x.dataset.sid);
                                                if (!checked.length) { toast("请先勾选该章出现的角色状态（可多选）", "warn"); return; }
                                                sids = checked;
                                            } else {
                                                sids = [(c.states || [])[0].state_id];
                                            }
                                            try {
                                                await api("/api/collections/" + CID + "/appearances",
                                                    { method: "POST", body: { chapter_id: chid, character_id: c.character_id, state_ids: sids } }, "ap-edit");
                                                const man = (M.manual || {})[String(c.character_id)] || {};
                                                man[String(chid)] = sids;
                                                M.manual[String(c.character_id)] = man;
                                                // 插入登记行（保持章节顺序）
                                                const en = { chapter_id: chid, state_ids: sids };
                                                const tmp = document.createElement("div");
                                                tmp.innerHTML = buildRowHtml(en);
                                                const newRow = tmp.firstChild;
                                                const rows = $$(".ap-row", listEl);
                                                let anchor = null;
                                                for (const r of rows) {
                                                    if (+r.dataset.chid > chid) { anchor = r; break; }
                                                }
                                                listEl.insertBefore(newRow, anchor);
                                                if ($(".ap-empty-tip", listEl)) $(".ap-empty-tip", listEl).remove();
                                                bindRows(newRow);   // 仅绑定新行，避免既有行重复挂监听
                                                cd.remove();
                                                toast("出场登记已保存", "ok");
                                            } catch (e) { toast(e.message, "error"); }
                                        };
                                    });
                                }
                                function buildRowHtml(en) { return rowHtml(en); }
                                if (multi) {
                                    addStates.classList.remove("hidden");
                                    addStates.innerHTML = '<span class="text-xs text-muted mr-2">新登记章节的状态（可多选）：</span>' +
                                        (c.states || []).map(s =>
                                            '<label class="ap-st-chip"><input type="checkbox" data-sid="' + s.state_id + '">' +
                                            escapeHtml(s.state_name || "状态#" + s.state_id) + "</label>").join("");
                                }
                                let timer = null;
                                searchInp.addEventListener("input", () => {
                                    clearTimeout(timer);
                                    timer = setTimeout(refreshCandidates, 250);
                                });
                                refreshCandidates();
                                $(".modal-foot", mask).innerHTML =
                                    '<button type="button" class="btn btn-gold btn-sm" id="ap-done">完成</button>';
                                $("#ap-done", mask).onclick = () => {
                                    closeModal(mask);
                                    render();   // 回到主视图刷新章节数与来源标记
                                };
                            },
                        });
                    }

                    /* ---- 导出为图片（纯 block DOM 重建 + html2canvas） ---- */
                    $("#mention-export", panel).onclick = async () => {
                        if (!M) { toast("数据尚未加载完成", "warn"); return; }
                        let exp = null;
                        try {
                            toast("正在生成图片…");
                            await ensureHtml2canvas();
                            const cmap = chapById();
                            exp = document.createElement("div");
                            exp.style.cssText = "position:fixed;left:-9999px;top:0;width:760px;";
                            exp.innerHTML =
                                '<div class="mention-export-card">' +
                                    '<div class="mention-export-title">角色出场索引 · ' + escapeHtml(col.name || "") + "</div>" +
                                    (M.characters || []).map(c => {
                                        const eff = effective(c);
                                        const cmapList = eff.entries.map(en => {
                                            const ch = cmap.get(en.chapter_id);
                                            const stTxt = eff.type === "manual"
                                                ? "（" + (en.state_ids || []).map(s => stateName(c, s)).join("、") + "）"
                                                : "（提及 " + (en.count || 0) + " 次）";
                                            return escapeHtml(ch ? ch.title : "已删除章节") + stTxt;
                                        }).join("、");
                                        return '<div class="mention-export-row"><b>' + escapeHtml(c.name || "?") +
                                            "</b>：出现 " + eff.entries.length + " 章 — " +
                                            (cmapList || "无") + "</div>";
                                    }).join("") +
                                    '<div class="text-xs text-muted" style="margin-top:8px">口径：手动登记优先，未登记角色按正文子串自动统计；不承诺出场权威性</div>' +
                                "</div>";
                            document.body.appendChild(exp);
                            await window.forceLoadImages(exp);
                            const canvas = await html2canvas(exp, { scale: 2, backgroundColor: "#fbf7ec", logging: false, useCORS: true });
                            const a = document.createElement("a");
                            a.download = window.safeFileName((col.name || "合集") + "_出场索引", "合集_出场索引") + ".png";
                            a.href = canvas.toDataURL("image/png");
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                            toast("出场索引图片已生成", "ok");
                        } catch (e) {
                            toast(e.message || "导出失败", "error");
                        } finally {
                            if (exp) exp.remove();
                        }
                    };

                    api("/api/collections/" + CID + "/mentions").then(m => {
                        M = m;
                        render();
                    }).catch(e => {
                        box.className = "";
                        box.innerHTML = '<div class="text-sm text-muted">加载失败：' + escapeHtml(e.message) + "</div>";
                    });
                },
            });
        }

        /* ---- 章节选择与阅读 ---------------- */
        /* ---- G9/P3：切换章节前的脏检查守卫 ----
           editorSnapshot 记录当前编辑器初始（或草稿恢复后）内容；切换/新建前对比，
           有未落库修改时先立即 flush 草稿（不等 1.2s 防抖），再由用户确认放弃。 */
        let editorSnapshot = null;

        async function guardChapterDirty() {
            const reader = $("#col-reader", detailBox);
            const taEl = reader && $(".ch-ta", reader);
            if (!taEl || !editorSnapshot) return true;   // 无编辑器打开
            const tiEl = $(".ch-ed-title", reader);
            const cur = { title: tiEl ? tiEl.value : "", content: taEl.value };
            if (cur.title === editorSnapshot.title && cur.content === editorSnapshot.content) return true;
            clearTimeout(draftTimer);   // flush：立即留存草稿（防抖不再等待）
            try {
                await api("/api/drafts/" + draftKey(),
                    { method: "POST", body: { title: cur.title, content: cur.content } });
            } catch (_) { /* 草稿保存失败不打扰，确认框仍兜底 */ }
            const v = await qmodal({
                title: "有未保存的修改",
                html: "<p>当前章节内容尚未保存到章节（已自动留存草稿，切回后可恢复）。</p>",
                buttons: [
                    { text: "继续编辑", value: 0, type: "ghost" },
                    { text: "放弃并切换", value: 1, type: "danger" },
                ],
            });
            return v === 1;
        }

        /** 选中章节。opts.trackResume（默认 true）：是否记为一次「阅读」并更新续读记录——
         *  用户主动发起的阅读（目录/续读/上一章/下一章/随机/搜索）记；恢复现场（hash 初始恢复）
         *  与保存新章后的自动打开不记，避免编辑产物污染「上次读到」 */
        async function selectChapter(id, opts = {}) {
            const trackResume = opts.trackResume !== false;
            if (!(await guardChapterDirty())) return;   // G9：切换前脏检查
            // 「上次读到」= 浏览模式下切换前所在的那一章（含其滚动位置）：切到新章时把旧章记为
            // 续读目标，页头胶囊实时变为「上次读到《旧章》」——翻页/跳章后可随时一键折返。
            // 当前章不计入（用户语义：显示的是"上一个"章节）；编辑模式与恢复现场不记录。
            if (!window.EDIT_MODE && trackResume && curSel != null && curSel !== id) {
                saveResume(curSel, window.scrollY);
                refreshResumePill();
            }
            isNew = false;
            curSel = id;
            renderToc({ scroll: true });   // 当前章所在分组自动展开并定位
            const reader = $("#col-reader", detailBox);
            if (!id) {
                curData = null;
                reader.innerHTML = '<div class="empty-tip">' +
                    '<div class="empty-icon">📖</div>' +
                    '<div class="empty-main">暂无章节</div>' +
                    '<div class="empty-sub">' +
                    (window.EDIT_MODE ? "点击左侧「＋ 新建章节」开始创作" : "该合集还没有章节") +
                    "</div></div>";
                return;
            }
            try {
                curData = await api("/api/chapters/" + id);
            } catch (e) {
                curData = null;
                reader.innerHTML = '<div class="empty-tip">' +
                    '<div class="empty-icon">⚠️</div>' +
                    '<div class="empty-main">章节加载失败</div>' +
                    '<div class="empty-sub">' + escapeHtml(e.message || "") + "</div></div>";
                toast(e.message, "error");
                return;
            }
            history.replaceState(null, "", "#ch" + id);
            if (window.EDIT_MODE) openChapterEditor();
            else renderReadView();
        }

        /* 浏览模式：只读正文（舒适排版 + 剧透状态 + 长文折叠 + 字数 + 章间导航 + 续读记忆） */
        function renderReadView() {
            const reader = $("#col-reader", detailBox);
            const d = curData;
            const chapters = col.chapters || [];
            const idx = chapters.findIndex(c => c.id === d.id);
            reader.innerHTML =
                '<div class="ch-read">' +
                    '<div class="flex items-center gap-2" style="flex-wrap:wrap">' +
                        '<div class="ch-read-title">' + escapeHtml(d.title || "未命名章节") + "</div>" +
                        '<span class="chip chip-static text-xs" title="剥离标记后字数">' +
                            fmtNum(d.word_count) + " 字</span>" +
                        '<span style="flex:1"></span>' +
                        '<button type="button" class="btn btn-outline btn-xs ch-export" title="导出本章节为 PDF / 长图 PNG / Word 文档">⬇ 导出…</button>' +
                    "</div>" +
                    '<div class="ch-read-time text-xs text-muted">更新于 ' +
                        escapeHtml(d.updated_at || "—") + "</div>" +
                    '<div class="rich-text ch-read-content">' + renderRich(d.content || "") + "</div>" +
                    (String(d.content || "").trim()
                        ? ""
                        : '<div class="text-sm text-muted" style="margin-top:12px">（本章暂无正文）</div>') +
                    '<div class="ch-nav flex items-center justify-between mt-3 pt-3" style="border-top:1px dashed rgba(139,115,85,.25);">' +
                        (idx > 0
                            ? '<button type="button" class="btn btn-outline btn-xs ch-prev">← 上一章</button>'
                            : "<span></span>") +
                        '<span class="text-xs text-muted">第 ' + (idx + 1) + " / " + chapters.length + " 章</span>" +
                        (idx >= 0 && idx < chapters.length - 1
                            ? '<button type="button" class="btn btn-outline btn-xs ch-next">下一章 →</button>'
                            : "<span></span>") +
                    "</div>" +
                "</div>";
            const ex = $(".ch-export", reader);
            if (ex) ex.onclick = () => openColExportModal();
            const prev = $(".ch-prev", reader), next = $(".ch-next", reader);
            if (prev) prev.onclick = () => selectChapter(chapters[idx - 1].id);
            if (next) next.onclick = () => selectChapter(chapters[idx + 1].id);
            const c = $(".ch-read-content", reader);
            if (wtermOn()) wrapWorldTerms(c);
            applySpoilerState(c);
            foldLong(c, 600);
            // 已读标记：当前章已阅读，目录行打勾（与续读记录解耦）
            markRead(d.id);
            // 「上次读到」不在此时写入——它由 selectChapter 在「切换章节」瞬间记录
            // （切换前所在章 + 当时滚动位置），因此胶囊始终指向"上一个章节"，
            // 当前章阅读/滚动不会覆盖它。此处仅刷新胶囊显示。
            refreshResumePill();
            renderToc();
        }

        /* ---- 合集章节导出配置弹窗（PDF / PNG 长图 / DOCX，千章自动分卷/分段） ---- */
        function openColExportModal() {
            const chapters = (col && col.chapters) || [];
            if (!chapters.length) { toast("该合集还没有章节，无法导出", "warn"); return; }
            const hasCur = !!curData && !!curData.id;
            const n = chapters.length;
            const docxVols = Math.ceil(n / DOCX_VOL);
            const pdfVols = Math.ceil(n / PDF_VOL);
            const imgSegs = Math.ceil(n / TOC_GROUP_N);
            const volSel = (name, vols, per) => {
                let h = '<select class="inp" name="' + name + '">';
                for (let i = 1; i <= vols; i++) {
                    h += '<option value="' + i + '">第 ' + i + " 卷（第 " +
                        ((i - 1) * per + 1) + "-" + Math.min(i * per, n) + " 章）</option>";
                }
                return h + "</select>";
            };
            openModal({
                title: "导出合集章节",
                html:
                    '<div class="mb-3">' +
                        '<label class="lbl">导出格式</label>' +
                        '<div class="ce-fmt-row">' +
                            '<label class="ce-opt"><input type="radio" name="ce-fmt" value="pdf" checked><span>PDF（打印排版）</span></label>' +
                            '<label class="ce-opt"><input type="radio" name="ce-fmt" value="img"><span>PNG 长图</span></label>' +
                            '<label class="ce-opt"><input type="radio" name="ce-fmt" value="docx"><span>Word（DOCX）</span></label>' +
                        "</div>" +
                    "</div>" +
                    '<div class="mb-3">' +
                        '<label class="lbl">导出范围</label>' +
                        '<div class="ce-fmt-row">' +
                            (hasCur
                                ? '<label class="ce-opt"><input type="radio" name="ce-scope" value="cur" checked><span>当前章节（' +
                                  escapeHtml(curData.title || "未命名章节") + "）</span></label>"
                                : "") +
                            '<label class="ce-opt"><input type="radio" name="ce-scope" value="all"' +
                            (hasCur ? "" : " checked") + '><span>全部章节合并（' + n + " 章）</span></label>" +
                        "</div>" +
                    "</div>" +
                    (docxVols > 1
                        ? '<div class="mb-3"><label class="lbl">Word 分卷</label>' +
                          '<div class="ce-fmt-row">' + volSel("ce-dvol", docxVols, DOCX_VOL) + "</div>" +
                          '<div class="text-xs text-muted">全章 ' + n + " 章超过单卷 " + DOCX_VOL +
                          " 章上限，按卷分文件导出（文件名含卷号）。</div></div>"
                        : "") +
                    (pdfVols > 1
                        ? '<div class="mb-3"><label class="lbl">PDF 分卷</label>' +
                          '<div class="ce-fmt-row">' + volSel("ce-pvol", pdfVols, PDF_VOL) + "</div>" +
                          '<div class="text-xs text-muted">超过 ' + PDF_VOL + " 章强制分卷渲染，每次打印一卷。</div></div>"
                        : "") +
                    '<div class="text-xs text-muted" id="ce-hint">PDF / 长图会保留正文的加粗、斜体、剧透、颜色与字号样式；DOCX 同样还原颜色与字号。浏览模式与编辑模式均可导出。</div>',
                onMount: (panel) => {
                    const hint = $("#ce-hint", panel);
                    const setHint = () => {
                        const fmt = ($("input[name=ce-fmt]:checked", panel) || {}).value;
                        if (fmt === "img" && imgSegs > 1) {
                            hint.textContent = "全章 " + n + " 章将按 " + TOC_GROUP_N +
                                " 章/段自动分段输出 " + imgSegs + " 张长图 PNG，逐段自动下载，请允许浏览器下载多个文件。";
                        }
                    };
                    $$("input[name=ce-fmt]", panel).forEach(r => r.addEventListener("change", setHint));
                    setHint();
                    const foot = $(".modal-foot", panel.parentNode);
                    const cancel = document.createElement("button");
                    cancel.type = "button";
                    cancel.className = "btn btn-outline";
                    cancel.textContent = "取消";
                    cancel.onclick = () => closeModal(panel.parentNode);
                    const go = document.createElement("button");
                    go.type = "button";
                    go.className = "btn btn-gold";
                    go.textContent = "开始导出";
                    go.onclick = () => {
                        const fmt = ($("input[name=ce-fmt]:checked", panel) || { value: "pdf" }).value;
                        const scope = ($("input[name=ce-scope]:checked", panel) || { value: "all" }).value;
                        const q = (scope === "cur" && hasCur) ? "ch=" + curData.id : "all=1";
                        let extra = "";
                        if (scope === "all" && fmt === "docx" && docxVols > 1) {
                            extra = "&vol=" + ((+$("select[name=ce-dvol]", panel).value) || 1);
                        }
                        if (scope === "all" && fmt === "pdf" && pdfVols > 1) {
                            extra = "&vol=" + ((+$("select[name=ce-pvol]", panel).value) || 1);
                        }
                        if (fmt === "docx") {
                            location.href = "/api/collections/" + CID + "/export?" + q + extra;
                        } else {
                            window.open("/print_collection/" + CID + "?" + q + "&fmt=" + fmt + extra +
                                (fmt === "img" ? "&dl=1" : ""));
                        }
                        closeModal(panel.parentNode);
                    };
                    foot.appendChild(cancel);
                    foot.appendChild(go);
                },
            });
        }

        /* ---- 章节编辑器（编辑模式） ---------------- */
        function chapterEditorHtml(title, content, hasId) {
            return '' +
                '<div class="ch-editor">' +
                    '<div class="flex items-center gap-2" style="flex-wrap:wrap">' +
                        '<input class="inp ch-ed-title" maxlength="80" placeholder="章节标题" value="' +
                            escapeHtml(title) + '">' +
                        '<span style="flex:1"></span>' +
                        (hasId
                            ? '<button type="button" class="btn btn-outline btn-xs ch-hist" title="该章节的版本快照，可对比差异或一键回滚">🕘 历史版本</button>'
                            : '<span class="text-xs text-muted">保存后自动启用版本历史</span>') +
                        (hasId
                            ? '<button type="button" class="btn btn-danger btn-xs ch-del" title="将该章节移入回收站">删除章节</button>'
                            : "") +
                    "</div>" +
                    '<div class="rt-toolbar">' +
                        '<button type="button" class="ch-undo" title="撤销上一步输入 / 格式操作（等同 Ctrl+Z）">↶ 撤销</button>' +
                        '<button type="button" class="ch-redo" title="重做被撤销的操作（等同 Ctrl+Y）">↷ 重做</button>' +
                        '<span class="rt-sep" aria-hidden="true"></span>' +
                        '<button type="button" class="ch-b" title="加粗：选中文字后点击，包裹为 [b]…[/b]">B</button>' +
                        '<button type="button" class="ch-i" title="斜体：选中文字后点击，包裹为 [i]…[/i]">I</button>' +
                        '<span class="rt-sep" aria-hidden="true"></span>' +
                        '<button type="button" class="ch-sp" title="剧透标记：包裹 [spoiler]…[/spoiler]，阅读时默认模糊遮挡、点击揭示">⚠ 剧透</button>' +
                        '<button type="button" class="ch-color" title="字体颜色：弹出调色盘，应用于选中文字（未选中则作用于光标处）">A</button>' +
                        '<button type="button" class="ch-size" title="字号大小：弹出字号面板，应用于选中文字（未选中则作用于光标处）">Aa</button>' +
                        '<span class="rt-sep" aria-hidden="true"></span>' +
                        '<button type="button" class="ch-img" title="插入插图：jpg/png/webp，单张 ≤5MB，本章上限 50 张，插入到光标位置">🖼 插图</button>' +
                        '<input type="file" class="ch-img-file hidden" accept=".jpg,.jpeg,.png,.webp" multiple>' +
                        '<span class="rt-sep" aria-hidden="true"></span>' +
                        '<button type="button" class="ch-clear" title="清除格式：勾选要清除的类型（粗体/斜体/剧透/颜色/字号），可选仅选区或全文；不影响插图标记">清除格式…</button>' +
                        '<span style="flex:1"></span>' +
                    "</div>" +
                    '<textarea class="inp rt-area ch-ta" rows="12" placeholder="支持换行分段、[b] 加粗、[i] 斜体、[spoiler] 剧透、自定义颜色与字号">' +
                        escapeHtml(content) + "</textarea>" +
                    '<div class="rt-preview rich-text hidden ch-preview"></div>' +
                    '<div class="flex gap-2" style="justify-content:flex-end;margin-top:10px">' +
                        (hasId
                            ? '<button type="button" class="btn btn-outline ch-export" title="导出章节为 PDF / 长图 PNG / Word 文档">⬇ 导出…</button>'
                            : "") +
                        '<button type="button" class="btn ch-save">保存章节</button>' +
                    "</div>" +
                    '<div class="ch-statusbar">' +
                        '<span class="ch-stat-count"><b class="ch-word-count">0</b>字</span>' +
                        '<span class="ch-stat">约 <b class="ch-read-min">0</b> 分钟读完</span>' +
                        '<span class="ch-stat ch-autosave"><i class="dot" aria-hidden="true"></i><span class="ch-as-text">自动保存已开启</span></span>' +
                        '<span class="ch-stat-note text-xs text-muted">每次保存正文都会留存一份版本快照，可在历史版本中回滚</span>' +
                    "</div>" +
                "</div>";
        }

        function draftKey() {
            if (isNew) return "chap_new_" + CID;
            if (curData && curData.id) return "chap_" + curData.id;
            return null;
        }

        async function openChapterEditor() {
            const reader = $("#col-reader", detailBox);
            reader.innerHTML = chapterEditorHtml(curData.title || "", curData.content || "", true);
            bindChapterEditor(reader, true);
            editorSnapshot = { title: curData.title || "", content: curData.content || "" };

            // 尝试恢复草稿（异步，不阻塞编辑器）
            setTimeout(async () => {
                let draft = null;
                try { draft = await api("/api/drafts/chap_" + curData.id); } catch (_) { /* 忽略 */ }
                if (!draft || (draft.title === undefined && draft.content === undefined)) return;
                const v = await qmodal({
                    title: "发现未保存的草稿",
                    html: "<p>该章节存在自动保存的草稿（可能来自上次编辑中断）。</p>" +
                          "<p class='text-sm text-muted'>恢复草稿 / 重新开始？</p>",
                    buttons: [
                        { text: "重新开始", value: 0, type: "ghost" },
                        { text: "恢复草稿", value: 1, type: "primary" },
                    ],
                });
                if (v !== 1) return;
                const ti = $(".ch-ed-title", reader);
                const taEl = $(".ch-ta", reader);
                if (ti && draft.title !== undefined) ti.value = draft.title;
                if (taEl && draft.content !== undefined) taEl.value = draft.content;
                // 草稿恢复后重置脏检查基准并同步三态预览
                editorSnapshot = { title: ti ? ti.value : "", content: taEl ? taEl.value : "" };
                taEl && taEl.dispatchEvent(new Event("input", { bubbles: true }));
            }, 200);
        }

        async function startNewChapter() {
            const chapters = col.chapters || [];
            if (chapters.length >= MAX_CHAPTERS) {
                toast("该合集章节数已达上限（" + MAX_CHAPTERS + " 章）", "warn");
                return;
            }
            if (!(await guardChapterDirty())) return;   // G9：新建前脏检查（单槽草稿防静默覆盖）
            isNew = true;
            curSel = null;
            curData = null;
            renderToc();
            const reader = $("#col-reader", detailBox);
            reader.innerHTML = chapterEditorHtml("", "", false);
            bindChapterEditor(reader, false);
            editorSnapshot = { title: "", content: "" };

            // 尝试恢复上次新建时的草稿
            setTimeout(async () => {
                let draft = null;
                try { draft = await api("/api/drafts/chap_new_" + CID); } catch (_) { /* 忽略 */ }
                if (!draft || (!draft.title && !draft.content)) return;
                const v = await qmodal({
                    title: "发现未保存的草稿",
                    html: "<p>检测到上次新建章节时自动保存的草稿。</p>" +
                          "<p class='text-sm text-muted'>恢复草稿 / 重新开始？</p>",
                    buttons: [
                        { text: "重新开始", value: 0, type: "ghost" },
                        { text: "恢复草稿", value: 1, type: "primary" },
                    ],
                });
                if (v !== 1) return;
                const ti = $(".ch-ed-title", reader);
                const taEl = $(".ch-ta", reader);
                if (ti && draft.title) ti.value = draft.title;
                if (taEl && draft.content) taEl.value = draft.content;
                // 草稿恢复后重置脏检查基准（恢复值即为新一轮编辑起点）
                editorSnapshot = { title: ti ? ti.value : "", content: taEl ? taEl.value : "" };
                taEl && taEl.dispatchEvent(new Event("input", { bubbles: true }));   // 同步三态预览渲染
            }, 200);
        }

        function bindChapterEditor(reader, hasId) {
            const titleInp = $(".ch-ed-title", reader);
            const ta = $(".ch-ta", reader);
            const preview = $(".ch-preview", reader);

            /* 工具条：选区包裹标记（setRangeText 保留撤销） */
            const bindFmt = (sel, open, close) => {
                const btn = $(sel, reader);
                if (!btn) return;
                btn.addEventListener("mousedown", (e) => e.preventDefault());
                btn.addEventListener("click", () => wrapSelection(ta, open, close));
            };
            bindFmt(".ch-b", "[b]", "[/b]");
            bindFmt(".ch-i", "[i]", "[/i]");
            bindFmt(".ch-sp", "[spoiler]", "[/spoiler]");
            // 撤销 / 重做：自维护快照栈（Chrome 已不支持对 textarea 调 execCommand('undo')，
            // 且按钮无法触达 setRangeText 保留的原生栈）——input 防抖压栈、光标随行保存恢复，
            // 与 Ctrl+Z 原生栈互不干扰（原生栈负责按键路径，按钮走本栈），行为跨浏览器一致
            const hist = { u: [{ v: ta.value, s: ta.selectionStart || 0 }], r: [], applying: false, timer: null };
            ta.addEventListener("input", () => {
                if (hist.applying) return;
                clearTimeout(hist.timer);
                hist.timer = setTimeout(() => {
                    const top = hist.u[hist.u.length - 1];
                    if (top && top.v === ta.value) return;
                    hist.u.push({ v: ta.value, s: ta.selectionStart });
                    if (hist.u.length > 200) hist.u.shift();   // 容量上限，长文不无限占内存
                    hist.r.length = 0;
                }, 250);
            });
            /* 栈顶恒为「当前态」：undo 弹当前态入 redo 栈、恢复次栈顶；
               redo 从 redo 栈弹回一个状态压入 undo 栈并应用 */
            const applyState = (st) => {
                hist.applying = true;
                ta.value = st.v;
                try { ta.setSelectionRange(st.s, st.s); } catch (_) { /* 旧浏览器 */ }
                ta.dispatchEvent(new Event("input", { bubbles: true }));   // 同步预览 / 字数 / 草稿
                hist.applying = false;
            };
            const undoOnce = () => {
                if (hist.u.length < 2) return false;   // 只剩初始态：无可撤销
                hist.r.push(hist.u.pop());
                applyState(hist.u[hist.u.length - 1]);
                return true;
            };
            const redoOnce = () => {
                if (!hist.r.length) return false;
                const st = hist.r.pop();
                hist.u.push(st);
                applyState(st);
                return true;
            };
            const bindHist = (sel, act, fallback) => {
                const btn = $(sel, reader);
                if (!btn) return;
                btn.addEventListener("mousedown", (e) => e.preventDefault());
                btn.addEventListener("click", () => {
                    ta.focus();
                    if (!act()) toast(fallback, "warn");
                });
            };
            bindHist(".ch-undo", undoOnce, "没有可撤销的操作");
            bindHist(".ch-redo", redoOnce, "没有可重做的操作");
            // 颜色 / 字号：弹出选择面板（mousedown preventDefault 保住 textarea 选区）
            const bindPop = (sel, kind) => {
                const btn = $(sel, reader);
                if (!btn) return;
                btn.addEventListener("mousedown", (e) => e.preventDefault());
                btn.addEventListener("click", () => window.fmtPopover(btn, ta, kind));
            };
            bindPop(".ch-color", "color");
            bindPop(".ch-size", "size");

            /* 插图上传：多选逐个上传（按钮禁用 + 进度反馈），按序在光标处插入 [img] 标记
               （setRangeText 保留 Ctrl+Z）；失败 toast 且不插入标记。
               上传即持久化落盘：未保存章节而弃用不自动删文件，由孤儿清理入口兜底 */
            const imgBtn = $(".ch-img", reader), imgFile = $(".ch-img-file", reader);
            if (imgBtn && imgFile) {
                if (!hasId) {
                    imgBtn.disabled = true;
                    imgBtn.title = "保存章节后即可插入插图";
                } else {
                    imgBtn.addEventListener("mousedown", (e) => e.preventDefault());
                    imgBtn.addEventListener("click", () => imgFile.click());
                    imgFile.addEventListener("change", async () => {
                        const files = [...imgFile.files];
                        imgFile.value = "";
                        if (!files.length) return;
                        // S2 前端预检：正文现有 [img] 数 + 待传数 ≤ 50（服务端保存端另有兜底校验）
                        const curImgs = (ta.value.match(/\[img\][^\[\]\n]*\[\/img\]/g) || []).length;
                        if (curImgs >= 50) {
                            toast("该章节插图已达上限（50 张），无法继续上传", "warn");
                            return;
                        }
                        const okExt = f => /^(jpg|jpeg|png|webp)$/i.test(f.name.split(".").pop() || "");
                        const oversize = f => f.size > 5 * 1024 * 1024;
                        const skipped = files.length - files.filter(okExt).length;
                        if (skipped) toast("已跳过 " + skipped + " 个不支持的图片格式", "warn");
                        const overN = files.filter(oversize).length;
                        if (overN) toast("有 " + overN + " 张图片超过 5MB，已跳过", "warn");
                        let todo = files.filter(f => okExt(f) && !oversize(f));
                        const remain = 50 - curImgs;   // 剩余配额（服务端保存端另有兜底）
                        if (todo.length > remain) {
                            toast("插图上限 50 张，本次仅上传 " + remain + " 张（超出 " +
                                (todo.length - remain) + " 张已跳过）", "warn");
                            todo = todo.slice(0, Math.max(0, remain));
                        }
                        if (!todo.length) return;
                        imgBtn.disabled = true;
                        let done = 0;
                        for (const f of todo) {
                            imgBtn.textContent = "上传中 " + (++done) + "/" + todo.length + "…";
                            try {
                                const fd = new FormData();
                                fd.append("file", f);
                                const res = await fetch("/api/chapters/" + curData.id + "/images",
                                    { method: "POST", body: fd });
                                const data = await res.json().catch(() => null);
                                if (!res.ok || !data || data.ok === false) {
                                    throw new Error((data && data.error) || ("HTTP " + res.status));
                                }
                                const pos = ta.selectionStart ?? ta.value.length;
                                ta.setRangeText("[img]" + data.data.path + "[/img]",
                                    pos, ta.selectionEnd, "end");
                                ta.dispatchEvent(new Event("input", { bubbles: true }));
                            } catch (err) {
                                toast("插图上传失败：" + err.message, "error");
                            }
                        }
                        imgBtn.disabled = false;
                        imgBtn.textContent = "🖼 插图";
                        ta.focus();
                    });
                }
            }
            $(".ch-clear", reader).onclick = () => {
                // 清除格式：弹出可勾选面板（格式多选 × 仅选区/全文双模式，共享组件）
                window.fmtClearPopover($(".ch-clear", reader), ta);
            };
            // 三态模式条（编辑 / 分屏 / 预览）：默认分屏实时预览，偏好记忆（共享组件）
            window.rtModeBar({
                bar: $(".rt-toolbar", reader), ta, preview, key: "chapter",
                tip: "💡 左边写文字，右边马上看到排版效果；先选中文字再点 B / I 可加粗、斜体。Alt+← / Alt+→ 可快速切换上/下一章。",
            });

            /* 底部状态栏：字数 / 阅读时长 / 自动保存反馈
               字数口径：剔除 [img]…[/img] 整段与全部 [标记]，再去除空白后计数 */
            const cntEl = $(".ch-word-count", reader), readEl = $(".ch-read-min", reader);
            const asEl = $(".ch-autosave", reader), asText = $(".ch-as-text", reader);
            const chapterWordCount = (s) => s.replace(/\[img\][^\[\]\n]*\[\/img\]/g, "")
                .replace(/\[[^\[\]\n]*\]/g, "").replace(/\s+/g, "").length;
            const setAutosave = (cls, text) => {
                if (!asEl) return;
                asEl.className = "ch-stat ch-autosave " + cls;
                if (asText) asText.textContent = text;
            };
            const refreshStats = () => {
                const n = chapterWordCount(ta.value);
                if (cntEl) cntEl.textContent = n;
                if (readEl) readEl.textContent = n > 0 ? Math.max(1, Math.ceil(n / 400)) : 0;   // 中文约 400 字/分钟
            };
            refreshStats();
            ta.addEventListener("input", refreshStats);

            /* 草稿自动保存（防抖约 1.2 秒），状态实时反馈到状态栏圆点 */
            const scheduleDraft = () => {
                clearTimeout(draftTimer);
                setAutosave("pending", "编辑中…");
                draftTimer = setTimeout(async () => {
                    try {
                        await api("/api/drafts/" + draftKey(), {
                            method: "POST",
                            body: { title: titleInp.value, content: ta.value },
                        });
                        setAutosave("ok", "草稿已自动保存");
                    } catch (_) {
                        setAutosave("err", "草稿保存失败，将在下次输入后重试");
                    }
                }, 1200);
            };
            titleInp.addEventListener("input", scheduleDraft);
            ta.addEventListener("input", scheduleDraft);

            /* 历史版本（回滚后重载当前章节） */
            const histBtn = $(".ch-hist", reader);
            if (histBtn) histBtn.onclick = () => window.openVersionPanel(
                "chapter", curData.id,
                titleInp.value.trim() || "未命名章节",
                async () => {
                    await load();
                    toast("已回滚该章节内容", "ok");
                });

            /* 删除章节（移入回收站） */
            const delBtn = $(".ch-del", reader);
            if (delBtn) delBtn.onclick = async () => {
                const v = await qmodal({
                    title: "删除章节确认",
                    html: '<div class="warn-box mb-3">📦 章节将被<b>移入回收站</b>，可在回收站中恢复或彻底删除。</div>' +
                          "<p>确定删除章节「" +
                          escapeHtml(titleInp.value.trim() || "未命名章节") + "」吗？</p>",
                    buttons: [
                        { text: "取消", value: 0, type: "ghost" },
                        { text: "移入回收站", value: 1, type: "danger" },
                    ],
                });
                if (v !== 1) return;
                try {
                    await api("/api/chapters/" + curData.id, { method: "DELETE" }, "ch-del");
                    toast("章节已移入回收站", "ok");
                    clearTimeout(draftTimer);
                    await api("/api/drafts/chap_" + curData.id, { method: "DELETE" }).catch(() => {});
                    await load();
                } catch (e) {
                    if (e && e.locked) return;
                    toast(e.message, "error");
                }
            };

            /* 导出（编辑模式旁按钮：PDF / PNG 长图 / DOCX） */
            const exportBtn = $(".ch-export", reader);
            if (exportBtn) exportBtn.onclick = () => openColExportModal();

            /* 保存（编辑→PUT；新建→POST 后跳转新章节） */
            $(".ch-save", reader).onclick = async () => {
                let title = titleInp.value.trim();
                // G3：空标题不再静默改名，轻确认告知默认名（可返回填写）
                if (!title) {
                    const v = await qmodal({
                        title: "章节标题为空",
                        html: "<p>将以「未命名章节」保存；目录中对同名章节自动显示序号便于区分。</p>" +
                              "<p class='text-sm text-muted'>建议填写标题便于辨识。</p>",
                        buttons: [
                            { text: "返回填写", value: 0, type: "ghost" },
                            { text: "直接保存", value: 1, type: "primary" },
                        ],
                    });
                    if (v !== 1) { titleInp.focus(); return; }
                    title = "未命名章节";
                }
                const content = ta.value;
                try {
                    if (hasId) {
                        await api("/api/chapters/" + curData.id,
                            { method: "PUT", body: { title: title, content: content } }, "ch-save");
                        toast("章节已保存", "ok");
                        clearTimeout(draftTimer);
                        await api("/api/drafts/" + draftKey(), { method: "DELETE" }).catch(() => {});
                        editorSnapshot = { title: title, content: content };   // G9：保存后重置脏检查基准
                        await load();
                    } else {
                        const r = await api("/api/collections/" + CID + "/chapters",
                            { method: "POST", body: { title: title, content: content } }, "ch-save");
                        toast("章节已创建", "ok");
                        clearTimeout(draftTimer);
                        await api("/api/drafts/chap_new_" + CID, { method: "DELETE" }).catch(() => {});
                        isNew = false;
                        editorSnapshot = { title: title, content: content };   // G9：保存后重置基准
                        await load();
                        // 保存后自动打开新章属于编辑行为：不写入续读记录（尚未阅读过）
                        await selectChapter(r.id, { trackResume: false });
                    }
                } catch (e) {
                    if (e && e.locked) return;
                    toast(e.message, "error");
                }
            };
        }

        load();

        /* 键盘快捷键切换章节：Alt+← / Alt+→ = 上一章 / 下一章（编辑与浏览模式均可，
           含富文本编辑器聚焦时）。仅在本合集详情页且已选中章节时生效；
           按 col.chapters 的展示顺序（sort_order）定位前后章，切换走 selectChapter
           的统一入口（自动脏检查 / 续读记录 / 目录定位）。 */
        document.addEventListener("keydown", (e) => {
            if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            if (!col || !detailBox.isConnected || curSel == null || isNew) return;
            const ids = (col.chapters || []).map((c) => c.id);
            const i = ids.indexOf(curSel);
            if (i < 0) return;
            const next = e.key === "ArrowRight" ? ids[i + 1] : ids[i - 1];
            e.preventDefault();   // 阻止浏览器把 Alt+←/→ 当作历史前进/后退
            if (next == null) {
                toast(e.key === "ArrowRight" ? "已是最后一章" : "已是第一章", "warn");
                return;
            }
            selectChapter(next);
        });

        /* ================= W-N3 章节阅读设定词悬浮卡 ================= */
        let glossary = null;   // 本合集绑定世界观条目 [{id, title, summary}]
        function wtermOn() {
            try { return localStorage.getItem("oc_wterm") !== "0"; } catch (_) { return true; }
        }
        async function ensureGlossary() {
            if (glossary) return glossary;
            try {
                const r = await api("/api/collections/" + CID + "/world-glossary");
                glossary = (r.terms || []).sort((a, b) => b.title.length - a.title.length);   // 最长优先
            } catch (_) { glossary = []; }
            return glossary;
        }
        /** 在渲染后的正文 DOM 中包裹设定词（每词仅首次出现；TreeWalker 逐文本节点，
            不动 HTML 结构 → 不破坏 [spoiler] 遮罩与富文本标记） */
        async function wrapWorldTerms(container) {
            const terms = await ensureGlossary();
            if (!terms.length || !container) return;
            const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
            const textNodes = [];
            while (walker.nextNode()) textNodes.push(walker.currentNode);
            for (const t of terms) {
                for (const node of textNodes) {
                    if (node.__wtermDone) continue;
                    const idx = node.nodeValue.indexOf(t.title);
                    if (idx < 0) continue;
                    const range = document.createRange();
                    range.setStart(node, idx);
                    range.setEnd(node, idx + t.title.length);
                    const span = document.createElement("span");
                    span.className = "wterm";
                    span.dataset.wid = t.id;
                    span.textContent = t.title;
                    range.deleteContents();
                    range.insertNode(span);
                    node.__wtermDone = true;       // 同一文本节点只包一个词（首现策略）
                    span.__summary = t.summary;
                    break;
                }
            }
            $$(".wterm", container).forEach(el => {
                el.addEventListener("mouseenter", () => showWtermCard(el));
                el.addEventListener("mouseleave", () => hideWtermCard());
                el.addEventListener("click", () => { location.href = "/world?open=" + el.dataset.wid; });
            });
        }
        function showWtermCard(el) {
            hideWtermCard();
            const card = document.createElement("div");
            card.className = "wterm-card";
            card.innerHTML =
                '<div class="wterm-card-t">📖 ' + escapeHtml(el.textContent) + '</div>' +
                '<div class="wterm-card-s text-xs text-muted">' + escapeHtml(el.__summary || "（暂无摘要）") + '</div>' +
                '<div class="text-xs" style="margin-top:6px;color:var(--brown-d,#6b5433)">查看完整设定 →</div>';
            document.body.appendChild(card);
            const r = el.getBoundingClientRect();
            card.style.left = Math.min(window.innerWidth - 280, r.left) + "px";
            card.style.top = (r.bottom + 8 + window.scrollY) + "px";
            card.addEventListener("mouseenter", () => { clearTimeout(card.__t); });
            card.addEventListener("mouseleave", hideWtermCard);
            card.__t = setTimeout(hideWtermCard, 6000);
            el.addEventListener("mouseleave", hideWtermCard, { once: true });
        }
        function hideWtermCard() {
            $$(".wterm-card").forEach(x => x.remove());
        }
    }
})();