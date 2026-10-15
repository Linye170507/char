/* ====================================================================
   today.js —— 「今日角色」随机抽取共享模块
   由角色档案页（index）与书房页（dashboard）共用：按钮入口迁移至书房后，
   首页画廊的 📅 今日角色徽标数据依赖（localStorage oc_today_char）保持不变。
   依赖：common.js（api / toast / qmodal / imgUrl / imgErr / escapeHtml / $ / $$ /
         STATUS_MAP / STATUS_CLASS），入口 await window.commonReady。
   与宿主页面的解耦：
   · 翻开卡片「查看档案」→ 优先调用宿主注入的 window.__todayOpenChar(id)，
     宿主未注入（书房页无抽屉）时回退跳转 /?open=<id> 深链；
   · 「设为今日角色」成功后派发 document 事件 oc-today-changed，
     档案页监听后刷新画廊徽标；书房页无监听、自然忽略。
   ==================================================================== */
"use strict";

(async () => {
    await window.commonReady;

    const TODAY_KEY = "oc_today_char";   // 今日角色标记（仅前端展示状态，绝不修改角色数据）

    /** 当前「今日角色」角色 ID（无则为 null） */
    function todayCharId() {
        const v = parseInt(localStorage.getItem(TODAY_KEY), 10);
        return Number.isFinite(v) ? v : null;
    }

    /** 状态徽章 HTML（与档案页卡片同款样式；未知/空一律按「未知」浅灰处理） */
    function stBadge(s) {
        const k = window.STATUS_MAP ? (window.STATUS_MAP[s] ? s : "unknown") : "unknown";
        const map = window.STATUS_MAP || { alive: "存活", dead: "死亡", missing: "失踪", unknown: "未知" };
        const cls = window.STATUS_CLASS || {};
        return `<span class="st-badge ${cls[k] || "st-unknown"}"><span class="st-dot"></span>${map[k]}</span>`;
    }

    /** 打开角色档案：宿主注入钩子则用（档案页抽屉），否则新标签打开 /?open= 深链（书房页停留原位不跳走） */
    function openCharFallback(id) {
        if (typeof window.__todayOpenChar === "function") { window.__todayOpenChar(id); return; }
        window.open("/?open=" + id, "_blank");
    }

    let drawDeck = [];                 // 当前抽取卡组（服务端乱序，翻开不重复）
    let drawFlipped = new Set();       // 已翻开的卡牌下标
    let drawMask = null;               // 抽卡弹窗遮罩
    const DRAW_STATE_KEY = "oc_today_draw_state";   // 翻牌进度持久化（localStorage，确认后才清除）

    /** 立即持久化当前翻牌进度（卡组快照 + 已翻下标）：每翻开一张即写，中途退出重进可恢复 */
    function saveDrawState() {
        try {
            localStorage.setItem(DRAW_STATE_KEY, JSON.stringify(
                { deck: drawDeck, flipped: [...drawFlipped] }));
        } catch (_) { /* 本地存储不可用（隐私模式等）时静默：仅失去跨会话恢复能力 */ }
    }

    /** 读取已保存的翻牌进度；结构非法 / 已翻下标越界 / 卡组为空时视为无进度 */
    function loadDrawState() {
        try {
            const s = JSON.parse(localStorage.getItem(DRAW_STATE_KEY) || "null");
            if (!s || !Array.isArray(s.deck) || !s.deck.length || !Array.isArray(s.flipped) ||
                s.flipped.some(i => !Number.isInteger(i) || i < 0 || i >= s.deck.length)) return null;
            return s;
        } catch (_) { return null; }
    }

    /** 清除已保存的翻牌进度（仅在用户明确确认今日角色时调用） */
    function clearDrawState() {
        try { localStorage.removeItem(DRAW_STATE_KEY); } catch (_) { /* ignore */ }
    }

    /** 单张翻牌卡 HTML：背面统一「？」隐藏全部角色信息，正面预置翻面后内容 */
    function drawCardHTML(c, i) {
        const flipped = drawFlipped.has(i);
        return (
            `<div class="td-card${flipped ? " flipped" : ""}" data-i="${i}" title="点击翻牌抽取角色">` +
            '<div class="td-inner">' +
            '<div class="td-face td-back">？</div>' +
            '<div class="td-face td-front">' +
            `<img src="${imgUrl(c.cover_eff || c.cover)}" alt="${escapeHtml(c.name)}" onerror="imgErr(this)">` +
            `<div class="td-f-name">${escapeHtml(c.name)}</div>` +
            `<div class="td-f-badges">${stBadge(c.status)}${c.pinned ? '<span class="pin-badge">📌 置顶</span>' : ""}${c.starred ? '<span class="star-badge" title="星标角色">⭐ 星标</span>' : ""}</div>` +
            (c.intro ? `<div class="td-f-intro">${escapeHtml(c.intro)}</div>` : "") +
            ((c.tags || []).length ? '<div class="td-f-tags">' +
                c.tags.slice(0, 3).map(t => `<span class="chip chip-static">${escapeHtml(t.name)}</span>`).join("") +
                (c.tags.length > 3 ? `<span class="chip chip-static">+${c.tags.length - 3}</span>` : "") +
                "</div>" : "") +
            `<button type="button" class="btn btn-gold btn-xs td-f-confirm">设为今日角色</button>` +
            "</div></div></div>"
        );
    }

    /** 重建卡牌区（重新抽取 / 首次打开时调用） */
    function drawRenderCards() {
        const box = $("#td-cards");
        if (!box) return;
        box.innerHTML = drawDeck.map(drawCardHTML).join("");
        updateDrawHint();
    }

    /** 更新弹窗底部提示条 */
    function updateDrawHint() {
        const hint = $("#td-hint");
        if (!hint) return;
        const flipped = [...drawFlipped];
        const last = flipped.length ? drawDeck[flipped[flipped.length - 1]] : null;
        hint.innerHTML = last
            ? `已翻出 <b>${escapeHtml(last.name)}</b>，点击该卡片可查看档案；点击卡片上的「设为今日角色」完成选定`
            : `共 <b>${drawDeck.length}</b> 名角色 · 点击任意卡片翻牌抽取，已翻出的角色不会重复出现`;
    }

    /** 关闭抽卡弹窗（不写入今日角色；翻牌进度已持久化，重进自动恢复，仅确认 / 重新抽取会重置） */
    function closeTodayDraw() {
        if (!drawMask || !drawMask.parentNode) return;
        const panel = $(".td-panel", drawMask);
        if (panel) {
            panel.style.transition = "all .18s ease";
            panel.style.transform = "scale(.94)";
            panel.style.opacity = "0";
        }
        drawMask.style.transition = "opacity .18s ease";
        drawMask.style.opacity = "0";
        setTimeout(() => { if (drawMask) { drawMask.remove(); drawMask = null; } }, 190);
        drawDeck = [];
        drawFlipped = new Set();
    }

    /** 打开今日角色抽取弹窗（浏览 / 编辑模式均可使用；有已保存进度时原样恢复，否则重新洗牌） */
    async function openTodayDraw() {
        const saved = loadDrawState();
        if (saved) {
            // 中途退出过：恢复上次翻牌进度（同一副卡组 + 已翻牌面），不重新请求洗牌
            drawDeck = saved.deck;
            drawFlipped = new Set(saved.flipped);
        } else {
            let deck;
            try { deck = await api("/api/today/deck"); }
            catch (e) { toast(e.message, "error"); return; }
            if (!deck.length) {
                // 系统角色数量为 0：友好提示，不进入抽卡界面
                qmodal({
                    title: "今日角色",
                    html:
                        '<div class="text-center py-3">📭' +
                        '<p class="mt-2 text-sm text-muted" style="margin-bottom:0;">系统暂无角色，请先创建角色后再来抽取今日角色。</p></div>',
                    buttons: [{ text: "知道了", value: 0, type: "primary" }],
                });
                return;
            }
            drawDeck = deck.slice();
            drawFlipped = new Set();
            saveDrawState();   // 新卡组即存：关闭后重进呈现同一副牌面
        }
        const mask = document.createElement("div");
        mask.className = "td-mask";
        mask.innerHTML =
            '<div class="td-panel">' +
            '<div class="td-head">' +
            '<span class="td-title">✨ 抽取今日角色</span>' +
            '<span class="td-sub">翻牌抽取 · 结果不重复 · 翻开确认后才生效</span>' +
            '<button type="button" class="modal-close" id="td-close" title="关闭">✕</button>' +
            "</div>" +
            '<div class="td-cards" id="td-cards"></div>' +
            '<div class="td-foot">' +
            '<span class="td-hint" id="td-hint"></span>' +
            '<div class="td-actions">' +
            '<button type="button" class="btn btn-outline btn-sm" id="td-cancel">取消</button>' +
            '<button type="button" class="btn btn-sm" id="td-again">重新抽取</button>' +
            "</div></div></div>";
        document.body.appendChild(mask);
        drawMask = mask;
        drawRenderCards();

        $("#td-close", mask).onclick = closeTodayDraw;
        $("#td-cancel", mask).onclick = closeTodayDraw;
        // 遮罩空白处点击同样关闭（放弃本次抽取）
        mask.addEventListener("mousedown", (e) => { if (e.target === mask) closeTodayDraw(); });

        // 重新抽取：整副卡组重新洗牌，所有卡片恢复问号背面（新卡组覆盖已存进度）
        $("#td-again", mask).onclick = async () => {
            const btn = $("#td-again", mask);
            btn.disabled = true;
            try { drawDeck = await api("/api/today/deck"); }
            catch (e) { toast(e.message, "error"); btn.disabled = false; return; }
            drawFlipped = new Set();
            drawRenderCards();
            saveDrawState();
            btn.disabled = false;
        };

        // 卡牌区点击：未翻开 → 3D 翻牌；已翻开 → 打开档案详情；卡片上「设为今日角色」→ 确认选定
        const box = $("#td-cards", mask);
        box.addEventListener("click", (e) => {
            const confirmBtn = e.target.closest(".td-f-confirm");
            if (confirmBtn) { confirmTodayChar(+confirmBtn.closest(".td-card").dataset.i); return; }
            const card = e.target.closest(".td-card");
            if (!card) return;
            const i = +card.dataset.i;
            if (drawFlipped.has(i)) {
                if (typeof window.__todayOpenChar === "function") {
                    // 档案页：抽屉(z-index:100)会被本弹窗(.td-mask z-index:105)压住——先临时隐藏抽取弹窗再开抽屉；
                    // 抽取进度 drawDeck/drawFlipped 原样保留，抽屉关闭时由 closeDrawer 恢复弹窗继续抽取
                    if (drawMask) drawMask.style.display = "none";
                    window.__todayOpenChar(drawDeck[i].id);
                } else {
                    // 书房页：新标签打开档案（用户点击手势内不受弹窗拦截），本页翻牌进度与弹窗原样保留，
                    // 回到书房页可继续确认今日角色，无需重新抽取
                    window.open("/?open=" + drawDeck[i].id, "_blank");
                }
                return;
            }
            // 3D 翻牌（约 420ms 缓动）→ 翻开后轻微弹出抬升
            drawFlipped.add(i);
            card.classList.add("flipped");
            card.style.animation = "tdPop .42s ease .42s both";
            setTimeout(() => { card.style.animation = ""; }, 950);
            updateDrawHint();
            saveDrawState();   // 每翻开一张新牌立即持久化当前全部已翻牌面
        });
    }

    /** 确认将指定卡牌的角色设为今日角色（仅前端标记，不改任何角色数据，与星标置顶相互独立）。
     *  确认即完成本轮抽取：清除持久化翻牌进度，下次打开为全「？」初始牌面 */
    function confirmTodayChar(i) {
        const ch = drawDeck[i];
        if (!ch) return;
        localStorage.setItem(TODAY_KEY, String(ch.id));
        clearDrawState();
        toast(`已将「${ch.name}」设为今日角色`, "ok");
        closeTodayDraw();
        // 通知宿主刷新（档案页刷新画廊徽标；书房页无监听、自然忽略）
        document.dispatchEvent(new CustomEvent("oc-today-changed", { detail: { id: ch.id } }));
    }

    // 暴露共享 API：open = 打开抽取弹窗；todayCharId = 读取当前今日角色（画廊徽标用）；
    // restore = 抽屉关闭后恢复被临时隐藏的抽取弹窗（drawMask 为 IIFE 私有变量，宿主经钩子访问，
    // 避免直接引用抛 ReferenceError；无进行中的抽取弹窗时 no-op）
    window.TodayDraw = {
        open: openTodayDraw,
        todayCharId,
        restore() { if (drawMask) drawMask.style.display = ""; },
    };

    // 入口按钮绑定（按钮迁移至书房 sec-title；档案页保留画廊徽标展示）
    const tb = document.getElementById("today-btn");
    if (tb) tb.onclick = () => openTodayDraw();
})();
