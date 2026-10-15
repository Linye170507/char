/* ====================================================================
   common.js —— 全局公共脚本（所有页面共享）
   --------------------------------------------------------------------
   提供能力：
     · 快捷选择器 $ / $$
     · 统一 API 请求封装 api()（自动解析 JSON、抛错、单请求防重锁）
     · 图片上传 uploadFile()（FormData + 进度回调）
     · toast 轻提示 / openModal / qmodal 确认弹窗（Promise 风格）
     · escapeHtml / imgUrl / imgErr 图片兜底（磁盘丢失容错）
     · renderRich 富文本渲染（[b][i][spoiler] 标记 + @角色提及 + 换行）
     · 剧透全局开关（localStorage 持久化）
     · 浏览 / 编辑模式：加载系统设置、模式切换（二次确认 + 密码解锁）
     · 空值友好渲染辅助（fmtName 等通过页面自行处理）
   ==================================================================== */

"use strict";

/* ---------------- 快捷选择器 ---------------- */
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

/* ---------------- 常量 ---------------- */
const STATUS_MAP = { alive: "存活", dead: "死亡", missing: "失踪", unknown: "未知" };
const STATUS_CLASS = { alive: "st-alive", dead: "st-dead", missing: "st-missing", unknown: "st-unknown" };

/* ================= html2canvas 导出位图工具（根治 CJK 文字基线偏差） =================
   html2canvas 对文字基线/字距的度量与浏览器存在 1-2px 系统性偏差，调行高/内边距只能缓解；
   <canvas> 位图会被 html2canvas 1:1 复制（所见即所得）。文字按「字形墨迹包围盒中心 =
   几何中心」自校准绘制，实现双向精准居中。合集分享卡、角色卡分享图、排行榜导出中的
   头像占位 / 名次圆 / 状态与区间徽章 / 标签胶囊均走此方案。所有位图按 @2x 绘制
   （与导出 scale:2 对齐，1:1 呈现）。 */
window.fxExport = (function () {
    const fontStack = () => (getComputedStyle(document.body).fontFamily || "sans-serif");
    /** 以墨迹包围盒中心对齐锚点 (cx, cy) 绘制文字（需先设好 font/fillStyle） */
    function inkCenterFill(ctx, txt, cx, cy) {
        inkFill(ctx, txt, cx, cy, "center");
    }
    /** 墨迹自校准绘制：y 为行几何中心，垂直方向按「字形墨迹包围盒中心 = 行几何中心」校准；
        align = "center" 时水平同样按墨迹中心校准，"left" 时 x 即左缘 */
    function inkFill(ctx, txt, x, y, align) {
        ctx.textAlign = align || "center"; ctx.textBaseline = "middle";
        const m = ctx.measureText(txt);
        if (m.actualBoundingBoxAscent === undefined) { ctx.fillText(txt, x, y); return; }
        ctx.fillText(txt,
            align === "left" ? x : x - (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2,
            y - (m.actualBoundingBoxDescent - m.actualBoundingBoxAscent) / 2);
    }
    function roundRectPath(ctx, x, y, w, h, r) {
        r = Math.min(r, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }
    /** 胶囊位图 CSS 宽度（供外部布局预留使用，与 pill() 实际渲染严格一致） */
    function pillWidth(txt, o) {
        const k = 2, fs = (o.fs || 11) * k, padX = (o.padX === undefined ? 7 : o.padX) * k;
        const c = document.createElement("canvas").getContext("2d");
        c.font = (o.weight || 400) + " " + fs + "px " + fontStack();
        return (Math.ceil(c.measureText(txt).width) + padX * 2 + 2) / k;
    }
    /** 文字胶囊位图。o: {fs, weight, color, bg, border, padX, h, marginTop}，返回 <canvas> */
    function pill(txt, o) {
        const k = 2, fs = (o.fs || 11) * k, padX = (o.padX === undefined ? 7 : o.padX) * k,
              h = (o.h || 22) * k, font = (o.weight || 400) + " " + fs + "px " + fontStack();
        const probe = document.createElement("canvas").getContext("2d");
        probe.font = font;
        const cv = document.createElement("canvas");
        cv.width = Math.ceil(probe.measureText(txt).width) + padX * 2 + 2;   // +2：左右各 1px 边框
        cv.height = h;
        const ctx = cv.getContext("2d");
        roundRectPath(ctx, 1, 1, cv.width - 2, h - 2, h / 2 - 1);
        if (o.bg) { ctx.fillStyle = o.bg; ctx.fill(); }
        if (o.border) { ctx.lineWidth = 2; ctx.strokeStyle = o.border; ctx.stroke(); }
        ctx.font = font;
        ctx.fillStyle = o.color || "#333";
        inkCenterFill(ctx, txt, cv.width / 2, h / 2);
        cv.style.cssText = "display:inline-block;vertical-align:top;width:" + (cv.width / k) +
            "px;height:" + (h / k) + "px;" + (o.marginTop ? "margin-top:" + o.marginTop + "px;" : "");
        return cv;
    }
    /** 圆底文字位图（如排行榜名次）。o: {d, color, bg, fs, weight}，返回 <canvas>（定位由调用方设置） */
    function circle(txt, o) {
        const d = (o.d || 22) * 2;
        const cv = document.createElement("canvas");
        cv.width = d; cv.height = d;
        const ctx = cv.getContext("2d");
        ctx.beginPath(); ctx.arc(d / 2, d / 2, d / 2 - 1, 0, Math.PI * 2);
        if (o.bg) { ctx.fillStyle = o.bg; ctx.fill(); }
        ctx.font = (o.weight || 800) + " " + ((o.fs || 12) * 2) + "px " + fontStack();
        ctx.fillStyle = o.color || "#333";
        inkCenterFill(ctx, txt, d / 2, d / 2);
        return cv;
    }
    /** 单行文字位图（根治 html2canvas 对 overflow:hidden 行盒的 CJK 底部裁切）。
        o: {fs, weight, ls, color, w, h}；逐字排布（等效 DOM letter-spacing），
        超宽自动省略号截断（等效 text-overflow:ellipsis），返回 <canvas>（@2x） */
    function textLine(txt, o) {
        const k = 2, fs = (o.fs || 14) * k, ls = (o.ls || 0) * k;
        const cv = document.createElement("canvas");
        cv.width = Math.max(2, Math.ceil((o.w || 100) * k));
        cv.height = Math.max(2, Math.ceil((o.h || (o.fs || 14) * 1.5) * k));
        const ctx = cv.getContext("2d");
        ctx.font = (o.weight || 400) + " " + fs + "px " + fontStack();
        ctx.fillStyle = o.color || "#333";
        ctx.textBaseline = "middle";
        const wOf = (s) => ctx.measureText(s).width;
        const chars = [...String(txt)];
        let total = chars.reduce((a, ch) => a + wOf(ch), 0) + ls * Math.max(0, chars.length - 1);
        if (total > cv.width - 2 && chars.length > 1) {              // 超宽：省略号截断
            let w = wOf("…"), n = 0;
            while (n < chars.length) {
                const add = wOf(chars[n]) + (n > 0 ? ls : 0);
                if (w + add > cv.width - 2) break;
                w += add; n++;
            }
            chars.length = n; chars.push("…");
            total = w;
        }
        const m = ctx.measureText(chars.join(""));
        const dy = m.actualBoundingBoxAscent === undefined ? 0
            : -(m.actualBoundingBoxDescent - m.actualBoundingBoxAscent) / 2;   // 墨迹垂直自校准
        let x = (cv.width - total) / 2;
        for (const ch of chars) { ctx.fillText(ch, x, cv.height / 2 + dy); x += wOf(ch) + ls; }
        cv.style.cssText = "display:block;width:" + (cv.width / k) + "px;height:" + (cv.height / k) + "px;";
        return cv;
    }
    /** 多行折行文字位图（等效 -webkit-line-clamp：超行省略号截断）。
        o: {fs, weight, lh, color, w, maxLines}；左对齐，ASCII 词不拆行，返回 <canvas>（@2x） */
    function textBlock(txt, o) {
        const k = 2, fs = (o.fs || 14) * k, lh = (o.lh || 1.9) * (o.fs || 14) * k;
        const maxW = Math.max(4, Math.ceil((o.w || 300) * k) - 2);
        const maxLines = o.maxLines || 6;
        const probe = document.createElement("canvas").getContext("2d");
        probe.font = (o.weight || 400) + " " + fs + "px " + fontStack();
        const wOf = (s) => probe.measureText(s).width;
        const toks = String(txt).replace(/\s+/g, " ").match(/[!-~]+|[\s\S]/g) || [];
        const lines = [];
        let line = "", lineW = 0, leftover = false;
        for (let i = 0; i < toks.length; i++) {
            const t = toks[i];
            if (t === " " && !line) continue;                        // 行首空格丢弃
            const tw = wOf(t);
            if (lineW + tw <= maxW) { line += t; lineW += tw; continue; }
            lines.push(line); line = ""; lineW = 0;
            if (lines.length >= maxLines) { leftover = true; break; }
            while (wOf(t) > maxW) {                                  // 超长 token 硬拆
                const cs = [...t]; let seg = "", sw = 0, j = 0;
                while (j < cs.length && sw + wOf(cs[j]) <= maxW) { sw += wOf(cs[j]); seg += cs[j]; j++; }
                lines.push(seg);
                if (lines.length >= maxLines) { leftover = j < cs.length; t = ""; break; }
                t = cs.slice(j).join("");
            }
            if (!t) { if (leftover) break; continue; }
            line = t; lineW = wOf(t);
        }
        if (line && lines.length < maxLines) lines.push(line);
        if (leftover && lines.length) {                              // 末行腾位画省略号
            const ew = wOf("…");
            let cs = [...lines[lines.length - 1]];
            while (cs.length && wOf(cs.join("")) + ew > maxW) cs.pop();
            lines[lines.length - 1] = cs.join("") + "…";
        }
        const cv = document.createElement("canvas");
        const PAD = 3 * k;                                           // 上下垫高：防首/末行墨迹被自身画布边缘裁切
        cv.width = Math.max(2, Math.ceil((o.w || 300) * k));
        cv.height = Math.max(2, Math.ceil(lines.length * lh) + PAD * 2);
        const ctx = cv.getContext("2d");
        ctx.font = probe.font;
        ctx.fillStyle = o.color || "#333";
        lines.forEach((ln, i) => { if (ln) inkFill(ctx, ln, 1, PAD + i * lh + lh / 2, "left"); });
        cv.style.cssText = "display:block;width:" + (cv.width / k) + "px;height:" + (cv.height / k) + "px;";
        return cv;
    }
    return { pill, circle, pillWidth, inkCenterFill, inkFill, roundRectPath, fontStack, textLine, textBlock };
})();
const STATUS_COLOR = { alive: "#3d8b5e", dead: "#8a8a8a", missing: "#d98a3d", unknown: "#b9b9b9" };
// 封面/图片丢失时的默认占位图：内联中性灰剪影（透明底 + currentColor 无关的固定灰），
// 浅色/深色主题下均为低对比观感；不再使用硬编码羊皮纸色的 default_cover.svg（暗色主题反差过大）
const DEFAULT_IMG = "data:image/svg+xml," + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">' +
    '<circle cx="100" cy="72" r="34" fill="#8f8a83" opacity=".5"/>' +
    '<path d="M32 184c7-56 37-82 68-82s61 26 68 82z" fill="#8f8a83" opacity=".5"/></svg>');
const SPOILER_KEY = "oc_spoiler_all";                  // 全局剧透开关 localStorage 键
const ONBOARD_KEY = "oc_onboard_done";                 // 新手向导完成标记 localStorage 键（与设置页「清空数据」重置逻辑共用）

/* ---------- 人际关系（单向好感度）可视化配置 ----------
   区间标签 / 分组名称来自后端 /api/settings（设置页可自定义），未配置时使用默认值 */
const AFF_DEFAULT_GROUPS = ["家人", "恋人", "朋友", "同事", "敌人", "师徒", "君臣", "上下级", "其他"];
const AFF_DEFAULT_BINS = [
    { label: "厌恶", min: -100, max: -1, color: "#47617c" },
    { label: "低好感", min: 0, max: 30, color: "#5b88a5" },
    { label: "普通", min: 31, max: 50, color: "#8a9b6e" },
    { label: "友好", min: 51, max: 70, color: "#d9a13f" },
    { label: "亲密", min: 71, max: 100, color: "#c96a4e" },
];
/** 人际关系分组名称列表（副本，避免外部修改污染）；始终补充「师徒/君臣/上下级」预设与「其他」兜底 */
window.affGroupNames = () => {
    const g = window.SETTINGS && window.SETTINGS.affect_groups;
    const base = (Array.isArray(g) && g.length ? g : AFF_DEFAULT_GROUPS).slice();
    const seen = new Set(base);
    ["师徒", "君臣", "上下级"].forEach(p => { if (!seen.has(p)) { base.push(p); seen.add(p); } });
    if (seen.has("其他")) { const o = base.filter(x => x !== "其他"); o.push("其他"); return o; }
    return base;
};
/** 好感度区间标签配置列表 */
window.affBins = () => {
    const b = window.SETTINGS && window.SETTINGS.affect_bins;
    return (Array.isArray(b) && b.length ? b : AFF_DEFAULT_BINS);
};
/** 好感度数值 → 区间标签（找不到时回退「未知」） */
window.affBinOf = (v) => {
    v = parseInt(v, 10) || 0;
    const bins = window.affBins();
    for (const b of bins) {
        if (v >= (b.min || 0) && v <= (b.max || 0)) return b;
    }
    return { label: "未知", min: 0, max: 0, color: "#8b7355" };
};

/* ---------------- 标签颜色池与自动分配 ----------------
   · 池内 18 种色相均匀分布的中饱和度颜色（RGB Hex），区分度足够；
     展示层 tagStyle() 会自动「底色调亮 + 文字加深」，任意池内色都保证文本对比度
   · pickTagColor(usedColors)：从池中随机取一个与 usedColors 均不相同颜色；
     池耗尽时按黄金角（137.5°）沿 HSL 色环轮转生成新色，保证与现有颜色不重复 */
const TAG_COLOR_POOL = [
    "#c0392b", // 绯红
    "#d35400", // 橙
    "#b9770e", // 琥珀金
    "#9a7d0a", // 芥末黄
    "#63891d", // 草绿
    "#2e8b57", // 海绿
    "#16a085", // 青碧
    "#0f8f84", // 孔雀绿
    "#1489a9", // 湖蓝
    "#2471a3", // 钴蓝
    "#3f5dbf", // 靛蓝
    "#674ea7", // 紫罗兰
    "#7d3c98", // 紫
    "#a03d99", // 洋红
    "#c2185b", // 玫红
    "#8d6e63", // 棕
    "#5d6d7e", // 蓝灰
    "#7f8c8d", // 中灰
];
window.TAG_COLOR_POOL = TAG_COLOR_POOL;

/** 文件名净化：去除 Windows 非法字符（下载/导出文件名统一入口）。
    fallback 为 s 为空时的默认文件名（调用方按页面语义传入） */
window.safeFileName = (s, fallback) =>
    String(s || fallback || "export").replace(/[\\/:*?"<>|\r\n]/g, "_");

/* ---- 档案完成度七维打分（A-N2 抽屉雷达用；口径与服务端 _profile_dims 一致，
   C-N2 仪表盘 / X-1 书房 为服务端同款实现，三处共用同一口径常量）。
   封面维度已移除：展示层封面有兜底链（显式封面 → 首图集首图），与图集维度冗余 ---- */
window.COMPLETENESS_DIMS = [
    ["intro", "简介"], ["story", "故事"], ["tags", "标签"],
    ["groups", "故事分组"], ["relations", "人际关系"], ["gallery", "图集"], ["attrs", "属性"],
];
/** 由 char_full 载荷计算七维完成度。返回 {dims, score, missing}；简介/故事有内容即满分 */
window.computeProfileCompleteness = (full) => {
    const introLen = ((full && full.intro) || "").replace(/\s/g, "").length;
    const storyLen = ((full && full.story_branches) || [])
        .reduce((n, b) => n + ((b.content || "") + "").replace(/\s/g, "").length, 0) ||
        ((full && full.story) || "").replace(/\s/g, "").length;
    const dims = {
        intro: introLen > 0 ? 1 : 0,
        story: storyLen > 0 ? 1 : 0,
        tags: (full && full.tags && full.tags.length) ? 1 : 0,
        groups: (full && full.groups && full.groups.length) ? 1 : 0,
        relations: (full && ((full.affections && full.affections.length) ||
            (full.aff_in && full.aff_in.length))) ? 1 : 0,
        gallery: (full && full.images && full.images.length) ? 1 : 0,
        attrs: (full && full.attrs && full.attrs.length) ? 1 : 0,
    };
    const missing = Object.keys(dims).filter(k => dims[k] < 1);
    const score = Math.round(100 * Object.keys(dims).reduce((s, k) => s + dims[k], 0) / 7);
    return { dims, score, missing };
};

/** 强制加载 root 内全部懒加载图片（导出截图前必调）：
    移除 loading="lazy"（html2canvas 不触发懒加载会截出空白），等待加载完成或 8s 超时 */
window.forceLoadImages = (root) => Promise.all(
    $$("img", root || document).map(img => new Promise(resolve => {
        img.removeAttribute("loading");
        img.loading = "eager";
        if (img.complete) return resolve();
        const to = setTimeout(resolve, 8000);
        img.addEventListener("load", () => { clearTimeout(to); resolve(); }, { once: true });
        img.addEventListener("error", () => { clearTimeout(to); resolve(); }, { once: true });
    }))
);

/** 打印页长图导出（print / print_collection 共用）：
    单 sheet → 整页截图单张下载（文件名_长图.png）；
    多分段 sheet（.print-sheet[data-seg]，合集 >50 章分段）→ 逐段下载带段号文件。
    fileName 为下载文件名（不含扩展名，由调用方决定角色 / 合集语义） */
window.downloadLongImage = async (fileName) => {
    const btn = $("#btn-dl-img");
    if (typeof html2canvas === "undefined") {
        alert("长图组件（html2canvas）加载失败，请按 Ctrl+F5 强制刷新后重试");
        return;
    }
    const segs = $$(".print-sheet[data-seg]");
    const sheets = segs.length > 1 ? segs : [$(".print-sheet")].filter(Boolean);
    if (!sheets.length) return;
    const segMode = segs.length > 1;
    const doneText = segMode ? "⬇ 下载分段长图（共 " + segs.length + " 张）" : "⬇ 下载长图 PNG";
    if (btn) { btn.disabled = true; btn.textContent = "正在生成长图…"; }
    try {
        for (let i = 0; i < sheets.length; i++) {
            const sheet = sheets[i];
            if (segMode && btn) btn.textContent = "生成第 " + (i + 1) + "/" + sheets.length + " 段…";
            await forceLoadImages(sheet);   // 懒加载插图先强制载入，否则截出空白
            const canvas = await html2canvas(sheet, {
                scale: 2,
                backgroundColor: "#fbf7ec",
                logging: false,
                useCORS: true,
                windowHeight: sheet.scrollHeight + 200,
                height: sheet.scrollHeight,
            });
            const a = document.createElement("a");
            a.download = segMode ? fileName + "_第" + (i + 1) + "段.png" : fileName + "_长图.png";
            a.href = canvas.toDataURL("image/png");
            document.body.appendChild(a);
            a.click();
            a.remove();
            if (segMode && i < sheets.length - 1) {
                await new Promise(r => setTimeout(r, 800));   // 间隔触发浏览器多文件下载
            }
        }
    } catch (e) {
        alert("长图生成失败：" + (e && e.message ? e.message : "未知错误"));
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = doneText; }
    }
};

/** 颜色值规范化：#RGB / #RRGGBB → 大写 #RRGGBB；非法返回 null */
window.normTagColor = (c) => {
    let s = String(c || "").trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
    if (/^#[0-9a-fA-F]{3}$/.test(s)) return "#" + s.slice(1).split("").map(x => x + x).join("").toUpperCase();
    return null;
};

/** HSL → RGB Hex（h:0-360, s/l:0-100） */
window.hslToHex = (h, s, l) => {
    s /= 100; l /= 100;
    const k = n => (n + h / 30) % 12;
    const f = n => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    const to = v => Math.round(v * 255).toString(16).padStart(2, "0");
    return ("#" + to(f(0)) + to(f(8)) + to(f(4))).toUpperCase();
};

/**
 * 从颜色池中随机挑选一个与 usedColors 均不同的颜色（RGB Hex 大写）。
 * 优先池内未占用色 → 池耗尽时回退「全 RGB 空间高区分度生成」（见 pickTagColorFree）。
 * 性能：usedColors 规范化为 Set 后 O(n)，单次分配耗时微秒级，标签数量多时依然即时响应。
 */
window.pickTagColor = (usedColors) => {
    const used = new Set((Array.isArray(usedColors) ? usedColors : [])
        .map(c => window.normTagColor(c)).filter(Boolean));
    const free = TAG_COLOR_POOL.filter(c => !used.has(c));
    if (free.length) return free[Math.floor(Math.random() * free.length)];
    return window.pickTagColorFree(Array.from(used));
};

/* ---------------- 全 RGB 空间随机生成 + 100 色用户可选预设池 ---------------- */

/** 两色间的 RGB 欧氏距离（0-441） */
window.tagColorDist = (c1, c2) => {
    const p = window.normTagColor(c1), q = window.normTagColor(c2);
    if (!p || !q) return Infinity;
    const d = i => parseInt(p.slice(i, i + 2), 16) - parseInt(q.slice(i, i + 2), 16);
    return Math.sqrt(d(1) * d(1) + d(3) * d(3) + d(5) * d(5));
};

/** 新色与现有颜色之间的最低欧氏距离阈值：低于此值视为「相近色调」而拒绝 */
window.TAG_COLOR_MIN_DIST = 96;

/**
 * 全 RGB 色彩空间（0,0,0 ~ 255,255,255）随机生成一个与 usedColors 区分度足够的新色：
 *   · 每个候选在完整立方体内均匀采样，等概率覆盖任意角落（含极暗/极亮端）；
 *   · 与全部现有颜色的最小欧氏距离 ≥ TAG_COLOR_MIN_DIST 才接受（避免相近色调重复出现）；
 *   · tries 次内无达标候选时返回「区分度最高」的次优候选；
 *   · 极端情况（所有候选均与现有重复）回退黄金角色环轮转，保证唯一性。
 * 性能：候选判定 O(used)；64 次尝试 × 数百标签仍是毫秒级。
 */
window.pickTagColorFree = (usedColors, tries) => {
    const used = new Set((Array.isArray(usedColors) ? usedColors : [])
        .map(c => window.normTagColor(c)).filter(Boolean));
    const list = Array.from(used);
    const hex2rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
    const minDist = c => {
        if (!list.length) return Infinity;
        const [r, g, b] = hex2rgb(c);
        let m = Infinity;
        for (const u of list) {
            const [r2, g2, b2] = hex2rgb(u);
            const d = (r - r2) * (r - r2) + (g - g2) * (g - g2) + (b - b2) * (b - b2);
            if (d < m) m = d;
        }
        return Math.sqrt(m);
    };
    const MIN = window.TAG_COLOR_MIN_DIST, N = tries || 64;
    let best = null, bestD = -1;
    for (let i = 0; i < N; i++) {
        const c = "#" + [0, 0, 0].map(() => Math.floor(Math.random() * 256)
            .toString(16).padStart(2, "0")).join("").toUpperCase();
        if (used.has(c)) continue;
        const d = minDist(c);
        if (d >= MIN) return c;
        if (d > bestD) { bestD = d; best = c; }
    }
    if (best) return best;
    // 极端兜底：黄金角色环轮转（保证与现有颜色不重复）
    const base = Math.random() * 360;
    for (let i = 1; i <= 720; i++) {
        const c = window.hslToHex((base + i * 137.5) % 360, 58, 42);
        if (!used.has(c)) return c;
    }
    return TAG_COLOR_POOL[0];
};

/** 100 色用户可选预设池：10 个色相族 × 每族 10 档明度/饱和度（柔和至浓郁渐次，兼顾审美与区分度） */
window.TAG_COLOR_PALETTE100 = (() => {
    const hues = [0, 36, 72, 108, 144, 180, 216, 252, 288, 324];
    const tones = [[45, 32], [45, 45], [45, 58], [45, 72], [45, 85],
                   [65, 38], [65, 50], [65, 64], [80, 55], [30, 60]];
    const out = [];
    for (const h of hues) for (const [s, l] of tones) out.push(window.hslToHex(h, s, l));
    return out;
})();


/* ---------------- 全局状态 ---------------- */
window.SETTINGS = {
    view_mode: "grid",
    edit_mode: "0",
    has_password: false,
    system_name: "角色档案展柜系统",
    system_subtitle: "",
    spoiler_default: "0",   // 全局剧透默认状态（1=默认显示 0=默认遮挡），仅对未手动切换过的浏览器生效
};
window.EDIT_MODE = false;
// base.html 头部内联注入的服务端初始编辑模式：脚本解析即应用（见 commonReady 内的同步 applySettingsUI），
// 消除等待 /api/settings 返回期间「先浏览后编辑」的首帧闪烁；后续仍以服务端设置为唯一真相源
if (typeof window.__EDIT_MODE__ === "boolean") {
    window.SETTINGS.edit_mode = window.__EDIT_MODE__ ? "1" : "0";
    window.EDIT_MODE = window.__EDIT_MODE__;
}
window.CHARACTER_MAP = {};                             // 角色名 → 角色ID（@提及链接使用）
window.JUMP = {                                        // 跨页面打开角色详情（首页在 app.js 中覆写）
    openChar(cid, sid) {
        location.href = "/?open=" + encodeURIComponent(cid) +
            (sid ? "&state=" + encodeURIComponent(sid) : "");
    }
};

/* ====================================================================
   API 请求封装
   ==================================================================== */

/* 单请求防重锁：同一关键操作进行中时拒绝重复提交（防快速连续点击） */
const __locks = {};

/**
 * 统一 API 请求
 * @param {string} path    接口路径（如 /api/characters）
 * @param {object} opts    { method, body(对象，自动 JSON 序列化), timeout }
 * @param {string} lockKey 可选锁键，同一 key 的写操作同时只允许一个
 * @returns {Promise<any>} 后端 data 字段
 */
async function api(path, opts = {}, lockKey) {
    if (lockKey) {
        if (__locks[lockKey]) {
            toast("操作正在进行中，请勿重复点击…", "warn");
            const e = new Error("locked"); e.locked = true;
            throw e;
        }
        __locks[lockKey] = true;
    }
    try {
        const o = { method: opts.method || "GET", headers: {} };
        if (opts.body !== undefined && opts.body !== null) {
            o.headers["Content-Type"] = "application/json";
            o.body = JSON.stringify(opts.body);
        }
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), opts.timeout || 60000);
        let res;
        try {
            res = await fetch(path, { ...o, signal: ctl.signal });
        } finally {
            clearTimeout(timer);
        }
        let data = null;
        try { data = await res.json(); } catch (_) { /* 非 JSON 响应 */ }
        if (!res.ok || !data || data.ok === false) {
            throw new Error((data && data.error) || ("请求失败（HTTP " + res.status + "）"));
        }
        return data.data;
    } finally {
        if (lockKey) __locks[lockKey] = false;
    }
}

/**
 * 图片上传（multipart，走 XHR 以获得进度回调）
 * @param {File} file
 * @param {object} p     { sub:'characters'|'world', character_id?, caption?, onProgress? }
 * @returns {Promise<{path, image_id}>}
 */
function uploadFile(file, p = {}) {
    const fd = new FormData();
    // Blob（如裁剪画布导出）没有文件名 → FormData 默认写作 "blob"（无后缀）会被服务端拒绝；
    // 统一补默认名（服务端会用 Pillow 重编码，扩展名仅用于白名单校验）
    fd.append("file", file, (file && file.name) || "image.jpg");
    fd.append("sub", p.sub || "characters");
    if (p.character_id) fd.append("character_id", String(p.character_id));
    if (p.album_id) fd.append("album_id", String(p.album_id));
    if (p.state_id) fd.append("state_id", String(p.state_id));
    if (p.caption) fd.append("caption", p.caption);
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/upload");
        if (p.onProgress) xhr.upload.onprogress = (e) => p.onProgress(e.loaded, e.total);
        xhr.onload = () => {
            let d = null;
            try { d = JSON.parse(xhr.responseText); } catch (_) { /* ignore */ }
            if (xhr.status >= 200 && xhr.status < 300 && d && d.ok) resolve(d.data);
            else reject(new Error((d && d.error) || "上传失败"));
        };
        xhr.onerror = () => reject(new Error("网络错误，上传失败"));
        xhr.send(fd);
    });
}

/* ====================================================================
   提示与弹窗
   ==================================================================== */

/** 轻提示（自动消失） */
function toast(msg, type = "ok") {
    const root = $("#toast-root");
    if (!root) return;
    const el = document.createElement("div");
    el.className = "toast " + type;
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => {                     // 退场动画后移除
        el.classList.add("leaving");
        setTimeout(() => el.remove(), 420);
    }, type === "error" ? 3600 : 2400);
}

/** 通用弹窗躯干（返回面板根元素） */
function openModal({ title, html, wide, xwide, onMount, closable = true }) {
    const root = $("#modal-root");
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    const cls = "modal-panel" + (xwide ? " xwide" : wide ? " wide" : "");
    mask.innerHTML =
        '<div class="' + cls + '">' +
        (title !== undefined
            ? '<div class="modal-head"><span></span>' +
              (closable ? '<button class="modal-close" title="关闭">✕</button>' : "") +
              "</div>"
            : "") +
        '<div class="modal-body"></div>' +
        '<div class="modal-foot"></div></div>';
    const panel = $(".modal-panel", mask);
    $(".modal-head span", mask).textContent = title || "";
    $(".modal-body", mask).innerHTML = html || "";
    if (closable) {
        $(".modal-close", mask).onclick = () => closeModal(mask);
        mask.addEventListener("mousedown", (e) => { if (e.target === mask) closeModal(mask); });
    }
    root.appendChild(mask);
    if (onMount) onMount(panel);
    return mask;
}

/** 关闭弹窗（带缩放退场） */
function closeModal(mask) {
    if (!mask || !mask.parentNode) return;
    const panel = $(".modal-panel", mask);
    if (panel) {
        panel.style.transition = "all .18s ease";
        panel.style.transform = "scale(.9)";
        panel.style.opacity = "0";
    }
    mask.style.transition = "opacity .18s ease";
    mask.style.opacity = "0";
    setTimeout(() => mask.remove(), 190);
}

/**
 * 确认/选择弹窗（Promise 风格，用于二次确认、三选一等）
 * @param {object} o { title, html, buttons:[{text, type:'primary|ghost|danger|gold', value, validate}], wide, onMount }
 *        validate(root) 返回 false 可阻止关闭（用于校验输入）
 * @returns {Promise<any>} 被点击按钮的 value；关闭弹窗返回 null
 */
function qmodal(o) {
    return new Promise((resolve) => {
        let settled = false;
        const mask = openModal({
            title: o.title, html: o.html, wide: o.wide, xwide: o.xwide,
            onMount: (panel) => {
                // mask 在 openModal 返回后才完成赋值，此回调同步执行，故从 panel 取回按钮区
                const foot = $(".modal-foot", panel);
                (o.buttons || [{ text: "确定", value: 1, type: "primary" }]).forEach((b) => {
                    const btn = document.createElement("button");
                    btn.className = "btn " + (b.type === "danger" ? "btn-danger" : b.type === "ghost" ? "btn-outline" : b.type === "gold" ? "btn-gold" : "btn");
                    btn.textContent = b.text;
                    btn.onclick = async () => {
                        if (settled) return;
                        if (b.validate) { try { if ((await b.validate(panel)) === false) return; } catch (_) { return; } }
                        settled = true;
                        closeModal(mask);
                        resolve(b.value);
                    };
                    foot.appendChild(btn);
                });
                if (o.onMount) o.onMount(panel);
            },
        });
        // 点击遮罩或关闭按钮 => 取消
        const orig = [];
        setTimeout(() => {   // 挂载取消监听（在 onMount 之后，避免构造阶段误触发）
            const closer = () => { if (!settled) { settled = true; resolve(null); } };
            mask.addEventListener("mousedown", (e) => { if (e.target === mask) closer(); });
            const c = $(".modal-close", mask);
            if (c) {
                // ✕ 关闭：既结算 Promise，也必须真正关闭弹窗（否则遮罩残留、后续按钮被 settled 拦截导致卡死）
                const realClose = () => { closer(); closeModal(mask); };
                c.onclick = realClose;
            }
        }, 0);
    });
}

/* ====================================================================
   文本安全与富文本渲染
   ==================================================================== */

/** HTML 转义（所有用户文本渲染前必须经过） */
function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g,
        c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** 图片相对路径 → 完整 URL（空值返回默认占位图） */
function imgUrl(p) {
    if (!p) return DEFAULT_IMG;
    p = String(p);
    // 幂等保护：数据库/历史数据中已带 /static 前缀的路径不再二次拼接（根治 /static/static/... 404）
    return p.startsWith("/static/") ? p : "/static/" + p;
}

/** img 加载失败兜底：磁盘文件被手动删除等场景显示默认占位图 */
function imgErr(el) {
    if (!el || el.getAttribute("data-erred")) return;
    el.setAttribute("data-erred", "1");
    el.onerror = null;
    el.src = DEFAULT_IMG;
}
// 全局捕获阶段监听：任何 img 崩溃自动兜底（防止白屏/破图）
window.addEventListener("error", function (e) {
    const t = e.target;
    if (t && t.tagName === "IMG") imgErr(t);
}, true);

/**
 * 富文本标记 → HTML
 * 支持：[b]加粗[/b] [i]斜体[/i] [spoiler]剧透[/spoiler] 换行 @角色名提及
 * 剧透块渲染为可点击遮挡 span（.spoiler-blur）
 */
/**
 * 线性配对替换（S1）：找开标记 → 最近闭标记 → 逐段替换，总体 O(n)。
 * 替代旧「非贪婪正则全局替换」——后者在闭合缺失时每个起始位置都扫描到串尾，
 * O(n²) 回溯可被畸形正文（如 30 万字未闭合 [b]）卡死整个渲染。
 * 语义与旧非贪婪实现等价：开标记配最近闭标记；无闭合的开标记原样保留
 * （交由 ④‴ 孤儿剥离处理）。build(openMatch, inner) 返回替换 HTML。
 */
function pairWrap(s, openRe, close, build) {
    let out = "", pos = 0;
    openRe.lastIndex = 0;
    let m = openRe.exec(s);
    while (m) {
        const i = m.index, bodyStart = i + m[0].length;
        const c = s.indexOf(close, bodyStart);
        if (c === -1) break;   // 无闭合：其后不可能再有闭标记，剩余全部原样保留（孤儿剥离兜底）
        out += s.slice(pos, i) + build(m, s.slice(bodyStart, c));
        pos = c + close.length;
        openRe.lastIndex = pos;
        m = openRe.exec(s);
    }
    return out + s.slice(pos);
}

function renderRich(text) {
    if (!text) return "";
    let src = String(text);
    // S1 防御纵深：超长输入（超过服务端正文上限的历史/导入数据）降级为纯文本渲染，
    // 线性配对已消除回溯，此处仅对极端体量封底，保证页面永不因渲染卡死
    if (src.length > 400000) {
        return escapeHtml(src).replace(/\n/g, "<br>");
    }
    // ① @角色提及：先于转义处理（按 CHARACTER_MAP 真实角色名匹配），用占位符保护
    const mentions = [];
    src = src.replace(/@([^\s@\[\]<>,，。；;！!？?、\n]+)/g, (m, name) => {
        if (window.CHARACTER_MAP && window.CHARACTER_MAP[name] != null) {
            mentions.push(name);
            return "\u0001" + (mentions.length - 1) + "\u0001";
        }
        return m;
    });
    // ② HTML 转义（XSS 防护）
    let s = escapeHtml(src);
    // ③ 还原提及占位为可点击链接（统一事件委托见 bindBaseControls）
    s = s.replace(/\u0001(\d+)\u0001/g, (m, i) => {
        const name = mentions[+i];
        const cid = window.CHARACTER_MAP[name];
        return '<a class="mention" href="javascript:;" data-cid="' + cid + '">@' + escapeHtml(name) + "</a>";
    });
    // ③′ [[世界观条目]] 双链：渲染为待跳转占位（world.js 依标题映射委托点击跳转；
    //    其他页面渲染为纯高亮占位，不影响既有内容）。t 已经过 escapeHtml，无需再转义
    const wikis = [];
    s = s.replace(/\[\[([^\[\]\n]{1,60})\]\]/g, (m, t) => {
        wikis.push(t);
        return "\u0002" + (wikis.length - 1) + "\u0002";
    });
    s = s.replace(/\u0002(\d+)\u0002/g, (m, i) =>
        '<span class="wiki-link" data-wtitle="' + wikis[+i] + '" title="跳转到世界观条目">📖 ' + wikis[+i] + "</span>");
    // ④ 富文本标记替换（S1：改走线性配对 pairWrap，杜绝未闭合标记的 O(n²) 回溯）
    s = pairWrap(s, /\[b\]/g, "[/b]", (m, inner) => "<strong>" + inner + "</strong>");
    s = pairWrap(s, /\[i\]/g, "[/i]", (m, inner) => "<em>" + inner + "</em>");
    s = pairWrap(s, /\[spoiler\]/g, "[/spoiler]",
        (m, inner) => '<span class="spoiler-blur" title="此处包含剧透，点击查看">' + inner + "</span>");
    // ④′ 自定义颜色 / 字号标记（输入已先经 escapeHtml 转义，值经正则白名单约束，无注入风险）
    //     色值仅放行 3/6 位十六进制（与 DOCX 导出侧 ST_HexColorRGB 口径一致；4/5/7/8 位
    //     本就渲染为无效 CSS，收紧后不匹配，避免非法值流入导出链路）
    //     颜色 span 附带 rt-c 类 + --rtc 变量：配合 style.css 的 .rich-text .rt-c strong 规则，
    //     使 [c] 内的加粗文字跟随显式颜色（否则 .rich-text strong 的默认深棕会压过继承色）
    s = pairWrap(s, /\[c=(#?[0-9a-fA-F]{3}|#?[0-9a-fA-F]{6})\]/g, "[/c]",
        (m, inner) => '<span class="rt-c" style="color:' + m[1] + ';--rtc:' + m[1] + '">' + inner + "</span>");
    // O3：字号渲染侧钳制到 8~72px（越界取最近界），防止 [s=999999] 撑破版式
    s = pairWrap(s, /\[s=(\d+(?:\.\d+)?)\]/g, "[/s]",
        (m, inner) => '<span style="font-size:' + Math.min(72, Math.max(8, parseFloat(m[1]))) + 'px">' + inner + "</span>");
    // ④″ 正文插图标记：路径白名单 uploads/chapters/<32hex>.<ext> 或 uploads/world/<32hex>.<ext>
    //     （ext ∈ jpg/jpeg/png/webp，大小写不敏感）。世界观正文插图经 /api/upload 落盘于
    //     uploads/world/，磁盘名恒为 uuid4().hex（32hex），白名单不误伤合法数据；
    //     非法路径渲染占位且不产生任何请求；[spoiler] 包裹的插图随剧透折叠（替换发生在剧透 span 内）
    s = s.replace(/\[img\]([^[\]\n]*)\[\/img\]/g, (m, p) => {
        if (/^uploads\/(?:chapters|world)\/[0-9a-f]{32}\.(?:jpg|jpeg|png|webp)$/i.test(p)) {
            return '<img class="rich-img" src="/static/' + p + '" loading="lazy" onerror="imgErr(this)" alt="正文插图">';
        }
        return '<span class="rich-img-bad">（无效插图标记）</span>';
    });
    // ④‴ 孤儿标记剥离：以上配对替换完成后仍残留的格式标记（无主闭合如 [/c]、未闭合开始如 [b]、
    //     交叉嵌套产生的错配对）一律剥离，不再以字面量暴露——嵌套包裹 / 手动删改标记时产生的
    //     语法残缺不会让预览变成「半乱码」，格式尽可能按用户意图呈现。成对标记已被正常消费，
    //     此剥离不改变任何正常内容；[img] 插图与 [[条目]] 双链不在剥离范围（各有独立处理）。
    //     O2(a)：带值开标记（[c=…] / [s=…]）豁免剥离——非法色值/字号保留字面量，用户可见可改
    s = s.replace(/\[\/(?:b|i|spoiler|c|s)\]|\[(?:b|i|spoiler)\]/g, "");
    // ⑤ 换行 → 段落换行
    s = s.replace(/\n/g, "<br>");
    return s;
}

/** 按全局剧透开关刷新指定容器内所有剧透块的显示状态 */
function applySpoilerState(root) {
    const all = getSpoilerAll();
    $$(".spoiler-blur", root || document).forEach(el => el.classList.toggle("revealed", all));
}

/** 读取全局剧透开关：优先用户上次手动选择（localStorage），未选择过则用全局默认状态 */
function getSpoilerAll() {
    const v = localStorage.getItem(SPOILER_KEY);
    if (v === null) return window.SETTINGS.spoiler_default === "1";
    return v === "1";
}

/** 设置全局剧透开关并同步页面 */
function setSpoilerAll(on) {
    localStorage.setItem(SPOILER_KEY, on ? "1" : "0");
    $$(".spoiler-blur").forEach(el => el.classList.toggle("revealed", on));
    const st = $("#spoiler-toggle");
    if (st) st.textContent = on ? "剧透：全部显示" : "剧透：默认遮挡";
}

/** 长文折叠：内容超过阈值自动折叠 + 展开/收起按钮 */
function foldLong(container, threshold = 420) {
    if (!container) return;
    if (container.scrollHeight <= threshold + 8) return;   // 内容不足一屏不折叠
    const wrap = document.createElement("div");
    wrap.className = "fold-wrap";
    container.parentNode.insertBefore(wrap, container);
    wrap.appendChild(container);
    // 折叠高度走 CSS 变量：调用方阈值各异（300/430/600），默认 430 兼容未设变量的场景
    container.style.setProperty("--fold-h", threshold + "px");
    container.classList.add("foldable", "folded");
    const btn = document.createElement("button");
    btn.className = "btn btn-outline btn-sm fold-toggle";
    btn.textContent = "展开完整正文";
    btn.onclick = () => {
        const folded = container.classList.toggle("folded");
        btn.textContent = folded ? "展开完整正文" : "收起正文";
    };
    wrap.appendChild(btn);
}

/* ====================================================================
   系统设置加载 / 模式切换
   ==================================================================== */

/** 加载系统设置并应用到界面（编辑模式、标题、按钮文案） */
let settingsLoaded = false;
async function loadSettings() {
    try {
        window.SETTINGS = await api("/api/settings");
        settingsLoaded = true;
    } catch (e) {
        // 加载失败：保留内联注入 / 上次已知的模式状态并明确提示，不静默回退浏览态
        toast((settingsLoaded ? "设置刷新失败" : "设置加载失败，当前模式可能不是最新") + "：" + e.message, "error");
    }
    applySettingsUI();
}

/** 把系统设置反映到界面 */
function applySettingsUI() {
    window.EDIT_MODE = window.SETTINGS.edit_mode === "1";
    document.body.classList.toggle("edit-mode", window.EDIT_MODE);
    // 浏览器标签标题 / 导航大标题同步自定义系统名称
    document.title = window.SETTINGS.system_name || "角色档案展柜系统";
    const sn = $(".sys-name");
    if (sn) sn.textContent = window.SETTINGS.system_name || "角色档案展柜系统";
    // 模式分段开关（浏览 | 编辑）：激活侧 aria-pressed=true，状态一目了然
    const cur = window.EDIT_MODE ? "edit" : "browse";
    [["browse", $("#mode-browse")], ["edit", $("#mode-edit")]].forEach(([k, b]) => {
        if (b) b.setAttribute("aria-pressed", k === cur ? "true" : "false");
    });
    const stt = $("#spoiler-toggle");
    if (stt) stt.textContent = getSpoilerAll() ? "剧透：全部显示" : "剧透：默认遮挡";
}

/** 编辑密码输入弹窗（返回密码字符串或 null） */
async function promptPassword() {
    const r = await qmodal({
        title: "编辑模式密码",
        html: '<p class="text-sm text-muted mb-3">本档案集已设置编辑密码，请输入密码以解锁编辑模式。</p>' +
              '<input type="password" id="q-pwd" class="inp" placeholder="请输入编辑密码" ' +
              'onkeydown="if(event.key===\'Enter\')this.closest(\'.modal-panel\').querySelector(\'.modal-foot .btn:last-child\').click()">',
        buttons: [
            { text: "取消", value: null, type: "ghost" },
            {
                text: "解锁", value: 1, type: "primary",
                validate: (panel) => {
                    const v = $("#q-pwd", panel).value;
                    if (!v) { toast("请输入密码", "warn"); return false; }
                    return true;
                },
            },
        ],
    });
    if (!r) return null;
    return $("#q-pwd").value;
}

/** 模式切换：二次确认 → （进入编辑模式时）密码解锁 → 后端持久化 → 刷新页面 */
let modeSwitching = false;
async function toggleEditMode() {
    if (modeSwitching) return;   // 确认弹窗/请求进行中防重复触发
    modeSwitching = true;
    const seg = $(".mode-seg");
    if (seg) seg.classList.add("busy");
    try {
        await doToggleEditMode();
    } finally {
        modeSwitching = false;
        if (seg) seg.classList.remove("busy");
    }
}
async function doToggleEditMode() {
    const toEdit = !window.EDIT_MODE;
    const r = await qmodal({
        title: "模式切换确认",
        html: toEdit
            ? "<p>确定要<b>进入编辑模式</b>吗？<br><span class='text-muted text-sm'>进入后可新增、编辑、删除档案，以及维护人物关系与世界观资料。</span></p>"
            : "<p>确定要<b>退出编辑模式</b>，切换为浏览模式吗？<br><span class='text-muted text-sm'>切换后所有编辑功能将被隐藏，数据为只读状态。</span></p>",
        buttons: [
            { text: "取消", value: 0, type: "ghost" },
            { text: toEdit ? "进入编辑模式" : "切换为浏览模式", value: 1, type: toEdit ? "primary" : "gold" },
        ],
    });
    if (r !== 1) return;
    if (toEdit) {
        // 有密码则先解锁（解锁状态保存在服务端会话）
        if (window.SETTINGS.has_password) {
            const pwd = await promptPassword();
            if (pwd === null) return;
            try {
                await api("/api/unlock", { method: "POST", body: { password: pwd } });
            } catch (e) {
                toast(e.message || "密码错误", "error");
                return;
            }
        } else {
            try { await api("/api/unlock", { method: "POST", body: {} }); } catch (_) { /* 无密码可直接解锁 */ }
        }
    }
    try {
        await api("/api/settings", { method: "POST", body: { key: "edit_mode", value: toEdit ? "1" : "0" } });
        toast(toEdit ? "已进入编辑模式" : "已切换为浏览模式（只读）", "ok");
        setTimeout(() => location.reload(), 400);
    } catch (e) {
        toast(e.message, "error");
    }
}

/* ====================================================================
   基础控件绑定（导航高亮 / 剧透 / @链接）
   ==================================================================== */
function bindBaseControls() {
    $$(".mode-seg button").forEach(b => b.addEventListener("click", () => { toggleEditMode(); }));
    const st = $("#spoiler-toggle");
    if (st) st.addEventListener("click", () => { setSpoilerAll(!getSpoilerAll()); });
    // 导航当前页高亮（「更多 ▾」面板内的低频项作为 .nav-links 后代一并覆盖）
    $$(".nav-links a").forEach(a => {
        if (a.getAttribute("href") === location.pathname) a.classList.add("active");
    });
    // 「更多 ▾」导航下拉（仅 1100~1320px 中宽屏显示按钮；点击开合 / 点外关闭 / Esc 关闭 / 跨断点复位）
    const navMore = $("#nav-more");
    if (navMore) {
        const moreBtn = $("#nav-more-btn");
        const closeMore = () => {
            navMore.classList.remove("open");
            moreBtn.setAttribute("aria-expanded", "false");
        };
        moreBtn.addEventListener("click", () => {
            const open = navMore.classList.toggle("open");
            moreBtn.setAttribute("aria-expanded", open ? "true" : "false");
        });
        // 点击面板外关闭（捕获阶段，先于页面其他委托执行）
        document.addEventListener("click", (e) => {
            if (navMore.classList.contains("open") && !navMore.contains(e.target)) closeMore();
        }, true);
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && navMore.classList.contains("open")) closeMore();
        });
        // 离开 1100~1320 区间时面板在「下拉 / contents 内联」形态间切换，复位开合状态
        const mqMore = window.matchMedia("(min-width: 1100px) and (max-width: 1320px)");
        const onMqMore = () => { if (!mqMore.matches) closeMore(); };
        if (mqMore.addEventListener) mqMore.addEventListener("change", onMqMore);
        else if (mqMore.addListener) mqMore.addListener(onMqMore);
    }
    // 全局事件委托：剧透块点击展开 / @提及跳转
    document.addEventListener("click", (e) => {
        const sp = e.target.closest(".spoiler-blur");
        if (sp) {
            // 全局展开状态下不再按块收缩
            if (!getSpoilerAll()) sp.classList.toggle("revealed");
            return;
        }
        const m = e.target.closest("a.mention");
        if (m) {
            e.preventDefault();
            const cid = parseInt(m.getAttribute("data-cid"), 10);
            if (cid) window.JUMP.openChar(cid);
        }
    });

    // Tooltip 悬浮提示 / 全局快捷键（见下方模块）
    enhanceTooltips();
    bindShortcuts();
}

/* ====================================================================
   Tooltip 悬浮提示系统
   --------------------------------------------------------------------
   将元素的原生 title 提示转为统一样式的悬浮气泡（data-tip + CSS），
   并对页面动态插入的节点持续生效（MutationObserver）。
   ==================================================================== */

/** 把 title 转移为 data-tip（保留后清空 title，避免原生样式与自定义气泡重复） */
function attachTip(el) {
    if (!el || el.getAttribute("data-tip") != null) return;
    const t = el.getAttribute("title");
    if (t) {
        el.setAttribute("data-tip", t);
        el.removeAttribute("title");
    }
}

/* ---- 气泡渲染改为 body 级 fixed 定位层（portal）----
   旧方案为元素内 ::after 伪元素气泡，会被任何 overflow:hidden/auto 祖先
   （卡片封面、抽屉头部、表格容器等）裁剪——卡片角标、抽屉状态胶囊等场景
   文字无法完整显示。改为挂载在 body 上的单一 fixed 层后：
   · 不受任何祖先 overflow / 裁剪 / 层叠上下文影响，文字永远完整；
   · 位置随触发元素实时计算：默认上方居中，上方空间不足自动翻到下方，
     横向钳制在视口内（两侧 8px 安全边距），箭头跟随触发元素中心。 */
let _tipLayer = null;      // 全局唯一气泡层
let _tipFor = null;        // 当前气泡对应的触发元素
let _tipHideT = null;

function _tipLayerEl() {
    if (!_tipLayer) {
        _tipLayer = document.createElement("div");
        _tipLayer.id = "oc-tip";
        document.body.appendChild(_tipLayer);
    }
    return _tipLayer;
}

function hideTip() {
    if (_tipHideT) clearTimeout(_tipHideT);
    if (_tipLayer) _tipLayer.classList.remove("on");
    _tipFor = null;
}

function showTip(el) {
    const text = el.getAttribute("data-tip");
    if (!text) { hideTip(); return; }
    const layer = _tipLayerEl();
    layer.textContent = text;          // textContent 渲染，天然免疫注入
    layer.classList.add("on");
    layer.classList.remove("below");
    layer.style.setProperty("--ax", "50%");

    const r = el.getBoundingClientRect();
    const bw = layer.offsetWidth;      // CSS: width:max-content; max-width:300px
    const bh = layer.offsetHeight;
    const gap = 7, margin = 8;
    // 横向：中心对齐 + 视口钳制；箭头横向指向触发元素中心（钳在气泡内）
    let left = r.left + r.width / 2 - bw / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - bw - margin));
    const ax = Math.max(14, Math.min(r.left + r.width / 2 - left, bw - 14));
    layer.style.setProperty("--ax", ax + "px");
    // 纵向：默认上方；上方空间不足翻到下方；下方也放不下且上方够则回翻
    let top = r.top - bh - gap;
    let below = false;
    if (top < margin) {
        top = r.bottom + gap;
        below = true;
        if (top + bh > window.innerHeight - margin && r.top >= bh + gap + margin) {
            top = r.top - bh - gap;
            below = false;
        }
    }
    layer.style.left = left + "px";
    layer.style.top = top + "px";
    layer.classList.toggle("below", below);
    _tipFor = el;
}

/** 启用全站 tooltip：扫描现有元素 + 监听后续动态插入的节点 */
function enhanceTooltips() {
    $$("[title]").forEach(attachTip);
    const mo = new MutationObserver((ms) => {
        ms.forEach(m => m.addedNodes.forEach(n => {
            if (n.nodeType !== 1) return;
            if (n.matches && n.hasAttribute("title")) attachTip(n);
            if (n.querySelectorAll) {
                const list = n.querySelectorAll("[title]");
                for (let i = 0; i < list.length; i++) attachTip(list[i]);
            }
        }));
    });
    mo.observe(document.body, { childList: true, subtree: true });
    /* 悬停委托（捕获阶段）：运行期通过 el.title= 动态设置的提示即时转为 data-tip；
       悬停任意 [data-tip] 元素 → 在 body 级气泡层显示完整文本（位置自适应，永不裁剪） */
    document.addEventListener("mouseover", (e) => {
        const el = e.target.closest("[data-tip], [title]");
        if (!el) return;
        if (el.hasAttribute("title")) attachTip(el);
        if (_tipFor === el) return;      // 同元素内移动子节点：不重建，避免闪烁
        showTip(el);
    }, true);
    // 离开触发元素（relatedTarget 仍在元素内则不隐藏，避免子节点间移动闪烁）
    document.addEventListener("mouseout", (e) => {
        if (!_tipFor) return;
        const rt = e.relatedTarget;
        if (rt && _tipFor.contains(rt)) return;
        if (_tipHideT) clearTimeout(_tipHideT);
        _tipHideT = setTimeout(() => { if (_tipLayer) _tipLayer.classList.remove("on"); _tipFor = null; }, 60);
    }, true);
    // 滚动 / 视口变化：气泡为 fixed 定位不随文档滚动，直接隐藏（重新悬停即重新定位）
    document.addEventListener("scroll", () => { if (_tipFor) hideTip(); }, true);
    window.addEventListener("resize", () => { if (_tipFor) hideTip(); });
    document.addEventListener("mousedown", (e) => {
        /* 再点同一“?”图标：不预先隐藏，交给下方 click 委托做 toggle 关闭 */
        if (_tipFor && _tipFor.classList.contains("help-q") &&
            e.target.closest && e.target.closest(".help-q") === _tipFor) return;
        if (_tipFor) hideTip();
    }, true);
    /* “?”提示图标（.help-q）：点击切换气泡（触屏无 hover 的主要触发方式）；
       点击 ? 以外的任意区域关闭由 ? 打开的气泡（悬停打开的仍走 mouseout 关闭） */
    document.addEventListener("click", (e) => {
        const el = e.target.closest(".help-q");
        if (!el) {
            if (_tipFor && _tipFor.classList && _tipFor.classList.contains("help-q")) hideTip();
            return;
        }
        if (_tipFor === el) { hideTip(); return; }
        showTip(el);
    });
}

/* ====================================================================
   全局快捷键
   --------------------------------------------------------------------
   F1 / ?       打开帮助文档页
   Ctrl+S       保存当前编辑弹窗（由 app.js 在编辑器打开时注册处理器）
   Esc / ← →    由各页面自行处理（详情抽屉/全屏预览/沉浸阅读）
   ==================================================================== */

/** 快捷键回调注册表：{ save: fn }（app.js 编辑弹窗打开/关闭时维护） */
window.SHORTCUT_HANDLERS = { save: null };

function bindShortcuts() {
    document.addEventListener("keydown", (e) => {
        // 输入框内仅保留 F1（避免 ? 与 Ctrl+S 抢用户输入）
        const inField = e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
        if (e.key === "F1" || (!inField && e.key === "?")) {
            e.preventDefault();
            location.href = "/help";
            return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            if (window.SHORTCUT_HANDLERS.save) window.SHORTCUT_HANDLERS.save();
            else toast("当前没有正在编辑的档案，Ctrl+S 仅在编辑弹窗打开时有效", "warn");
        }
    });
}

/* ====================================================================
   新手向导（分步引导）
   --------------------------------------------------------------------
   首次进入且档案库为空时由首页自动弹出（app.js 判断），
   也可在帮助文档页点「重新打开新手向导」随时重看。
   完成/跳过/关闭均记录 localStorage，同一浏览器不再自动弹出。
   ==================================================================== */

/* ====================================================================
   模块教程数据（MODULE_GUIDES）—— 新手引导核心数据源
   --------------------------------------------------------------------
   每个模块描述系统一个板块：概念简介 + 关键功能点（含用法说明）。
   · page：所属页面路径（null = 非独立页面，仅出现在教程中心）
   · items：[功能点, 用法说明] 渲染为模块教程弹窗 / 教程中心
   · helpAnchor：帮助文档对应章节锚点（详情可跳转细读）
   ==================================================================== */
const MODULE_GUIDES = [
    {
        id: "archive", page: "/", icon: "🗂", title: "角色档案库（首页）", helpAnchor: "#h-chars",
        desc: "集中管理全部角色卡片：搜索、筛选、多视图切换、批量操作与每日抽取。",
        items: [
            ["搜索与筛选", "顶部搜索框按名称/简介/故事内容实时过滤；「筛选」可按标签/分组/存在状态多条件叠加；点击卡片上的标签便签可直接按该标签筛选。"],
            ["四种视图切换", "▦网格 / ☷列表 / ▥瀑布 / ▤分组堆叠 随时切换；「⇆横廊」改为宽幅横向滑动浏览。"],
            ["卡片交互", "点击卡片打开角色档案详情；悬浮故事分组封条可预览同组角色；📌表示置顶优先展示。"],
            ["今日角色抽取", "书房页点「★今日角色」随机翻牌抽取，支持重新抽取与结果锁定；选中角色的徽标展示在档案页卡片上，每天一份小惊喜。"],
            ["批量操作", "编辑模式下「▣批量选择」：批量改标签/分组/状态/置顶、生成拼接立绘大图、导出角色包、批量删除（进回收站可恢复）。"],
            ["新建与导入", "「＋新建角色」创建档案；「⬆导入角色包」可将他人分享的 .zip 角色包合并进来，撞名自动改名。"],
            ["详情抽屉与导出", "点卡片打开详情：头部状态胶囊可切换角色状态、预览多子图集、←/→ 进入沉浸阅读；右上角支持打印档案书、导出长图 PNG / 3:4 分享图 / 独立角色包，导出前可勾选包含模块与状态版本。"],
            ["导出家族概览", "除单角色打印档案书 / 长图 / 分享图 / 角色包外：批量模式可生成拼接立绘大图与「📚 集合书」合订长图；好感矩阵、关系网络图、合集章节（PDF/PNG/DOCX）均有独立导出入口——详见帮助「14 · 各种导出功能」。"],
        ],
    },
    {
        id: "editor", page: null, icon: "✏", title: "编辑角色档案", helpAnchor: "#h-chars",
        desc: "创建/编辑角色时弹出的核心编辑器，内容自动保存草稿。",
        items: [
            ["打开方式", "首页点「＋新建角色」创建档案；或点角色卡片进详情后点「编辑档案」修改。编辑弹窗顶部可切换查看角色的不同状态。"],
            ["基本信息", "名称、代号、简介、头像封面等基础字段，保存后立即在首页呈现。"],
            ["结构化属性", "「属性」栏目支持一键快捷预设填充、行增删与拖拽排序；空状态有示例行引导。"],
            ["标签与分组", "勾选仅调整该角色关联、不会删除标签本身；面板支持拼音/使用量排序、搜索框与长列表折叠。"],
            ["角色多状态", "同一角色可维护多套完全独立的状态（少年/成年/黑化），数据互不继承；可新增/复制/删除并设默认展示状态。"],
            ["多子图集", "可建多个命名子图集（冬季立绘/战斗形态…），各含备注与图片，支持拖拽排序。"],
            ["故事多分支", "分支自定义标题与正文；编辑器支持「编辑 / 分屏 / 预览」三态（默认分屏实时预览，输入即见排版效果），富文本支持字体颜色/字号，自动保存草稿、版本快照回滚、回收站归档。"],
            ["草稿自动保存", "编辑弹窗全部内容（含故事分支、人际关系、标签分组勾选）自动留存草稿；误关弹窗重开提示恢复，正式保存或「放弃修改」后清除。"],
            ["人际关系与好感度", "添加角色关系与 -100~100 单向好感度，支持家人/恋人/朋友等分组、排序、批量操作；对方有多套状态时可为每条记录指定「指向状态」。"],
            ["历史版本", "每次保存留快照，可任选两版对比差异并一键回滚。"],
        ],
    },
    {
        id: "relations", page: "/relations", icon: "🕸", title: "人物关系网络图", helpAnchor: "#h-relations",
        desc: "以交互式图谱呈现角色间的关系网络，纯视图操作不改动数据。",
        items: [
            ["三种图谱入口", "切换「自定义选集网络图」圈选角色生成专属图谱（可随时重选成员）；「按故事分组快速生成图谱」一键出组内关系；默认展示全部角色网络图。"],
            ["角色状态筛选", "「角色状态」可为每个角色指定哪套状态的关系参与渲染，平行世界变体连线独立展示。"],
            ["拖拽与缩放", "节点自由拖拽并自动保存布局；右下滑块/输入框（10%-200%）+ 鼠标滚轮精确缩放。"],
            ["导出 PNG", "「导出网络图 PNG」按当前布局与缩放比例导出，放大后导出更清晰。"],
            ["编辑关系", "编辑模式下可添加关系，支持双向、连线颜色与「指向状态」，条目可再编辑。"],
            ["演变对比", "多状态角色的详情抽屉内有「⇄ 演变对比」按钮：选取两套状态对比人际关系变化（新增 / 消失 / 好感值升降），纯前端对比不改数据。"],
        ],
    },
    {
        id: "affections", page: "/affections", icon: "💞", title: "好感统计", helpAnchor: "#h-affections",
        desc: "单向好感度数据的录入与统计可视化：四个排行榜 + 热力矩阵。",
        items: [
            ["好感从哪来", "好感数据在「编辑角色」弹窗的【人际关系】栏目录入：添加 TA 认识的角色并填写 -100~100 的单向好感度（支持家人/恋人/朋友等分组、拖拽排序、批量操作）。"],
            ["指向状态", "对方有多套「角色状态」时可为每条记录指定「指向状态」（如对本尊与黑化版的好感分开填写），同一目标不同状态互相独立、互不覆盖。"],
            ["四个排行榜", "最受欢迎（按录入人次计，区分人数/人次）、最高好感对、最冷关系、单恋/错付；每榜展示前 12 名，多条状态记录带徽标独立参榜。"],
            ["热力矩阵", "行=发起角色、列=目标角色，冷→暖渐变；同对多条状态记录取均分，悬浮查看每条状态明细。"],
            ["跳转与导出", "点击角色名或矩阵格子直达角色档案；「导出矩阵 PNG」保存当前统计图。"],
        ],
    },
    {
        id: "world", page: "/world", icon: "🌍", title: "世界观资料库", helpAnchor: "#h-world",
        desc: "独立维护世界观设定：种族、地理、历史、规则等条目。",
        items: [
            ["条目创建与搜索", "「＋新建资料条目」按分类录入设定，顶栏搜索按标题/正文全文检索。"],
            ["条目详情", "点击条目查看完整内容；编辑模式下可修改、删除，正文编辑器支持「编辑 / 分屏 / 预览」三态（默认分屏实时预览），并支持版本历史快照对比回滚。"],
            ["多图集与图片标注", "每个条目可建最多 20 个图集（各含名称/说明/封面）；每张图片可附最多 2000 字富文本标注（支持剧透标记与 @角色提及），带实时字数统计。"],
            ["双链与反向引用", "正文输入 [[条目名]]（有自动完成）即可双向跳转；条目卡片列出「被引用于」的其他条目，点击直达。"],
            ["关联角色（双向）", "编辑条目时勾选关联角色，条目卡片以头像胶囊列出；被关联角色的首页封面出现 🌐 角标、档案抽屉有「关联世界观」胶囊，双向互通。"],
            ["分类与排序", "条目分类可自由填写（地理/种族/组织…），页面顶部一键过滤；编辑模式下拖拽卡片调整展示顺序，顺序自动保存。"],
        ],
    },
];

/* 分批补丁额外模块：与 MODULE_GUIDES 合并为 ALL_MODULE_GUIDES 供全站使用 */
const MODULE_GUIDES_EXTRA = [
    {
        id: "collections", page: "/collections", icon: "📚", title: "合集故事", helpAnchor: "#h-collections",
        desc: "创作多角色联动的章节小说，篇章化关联角色与现实世界观的记录平台。",
        items: [
            ["新建合集", "「＋新建故事合集」开一部新篇章，设置标题与简介。"],
            ["绑定角色与身份", "绑定时可为每个角色设置出场身份（主角/配角/路过），该身份仅隶属当前合集，不影响角色全局。"],
            ["绑定世界观", "可关联世界观资料条目，实现合集与世界观双向联动跳转。"],
            ["登场角色与相关故事", "合集详情展示登场角色清单（带主角/配角/路过身份标签）；角色档案详情页「相关故事」栏反向列出 TA 参与的篇目与身份，双向互通。"],
            ["章节编辑", "章节支持富文本编辑（编辑器「编辑 / 分屏 / 预览」三态，默认分屏实时预览）、草稿自动保存、版本快照回滚、拖拽排序与回收站归档。"],
            ["导出", "支持 PDF/长图 PNG/DOCX 单章及全组合并导出。"],
            ["层级上限与封面", "最多 50 个合集、单合集 1000 章；合集封面上传后进入 16:9 裁剪窗口（拖动/缩放调整位置），展示于列表卡片与详情页顶部，可一键移除。"],
            ["状态维度绑定", "绑定以「角色+角色状态」为独立条目：同一角色的多套状态可分别参演并各自设置出场身份；绑定行内状态下拉可切换版本，合集主页头像下方显示状态名子标签。"],
        ],
    },
    {
        id: "recent", page: "/recent", icon: "🕘", title: "最近浏览", helpAnchor: "#h-recent",
        desc: "自动记录最近查看过的角色与合集，便于快速回访。",
        items: [
            ["自动记录", "浏览角色详情或合集时自动记录，按时间倒序排列。"],
            ["批量删除", "点「☑管理」进入勾选模式，可全选/反选、删除选中项或清空全部记录。"],
        ],
    },
    {
        id: "recycle", page: "/recycle", icon: "♻", title: "回收站", helpAnchor: "#h-recycle",
        desc: "软删除内容的暂存区，误删可恢复。",
        items: [
            ["分类页签", "按角色/分组/关系/资料等类型切换查看删除内容。"],
            ["恢复与彻底删除", "搜索定位后「↩批量恢复」还原；「✕彻底删除」才真正清除，不可恢复。"],
        ],
    },
    {
        id: "logs", page: "/logs", icon: "📜", title: "操作日志", helpAnchor: "#h-logs",
        desc: "系统关键操作的时间线记录，便于回溯。",
        items: [
            ["时间线记录", "自动记录增删改、导入导出等关键操作。"],
            ["刷新与清空", "「⟳刷新」拉取最新日志；编辑模式下可「清空全部日志」且不可恢复。"],
        ],
    },
    {
        id: "settings", page: "/settings", icon: "⚙", title: "系统设置", helpAnchor: "#h-settings",
        desc: "系统级配置集中地：从档案集信息到数据安全。",
        items: [
            ["档案集信息与密码", "修改系统名称；设置编辑密码后，浏览/编辑模式切换需解锁。"],
            ["导入导出备份", "导出完整数据 zip；导入支持「追加/覆盖合并」两种模式，可与他人交换档案库。"],
            ["版本快照上限", "设定每个档案保留的历史版本数量，防止数据库膨胀。"],
            ["启动自动备份", "开启后每次启动自动备份，可指定目录与保留份数，也可手动「立即备份」。"],
            ["数据校验修复", "🔍校验只查不改，🛠一键修复清理失效引用与孤立记录。"],
            ["好感度展示自定义", "自定义好感区间的标签名称与颜色。"],
            ["清空数据重来", "红色高危区块：清空全部创作内容（角色/世界观/合集…）并重置新手引导，请谨慎使用。"],
        ],
    },
    {
        id: "concepts", page: null, icon: "💡", title: "全局概念与快捷键", helpAnchor: "#h-shortcuts",
        desc: "贯穿全站的通用机制，首次使用务必了解。",
        items: [
            ["编辑/浏览模式", "浏览模式只能查看；切换右上角按钮进入编辑模式才能录入或修改（可设密码保护）。"],
            ["剧透遮挡", "「剧透：默认遮挡」开关：开启时所有剧透内容需点击才显示，防剧透分享。"],
            ["快捷键", "F1 / ? 打开帮助文档；Ctrl+K 全局搜索命令面板；Ctrl+S 保存当前编辑弹窗；Esc 分级关闭大图/沉浸阅读/抽屉；◄► 图集与沉浸阅读翻页；帮助页内 Ctrl+F 聚焦搜索框。"],
            ["导出家族", "角色档案可导出打印档案书/长图 PNG/3:4 分享图/角色包；统计与图谱均有 PNG 导出能力。"],
            ["软删除", "删除操作默认进回收站可恢复，不必担心误删。"],
        ],
    },
    {
        id: "analysis", page: "/dashboard", icon: "📊", title: "书房与分析功能", helpAnchor: "#h-upgrades",
        desc: "全站数据总览第一屏与高级分析工具：完成度雷达、角色对比、好感流向、关系探索推荐等。",
        items: [
            ["书房总览", "顶部导航「书房」第一屏：数字卡片、写作成就（章节累计字数）、本月变更、资料完成度最待补角色 Top12；「备忘便签」（可选底色、拖拽排序，上限 200 条）与「日历备注」（清空内容保存即删除）随手记录。"],
            ["全局搜索命令面板", "任意页按 Ctrl+K（Mac Cmd+K）或点顶栏「🔍 全局搜索」：一次搜索角色/世界观/合集/章节，↑↓ 选择、Enter 直达；空查询时显示最近搜索与快捷动作。"],
            ["角色完成度与对比", "详情抽屉「📊 完成度」七维雷达（简介/故事/标签/分组/人际/图集/属性），缺失维度可一键「去补充」；首页工具条「📊 资料完成度」看全库仪表盘，「⚖ 对比」支持角色 vs 角色、状态 vs 状态。"],
            ["集合书与好感分析", "批量选择模式「📚 集合书」把多角色合订导出为单张长图（封面页+目录页+每角色一页）；好感统计页可切「🧩 分组面板」「🌊 好感流向图（Sankey）」与矩阵「聚类序」。"],
            ["关系链路与一致性检查", "人物关系页「🔗 链路」查询任意两角色最短关系链（深度可调）并在图中高亮；世界观页「✅ 一致性检查」一键体检断链 / @提及失效 / 重复标题 / 插图缺失。"],
            ["关系探索（灵感推荐）", "书房「🔍 关系探索」卡片自动推荐「理论上应该有关系、但尚未直连」的角色对（综合推荐分 0~100 + 推荐理由）；点击姓名直达档案，「↻」绕过缓存重算，「✕」忽略单条推荐（名单存本浏览器，刷新仍生效）；关系网太小时会提示先补几条关系。"],
        ],
    },
];

/**
 * 全量模块教程列表（首批 + 分批补丁合并，教程中心/页面气泡统一取用）。
 * —— 维护约定（引导↔帮助对齐）：每个模块教程 item 描述的功能，必须能在其
 * helpAnchor 指向的 help.html 章节中检索到对应说明；在教程中新增 item 时，
 * 务必同步补充帮助文档对应章节文案，反之亦然。禁止只改一边造成两渠道漂移。
 */
const ALL_MODULE_GUIDES = MODULE_GUIDES.concat(MODULE_GUIDES_EXTRA);

/* ====================================================================
   富文本三态模式条（编辑 / 分屏 / 预览）—— 角色故事 / 世界观 / 章节三处编辑器共享。
   · 默认「分屏」：源码与渲染效果并排，输入 250ms 防抖实时同步；渲染走旁路 DOM
     （不碰 textarea），光标 / 选区 / Ctrl+Z 撤销历史无损；存储格式仍为裸标记，
     草稿自动保存 / 版本快照 / 导出管线零感知。
   · 偏好记忆：localStorage oc_rt_mode_<key>；同 key 多实例（多分支行）联动切换，
     实例随 DOM 移除自动退订，无泄漏。
   · 首访提示（C1）：oc_rt_tip_<key> 一次性气泡，「知道了」收起。
   用法：window.rtModeBar({ bar, ta, preview, key, tip?, onRender? })
   ==================================================================== */
window.rtModeBar = function (opts) {
    const ta = opts.ta, preview = opts.preview, bar = opts.bar;
    const key = opts.key || "default";
    if (!ta || !preview || !bar) return null;
    const MODE_KEY = "oc_rt_mode_" + key, TIP_KEY = "oc_rt_tip_" + key;

    // 包裹层：分屏时 ta 与 preview 并排（窄屏单列堆叠由 CSS 处理）
    const wrap = document.createElement("div");
    wrap.className = "rt-split-wrap";
    ta.parentNode.insertBefore(wrap, ta);
    wrap.appendChild(ta);
    wrap.appendChild(preview);

    // 三态按钮组（追加到工具栏尾部，与既有 flex 弹簧配合自然靠右）
    const sw = document.createElement("span");
    sw.className = "rt-mode-sw";
    sw.innerHTML =
        '<button type="button" data-m="edit" title="纯源码模式（高级用法）">编辑</button>' +
        '<button type="button" data-m="split" title="源码 + 实时效果并排（推荐）">分屏</button>' +
        '<button type="button" data-m="view" title="整版渲染效果">预览</button>';
    bar.appendChild(sw);

    // 同 key 实例联动（多分支行同步切换，偏好保持一致）
    const _RT_SUBS = (window._rtModeSubs = window._rtModeSubs || {});
    const subs = (_RT_SUBS[key] = _RT_SUBS[key] || []);

    let mode = "split";
    try {
        const saved = localStorage.getItem(MODE_KEY);
        if (saved === "edit" || saved === "split" || saved === "view") mode = saved;
    } catch (_) { /* 本地存储不可用时用默认值 */ }

    function render() {
        preview.innerHTML = renderRich(ta.value);
        applySpoilerState(preview);
        if (typeof opts.onRender === "function") opts.onRender(preview);
    }
    let timer = null;
    ta.addEventListener("input", () => {
        if (mode === "edit") return;
        clearTimeout(timer);
        timer = setTimeout(render, 250);
    });

    function apply() {
        sw.querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.m === mode));
        wrap.classList.toggle("split", mode === "split");
        preview.classList.toggle("hidden", mode === "edit");
        ta.classList.toggle("hidden", mode === "view");
        if (mode !== "edit") render();
    }
    function setMode(m, fromSync) {
        mode = m;
        try { localStorage.setItem(MODE_KEY, m); } catch (_) { /* ignore */ }
        apply();
        if (!fromSync) subs.forEach(fn => fn(m));
    }
    sw.addEventListener("click", (e) => {
        const b = e.target.closest("button[data-m]");
        if (b && b.dataset.m !== mode) setMode(b.dataset.m);
    });
    // 联动订阅：实例脱离 DOM（弹窗关闭 / 分支行重渲染）时自动退订
    subs.push(function sync(m) {
        if (!ta.isConnected) {
            const i = subs.indexOf(sync);
            if (i >= 0) subs.splice(i, 1);
            return;
        }
        setMode(m, true);
    });

    // C1 首访气泡：一次性说明分屏用法（「知道了」收起并记忆）
    if (opts.tip) {
        let tipped = false;
        try { tipped = localStorage.getItem(TIP_KEY) === "1"; } catch (_) { /* ignore */ }
        if (!tipped) {
            const tip = document.createElement("div");
            tip.className = "rt-tip";
            tip.innerHTML = '<span>' + opts.tip + '</span>' +
                '<button type="button" class="rt-tip-x">知道了</button>';
            bar.parentNode.insertBefore(tip, bar.nextSibling);
            $(".rt-tip-x", tip).onclick = () => {
                tip.remove();
                try { localStorage.setItem(TIP_KEY, "1"); } catch (_) { /* ignore */ }
            };
        }
    }

    apply();   // 初次套用（含首次渲染）
    return { setMode, getMode: () => mode };
};

/**
 * 打开新手向导（分步弹窗）
 * 弹窗遮罩使用深色半透明，被引导的目标按钮以 .guide-focus 高亮
 */
window.openOnboarding = function () {
    // G3：第 2 步目标按钮仅存在于档案库首页——从帮助/书房等页面打开向导时，
    // 改为「首页右上角」的纯文字指引并明确告知位置，不再让高亮与文案落空
    const hasNewCharBtn = !!$("#new-char-btn");
    const steps = [
        {
            title: "欢迎使用「" + (window.SETTINGS.system_name || "角色档案展柜系统") + "」",
            html: '<p>这是一套<b>角色档案展柜管理系统</b>：用来集中管理你的原创角色档案、人物关系与世界观资料。</p>' +
                  '<p class="text-sm text-muted">接下来用几步带您快速上手（<b>浏览模式</b>下只能查看，录入资料需切换到<b>编辑模式</b>）。</p>',
            focus: null,
        },
        {
            title: "第 1 步 · 切换到编辑模式",
            html: '<p>点击页面<b>右上角</b>的模式开关（浏览 | 编辑），选择「编辑」侧并确认，即进入编辑模式。</p>' +
                  '<p class="text-sm text-muted">若档案集设置了编辑密码，需要先输入密码解锁。</p>',
            focus: "#mode-edit",
        },
        {
            title: "第 2 步 · 新建第一个角色",
            html: (hasNewCharBtn
                ? '<p>进入编辑模式后，点击档案库右上角的【＋ 新建角色】按钮（正在高亮），填写名称、简介、属性等。</p>'
                : '<p>进入编辑模式后，回到<b>档案库首页</b>，点击页面<b>右上角</b>的【＋ 新建角色】按钮，填写名称、简介、属性等。</p>' +
                  '<p class="text-sm text-muted">📍 当前页面（如帮助 / 书房）没有这个按钮；请返回首页查看，向导会继续陪你走完后续步骤。</p>') +
                  '<p class="text-sm text-muted">编辑弹窗中的内容会自动保存草稿，意外关闭也不怕丢失。</p>',
            focus: hasNewCharBtn ? "#new-char-btn" : null,
        },
        {
            title: "第 3 步 · 认识写作编辑器",
            html: '<p>角色故事 / 世界观 / 章节的编辑器默认<b>分屏实时预览</b>：左边写文字，右边马上看到排版效果，无需任何标记语法知识。</p>' +
                  '<p class="text-sm text-muted">工具栏 <b>B / I / ⚠剧透 / A / Aa</b> 一键排版（先选中文字再点击）；右上角可切【编辑】纯源码或【预览】整版效果，偏好自动记住。</p>',
            focus: null,
        },
        {
            title: "第 4 步 · 查看角色档案",
            html: '<p>点击任意<b>角色卡片</b>打开档案详情：结构化属性、图集、角色故事（支持<b>多分支</b>）一目了然。</p>' +
                  '<p class="text-sm text-muted">详情右上角支持打印档案书、<b>导出长图 PNG</b> / 3:4 分享图（可勾选包含模块与状态版本）；←/→ 键进入沉浸阅读。</p>' +
                  '<p class="text-sm text-muted"><b>多子图集</b>（冬季立绘/战斗形态…）与<b>角色多状态</b>（少年/成年/黑化等，互不继承）可在编辑弹窗维护——细节见「编辑角色档案」模块教程。</p>',
            focus: null,
        },
        {
            title: "第 5 步 · 关系与好感",
            html: '<p>顶部导航进入<b>人物关系</b>网络图：拖拽布局自动保存、按故事分组一键生成图谱、角色状态筛选、10%-200% 精细缩放与导出 PNG，还有「🔗 链路」查询两角色最短关系链。</p>' +
                  '<p class="text-sm text-muted"><b>好感度录入</b>：编辑角色时在【人际关系】栏目添加关系并填写 -100~100 的<b>单向好感度</b>（支持分组/拖拽排序，对方多状态时可指定指向状态）；【好感统计】页提供四个排行榜、热力矩阵、好感流向图与分组面板。</p>',
            focus: null,
        },
        {
            title: "第 6 步 · 合集故事与系统工具",
            html: '<p><b>合集故事</b>：创作多角色联动的章节小说——绑定时可为每个角色设置<b>出场身份</b>（主角/配角/路过）与状态版本，章节富文本编辑、版本回滚，支持导出 PDF/长图/DOCX。</p>' +
                  '<p class="text-sm text-muted">误删内容进<b>回收站</b>可恢复；<b>操作日志</b>回溯关键操作；<b>系统设置</b>里可开启启动自动备份、数据校验修复，角色详情可<b>导出角色包</b>分享给朋友，历史版本随时对比回滚。</p>' +
                  '<p class="text-sm text-muted">注意：弹窗里标签/分组勾选<b>只调整该角色的关联</b>，不会删除标签或分组本身。</p>',
            focus: null,
        },
        {
            title: "第 7 步 · 书房与分析",
            html: '<p>顶部导航还有<b>书房</b>：汇集写作成就、资料完成度、备忘便签与<b>关系探索</b>推荐；首页「📊 完成度」「⚖ 对比」、好感「🌊 流向图」、世界观「✅ 一致性检查」等高级分析值得一试。</p>' +
                  '<p class="text-sm text-muted">任意页按 <b>Ctrl+K</b> 打开全局搜索命令面板，一次搜角色/世界观/合集/章节。右上角【帮助】可查阅完整说明，各页右下角有「❓ 本页教程」。祝创作愉快！</p>',
            focus: null,
        },
    ];
    let idx = 0;
    let panelEl = null;    // 弹窗面板引用（onMount 建立，show 使用）
    const focused = [];    // 已高亮的目标元素（关闭向导时还原）

    function clearFocus() {
        focused.forEach(el => el.classList.remove("guide-focus"));
        focused.length = 0;
    }
    function point(sel) {
        if (!sel) return;
        const el = $(sel);
        if (el) {
            el.classList.add("guide-focus");
            focused.push(el);
            try { el.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) { /* 旧浏览器 */ }
        }
    }
    function finish() {
        localStorage.setItem(ONBOARD_KEY, "1");
        clearFocus();
        closeModal(mask);
    }

    const mask = openModal({
        title: "新手引导",
        html: '<div class="ob-steps"></div>' +
              '<div class="ob-body"></div>',
        onMount: (panel) => {
            panelEl = panel;   // show() 同步执行时 mask 尚未赋值，必须经由 panel 取元素
            const foot = $(".modal-foot", panel);
            const btnJump = document.createElement("button");
            btnJump.className = "btn btn-outline";
            btnJump.textContent = "跳过引导";
            btnJump.onclick = finish;
            const btnPrev = document.createElement("button");
            btnPrev.className = "btn btn-outline ob-prev";
            btnPrev.textContent = "上一步";
            const btnNext = document.createElement("button");
            btnNext.className = "btn ob-next";
            btnNext.textContent = "下一步";
            foot.appendChild(btnJump);
            foot.appendChild(btnPrev);
            foot.appendChild(btnNext);
            show(0);
            btnPrev.onclick = () => { if (idx > 0) show(idx - 1); };
            btnNext.onclick = () => {
                if (idx >= steps.length - 1) { finish(); return; }
                show(idx + 1);
            };
        },
        closable: false,
    });

    function show(i) {
        idx = i;
        clearFocus();
        const s = steps[i];
        $(".modal-head span", panelEl).textContent = s.title;
        $(".ob-steps", panelEl).innerHTML = steps.map((_, k) =>
            '<span class="ob-dot' + (k === i ? " on" : k < i ? " done" : "") + '"></span>'
        ).join("");
        $(".ob-body", panelEl).innerHTML = s.html;
        $(".ob-prev", panelEl).disabled = i === 0;
        $(".ob-next", panelEl).textContent = i === steps.length - 1 ? "完成" : "下一步";
        point(s.focus);
        // 兜底（G3）：任一步骤的目标元素不在当前页面时，追加明确的位置说明，
        // 避免「文案称正在高亮而实际无高亮」的空指引
        if (s.focus && !$(s.focus)) {
            const tip = document.createElement("p");
            tip.className = "text-sm text-muted";
            tip.innerHTML = '📍 指引中的按钮不在当前页面（它位于<b>档案库首页</b>）；请返回首页后对照操作。';
            $(".ob-body", panelEl).appendChild(tip);
        }
    }
    // 点击遮罩视为跳过（与跳过按钮同语义）
    mask.addEventListener("mousedown", (e) => { if (e.target === mask) finish(); });
};

/** 是否已完成过新手向导（本地标记，同浏览器不再自动弹出） */
window.onboardDone = function () {
    return localStorage.getItem(ONBOARD_KEY) === "1";
};

/**
 * 非空库首启动轻量欢迎：分步向导仅由首页「空档案库」路径自动触发（app.js），
 * 导入角色包 / 恢复备份的非空库用户经此补一次引导入口。
 * 打开即写入完成标记（仅此一次，无论用户作何选择）；点「分步引导 / 全部教程」继续深入。
 */
window.openLiteOnboard = function () {
    try { localStorage.setItem(ONBOARD_KEY, "1"); } catch (_) { /* 本地存储不可用时静默 */ }
    openModal({
        title: "👋 欢迎使用「" + (window.SETTINGS.system_name || "角色档案展柜系统") + "」",
        html: '<p>检测到档案库<b>已有内容</b>，已为你跳过长篇分步向导，两个快速上手入口：</p>' +
              '<p class="text-sm text-muted"><b>浏览模式</b>下只能查看，右上角按钮可切换<b>编辑模式</b>录入内容；各页右下角有「❓ 本页教程」，右上角【帮助】有完整说明与常见问题。</p>',
        onMount: (panel) => {
            const maskEl = panel.closest(".modal-mask");
            const foot = $(".modal-foot", panel);
            const bWizard = document.createElement("button");
            bWizard.className = "btn";
            bWizard.textContent = "▶ 分步新手引导";
            bWizard.onclick = () => { closeModal(maskEl); window.openOnboarding(); };
            const bCenter = document.createElement("button");
            bCenter.className = "btn btn-outline";
            bCenter.textContent = "🗺 全部教程";
            bCenter.onclick = () => { closeModal(maskEl); window.openGuideCenter(); };
            const bSkip = document.createElement("button");
            bSkip.className = "btn btn-outline";
            bSkip.textContent = "先逛逛";
            bSkip.onclick = () => closeModal(maskEl);
            foot.appendChild(bWizard);
            foot.appendChild(bCenter);
            foot.appendChild(bSkip);
        },
    });
};

/* ---------------- 公共初始化（所有页面等待此 Promise 后再启动） ---------------- */
/* ====================================================================
   模块教程弹窗 / 教程中心 / 页面气泡入口（数据源 ALL_MODULE_GUIDES）
   ==================================================================== */

/** 模块教程弹窗：概念简介 + 功能点列表 + 帮助页细读链接 */
window.openModuleGuide = function (id) {
    const mod = ALL_MODULE_GUIDES.find(m => m.id === id) || ALL_MODULE_GUIDES[0];
    const itemsHtml = mod.items.map((it, i) =>
        '<div class="modg-item"><div class="modg-item-t"><i class="modg-no">' + (i + 1) + '</i>' + escapeHtml(it[0]) + '</div>' +
        '<div class="modg-item-d">' + escapeHtml(it[1]) + '</div></div>'
    ).join("");
    openModal({
        title: mod.icon + " " + mod.title + " · 模块教程",
        html: '<div class="modg-desc">' + escapeHtml(mod.desc) + '</div>' +
              '<div class="modg-list">' + itemsHtml + '</div>',
        onMount: (panel) => {
            const maskEl = panel.closest(".modal-mask");
            const foot = $(".modal-foot", panel);
            const btnHelp = document.createElement("button");
            btnHelp.className = "btn btn-outline";
            btnHelp.textContent = "📖 帮助文档细读";
            btnHelp.onclick = () => { location.href = "/help" + (mod.helpAnchor || ""); };
            const btnCenter = document.createElement("button");
            btnCenter.className = "btn btn-outline";
            btnCenter.textContent = "🗺 全部教程";
            btnCenter.onclick = () => { closeModal(maskEl); window.openGuideCenter(); };
            const btnClose = document.createElement("button");
            btnClose.className = "btn";
            btnClose.textContent = "知道了";
            btnClose.onclick = () => closeModal(maskEl);
            foot.appendChild(btnHelp);
            foot.appendChild(btnCenter);
            foot.appendChild(btnClose);
        },
    });
};

/** 教程中心：模块地图卡片网格，点击进入对应模块教程 */
window.openGuideCenter = function () {
    const cards = ALL_MODULE_GUIDES.map(m =>
        '<button class="modg-card" data-mid="' + m.id + '">' +
        '<span class="modg-card-icon">' + m.icon + '</span>' +
        '<span class="modg-card-t">' + escapeHtml(m.title) + '</span>' +
        '<span class="modg-card-d">' + escapeHtml(m.desc) + '</span>' +
        '<span class="modg-card-n">' + m.items.length + ' 个功能点 · 点击查看</span></button>'
    ).join("");
    return openModal({
        title: "新手教程中心",
        html: '<p class="text-sm mb-2">选择任意模块，查看该板块的<b>关键功能点与用法说明</b>：</p>' +
              '<div class="modg-grid">' + cards + '</div>',
        onMount: (panel) => {
            const maskEl = panel.closest(".modal-mask");
            $$(".modg-card", panel).forEach(btn => {
                btn.onclick = () => { closeModal(maskEl); window.openModuleGuide(btn.getAttribute("data-mid")); };
            });
        },
    });
};

/** 按 URL 匹配模块，注入右下角「本页教程」悬浮入口；首次访问弹提示气泡一次 */
function initPageGuide() {
    const path = location.pathname;
    const mod = ALL_MODULE_GUIDES.find(m => m.page === path);
    if (!mod) return;
    const fab = document.createElement("button");
    fab.type = "button";
    fab.className = "pg-guide-fab";
    fab.title = "本页教程";
    fab.textContent = "❓";
    document.body.appendChild(fab);

    const hint = document.createElement("div");
    hint.className = "pg-guide-hint";
    hint.innerHTML = '点这里查看 <b>' + escapeHtml(mod.title) + '</b> 的功能讲解';
    const x = document.createElement("button");
    x.type = "button";
    x.className = "pg-guide-hint-x";
    x.textContent = "✕";
    hint.appendChild(x);
    const key = "oc_guide_hint_" + mod.id;
    const gone = () => { if (hint.parentNode) hint.remove(); };
    x.onclick = gone;
    hint.addEventListener("click", (e) => { if (e.target === x) return; gone(); window.openModuleGuide(mod.id); });
    fab.onclick = () => { gone(); window.openModuleGuide(mod.id); };
    if (localStorage.getItem(key) !== "1") {
        localStorage.setItem(key, "1");
        document.body.appendChild(hint);
        setTimeout(gone, 10000);
    }
}

window.commonReady = (async () => {
    bindBaseControls();
    applySettingsUI();   // 同步应用内联初始模式：首帧即正确，无需等 /api/settings
    await loadSettings();
    initPageGuide();
})();

/* ====================================================================
   版本历史面板（角色编辑页 / 资料编辑页共用）
   --------------------------------------------------------------------
   window.openVersionPanel(type, id, label, onRolledBack)
     · type: "character" | "world"
     · 列出全部快照（版本号 + 保存时间）
     · 任选两个版本进行字段级差异对比（文本逐行 diff / 属性 / 标签分组 / 图集）
     · 一键回滚（回滚前后端自动再存一版，可反悔）
     · 删除单个快照 / 清空全部快照
   ==================================================================== */

/** 逐行 LCS 差异：返回 [{t:'eq|add|del', text}]（a→b） */
function _lineDiff(a, b) {
    const A = String(a || "").split(/\r?\n/);
    const B = String(b || "").split(/\r?\n/);
    const n = A.length, m = B.length;
    // 大文本保护：超过 800 行退化为整体对比，避免 LCS 表过大
    if (n > 800 || m > 800) {
        const out = [];
        if (String(a || "") !== String(b || "")) {
            A.forEach(x => out.push({ t: "del", text: x }));
            B.forEach(x => out.push({ t: "add", text: x }));
        }
        return out;
    }
    const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }
    const out = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
        if (A[i] === B[j]) { out.push({ t: "eq", text: A[i] }); i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: "del", text: A[i++] }); }
        else { out.push({ t: "add", text: B[j++] }); }
    }
    while (i < n) out.push({ t: "del", text: A[i++] });
    while (j < m) out.push({ t: "add", text: B[j++] });
    return out;
}

function _diffLinesHtml(lines) {
    if (!lines.length) return '<div class="vdiff-empty">（无内容）</div>';
    if (lines.every(l => l.t === "eq")) return '<div class="vdiff-same text-xs text-muted">内容一致，无差异</div>';
    return '<div class="vdiff-lines">' + lines.map(l =>
        '<div class="vdiff-line vdiff-' + l.t + '">'
        + (l.t === "add" ? "<span>＋</span>" : l.t === "del" ? "<span>－</span>" : "<span>　</span>")
        + "<code>" + escapeHtml(l.text || " ").replace(/ /g, "&nbsp;") + "</code></div>").join("") + "</div>";
}

/** 集合差异（标签 / 分组 / 图片，按字符串锚定） */
function _setDiffHtml(aArr, bArr, render) {
    const a = [...new Set(aArr)], b = [...new Set(bArr)];
    const removed = a.filter(x => !b.includes(x));
    const added = b.filter(x => !a.includes(x));
    if (!removed.length && !added.length)
        return '<div class="vdiff-same text-xs text-muted">无差异（共 ' + b.length + " 项）</div>";
    let h = "";
    if (removed.length) h += removed.map(x => '<div class="vdiff-line vdiff-del"><span>－</span><code>' + escapeHtml(render(x)) + "</code></div>").join("");
    if (added.length) h += added.map(x => '<div class="vdiff-line vdiff-add"><span>＋</span><code>' + escapeHtml(render(x)) + "</code></div>").join("");
    return '<div class="vdiff-lines">' + h + "</div>";
}

window.openVersionPanel = function (type, id, label, onRolledBack, stateId) {
    const isChar = type === "character";
    const isBranch = type === "branch";
    const isChapter = type === "chapter";
    // 角色版本快照按「角色-状态」颗粒度存储：character 类型可传 stateId 只查该状态的快照
    const stateQ = isChar && stateId ? ("?state=" + stateId) : "";
    const baseApi = isBranch ? ("/api/branches/" + id + "/versions")
        : isChar ? ("/api/characters/" + id + "/versions" + stateQ)
        : isChapter ? ("/api/chapters/" + id + "/versions")
        : ("/api/world/" + id + "/versions");
    let rows = [];
    let sel = { A: null, B: null };

    const mask = openModal({
        title: "🕘 历史版本 · " + (label || ""),
        xwide: true,
        html: '<div class="vpanel">'
            + '<div class="vpanel-side">'
            +   '<div class="vpanel-toolbar">'
            +     '<button class="btn btn-xs" id="vp-diff" title="对比下方勾选的两个版本">⇄ 对比两版</button>'
            +     '<button class="btn btn-danger btn-xs" id="vp-clear" title="清空该对象的全部历史快照">清空全部</button>'
            +   '</div>'
            +   '<div class="text-xs text-muted" style="padding:4px 2px 8px;">勾选两版前面的 A / B 圆点后点「对比两版」；快照数量可在系统设置中限制上限。</div>'
            +   '<div id="vp-list" class="vp-list"><div class="loading-tip">正在读取版本列表…</div></div>'
            + '</div>'
            + '<div class="vpanel-main" id="vp-main">'
            +   '<div class="empty-tip"><div class="empty-icon">🕰️</div>'
            +     '<div class="empty-main">选择两个版本进行对比</div>'
            +     '<div class="empty-sub">也可以在左侧直接回滚或删除某个版本</div></div>'
            + '</div></div>',
        onMount: async (panel) => {
            const listEl = $("#vp-list", panel);
            const mainEl = $("#vp-main", panel);

            async function reload() {
                try {
                    rows = await api(baseApi);
                } catch (e) {
                    listEl.innerHTML = '<div class="empty-tip"><div class="empty-main">版本加载失败</div>'
                        + '<div class="empty-sub">' + escapeHtml(e.message) + "</div></div>";
                    return;
                }
                renderList();
            }

            function renderList() {
                if (!rows.length) {
                    listEl.innerHTML = '<div class="empty-tip" style="padding:24px 8px;">'
                        + '<div class="empty-main">暂无历史快照</div>'
                        + '<div class="empty-sub">每次保存后会自动生成一个版本</div></div>';
                    return;
                }
                listEl.innerHTML = rows.map(r =>
                    '<div class="vp-row" data-vid="' + r.id + '">'
                    + '<label class="vp-pick" title="选作对比版本 A"><input type="radio" name="vpA" value="' + r.id + '">A</label>'
                    + '<label class="vp-pick" title="选作对比版本 B"><input type="radio" name="vpB" value="' + r.id + '">B</label>'
                    + '<div class="vp-meta"><b>v' + r.version_no + '</b>'
                    +   '<span class="text-xs text-muted">' + escapeHtml(r.created_at) + '</span></div>'
                    + '<div class="vp-ops">'
                    +   '<button class="btn btn-xs btn-outline vp-view" title="查看该版本保存的完整内容">查看</button>'
                    +   '<button class="btn btn-xs vp-roll" title="用该版本覆盖当前内容（回滚前会自动留存当前状态）">回滚</button>'
                    +   '<button class="btn btn-xs btn-outline vp-del" title="仅删除这一个快照">删</button>'
                    + '</div></div>').join("");
                if (sel.A) { const x = $('input[name="vpA"][value="' + sel.A + '"]', listEl); if (x) x.checked = true; }
                if (sel.B) { const x = $('input[name="vpB"][value="' + sel.B + '"]', listEl); if (x) x.checked = true; }
            }

            async function detail(vid) { return api("/api/versions/" + vid); }

            /* ---- 快照内容查看 ---- */
            listEl.addEventListener("click", async (e) => {
                const btn = e.target.closest(".vp-view");
                if (!btn) return;
                const vid = +btn.closest(".vp-row").dataset.vid;
                mainEl.innerHTML = '<div class="loading-tip">正在读取快照内容…</div>';
                try {
                    const d = await detail(vid);
                    mainEl.innerHTML = renderSnapshot(d.data, "v" + d.version_no + " · " + d.created_at);
                } catch (err) { mainEl.innerHTML = '<div class="empty-tip">' + escapeHtml(err.message) + "</div>"; }
            });

            /* ---- 单快照删除 ---- */
            listEl.addEventListener("click", async (e) => {
                const btn = e.target.closest(".vp-del");
                if (!btn) return;
                const row = btn.closest(".vp-row");
                const vid = +row.dataset.vid;
                const go = await qmodal({
                    title: "删除该历史快照？",
                    html: '<p class="text-sm">仅删除这一条历史版本记录，<b>不影响当前档案内容</b>，且不可恢复。</p>',
                    buttons: [
                        { text: "取消", value: 0, type: "ghost" },
                        { text: "删除快照", value: 1, type: "danger" },
                    ],
                });
                if (go !== 1) return;
                try {
                    await api("/api/versions/" + vid, { method: "DELETE" });
                    sel.A = sel.A === vid ? null : sel.A;
                    sel.B = sel.B === vid ? null : sel.B;
                    toast("快照已删除");
                    await reload();
                } catch (err) { toast(err.message, "error"); }
            });

            /* ---- 回滚 ---- */
            listEl.addEventListener("click", async (e) => {
                const btn = e.target.closest(".vp-roll");
                if (!btn) return;
                const row = btn.closest(".vp-row");
                const vid = +row.dataset.vid;
                const go = await qmodal({
                    title: "确认回滚到该版本？",
                    html: '<div class="warn-box strong">将用历史版本覆盖当前内容。<br>回滚前系统会自动把<b>当前状态另存为一个新版本</b>，如反悔可再次回滚找回。</div>'
                        + '<p class="text-sm text-muted mt-2">图集图片采用「只增补不删除」策略，避免误删素材；标签、分组若已被删除不会自动重建。</p>',
                    buttons: [
                        { text: "取消", value: 0, type: "ghost" },
                        { text: "确认回滚", value: 1, type: "danger" },
                    ],
                });
                if (go !== 1) return;
                try {
                    await api("/api/versions/" + vid + "/rollback", { method: "POST" }, "vp-rollback");
                    toast("已回滚，正在刷新…");
                    closeModal(mask);
                    if (typeof onRolledBack === "function") await onRolledBack();
                } catch (err) { toast(err.message, "error"); }
            });

            /* ---- 记录 A/B 选择 ---- */
            listEl.addEventListener("change", (e) => {
                if (e.target.name === "vpA") sel.A = +e.target.value;
                if (e.target.name === "vpB") sel.B = +e.target.value;
            });

            /* ---- 两版对比 ---- */
            $("#vp-diff", panel).onclick = async () => {
                if (!sel.A || !sel.B) { toast("请先在左侧勾选两个版本（A 与 B）", "warn"); return; }
                if (sel.A === sel.B) { toast("请选择两个不同的版本", "warn"); return; }
                mainEl.innerHTML = '<div class="loading-tip">正在比对差异…</div>';
                try {
                    const [da, db2] = await Promise.all([detail(sel.A), detail(sel.B)]);
                    mainEl.innerHTML = renderDiff(da, db2);
                } catch (err) {
                    mainEl.innerHTML = '<div class="empty-tip">' + escapeHtml(err.message) + "</div>";
                }
            };

            /* ---- 清空全部快照 ---- */
            $("#vp-clear", panel).onclick = async () => {
                const go = await qmodal({
                    title: "清空全部历史快照？",
                    html: '<div class="warn-box strong">将删除该对象的全部历史版本记录（共 ' + rows.length + ' 个），<b>不影响当前内容</b>，且不可恢复。</div>',
                    buttons: [
                        { text: "取消", value: 0, type: "ghost" },
                        { text: "全部清空", value: 1, type: "danger" },
                    ],
                });
                if (go !== 1) return;
                const col = isBranch ? "branches" : isChar ? "characters" : isChapter ? "chapters" : "world";
                try {
                    const r = await api("/api/" + col + "/" + id + "/versions/clear", { method: "POST" });
                    sel = { A: null, B: null };
                    toast(r.msg || "已清空");
                    await reload();
                    mainEl.innerHTML = '<div class="empty-tip"><div class="empty-main">历史快照已清空</div>'
                        + '<div class="empty-sub">下次保存时会重新开始记录版本</div></div>';
                } catch (err) { toast(err.message, "error"); }
            };

            /* ---- 内容渲染 ---- */
            function renderSnapshot(d, title) {
                const kv = (k, v) => '<div class="vp-kv"><b>' + k + "</b><span>"
                    + escapeHtml(v == null || v === "" ? "（空）" : v) + "</span></div>";
                let h = '<div class="vp-snap-head">📄 ' + escapeHtml(title) + "</div>";
                if (isBranch) {
                    h += kv("所属角色", d.character_name) + kv("分支标题", d.title);
                    h += section("分支内容", '<pre class="vp-pre">' + escapeHtml(d.content || "") + "</pre>");
                } else if (isChapter) {
                    h += kv("所属合集", d.collection_name) + kv("章节标题", d.title);
                    h += section("章节内容", '<pre class="vp-pre">' + escapeHtml(d.content || "") + "</pre>");
                } else if (isChar) {
                    h += kv("角色名称", d.name) + kv("状态", STATUS_MAP[d.status] || d.status)
                        + kv("置顶", d.pinned ? "是" : "否");
                    h += section("简介", '<div class="vdiff-lines"><pre class="vp-pre">' + escapeHtml(d.intro || "") + "</pre></div>");
                    h += section("角色故事", '<pre class="vp-pre">' + escapeHtml(d.story || "") + "</pre>");
                    h += section("属性", (d.attrs || []).length
                        ? '<table class="attr-table">' + d.attrs.map(a =>
                            "<tr><th>" + escapeHtml(a.attr_key || "（未命名）") + "</th><td>"
                            + escapeHtml(a.attr_value || "—") + "</td></tr>").join("") + "</table>"
                        : '<span class="text-xs text-muted">无</span>');
                    h += section("标签", chips((d.tags || []).map(t => t.name)));
                    h += section("分组", chips((d.groups || []).map(g => g.name)));
                    h += section("图集（" + (d.images || []).length + " 张）",
                        (d.images || []).map(im =>
                            '<div class="vp-imgline">' + escapeHtml((im.path || "").split("/").pop())
                            + (im.caption ? ' <span class="text-muted">' + escapeHtml(im.caption) + "</span>" : "")
                            + "</div>").join("") || '<span class="text-xs text-muted">无</span>');
                } else {
                    h += kv("标题", d.title) + kv("置顶", d.pinned ? "是" : "否");
                    h += section("正文", '<pre class="vp-pre">' + escapeHtml(d.content || "") + "</pre>");
                    h += section("配图（" + (d.images || []).length + " 张）",
                        (d.images || []).map(p =>
                            '<div class="vp-imgline">' + escapeHtml(String(p).split("/").pop()) + "</div>").join("")
                        || '<span class="text-xs text-muted">无</span>');
                }
                return '<div class="vp-snap">' + h + "</div>";
            }

            function section(name, body) {
                return '<div class="vp-sec"><div class="vp-sec-t">' + name + "</div>" + body + "</div>";
            }
            function chips(names) {
                if (!names.length) return '<span class="text-xs text-muted">无</span>';
                return names.map(n => '<span class="chip chip-static">' + escapeHtml(n) + "</span>").join(" ");
            }

            /* ---- 差异渲染 ---- */
            function renderDiff(va, vb) {
                const A = va.data, B = vb.data;
                let h = '<div class="vdiff-head">⇄ 版本对比：<b>v' + va.version_no + "</b>（" + escapeHtml(va.created_at)
                    + "）→ <b>v" + vb.version_no + "</b>（" + escapeHtml(vb.created_at) + "）</div>"
                    + '<div class="text-xs text-muted" style="margin:4px 0 10px;">红色 <b>－</b> 表示 A 版有而 B 版没有；绿色 <b>＋</b> 表示 B 版新增或修改后的内容。</div>';

                function fieldDiff(title, a, b) {
                    const same = (a || "") === (b || "");
                    return '<div class="vp-sec"><div class="vp-sec-t">' + title
                        + (same ? ' <span class="vdiff-badge same">一致</span>' : '<span class="vdiff-badge chg">有差异</span>')
                        + "</div>" + _diffLinesHtml(_lineDiff(a, b)) + "</div>";
                }
                function scalarDiff(title, a, b) {
                    const same = String(a == null ? "" : a) === String(b == null ? "" : b);
                    return '<div class="vp-sec"><div class="vp-sec-t">' + title
                        + (same ? ' <span class="vdiff-badge same">一致</span>' : '<span class="vdiff-badge chg">有差异</span>') + "</div>"
                        + (same ? '<div class="vdiff-same text-xs text-muted">两版相同：' + escapeHtml(String(a || "（空）")) + "</div>"
                            : '<div class="vdiff-lines">'
                            + '<div class="vdiff-line vdiff-del"><span>－</span><code>' + escapeHtml(a == null ? "（空）" : a) + "</code></div>"
                            + '<div class="vdiff-line vdiff-add"><span>＋</span><code>' + escapeHtml(b == null ? "（空）" : b) + "</code></div></div>")
                        + "</div>";
                }

                if (isBranch) {
                    h += scalarDiff("分支标题", A.title, B.title);
                    h += fieldDiff("分支内容", A.content, B.content);
                } else if (isChar) {
                    h += scalarDiff("角色名称", A.name, B.name);
                    h += scalarDiff("状态", STATUS_MAP[A.status] || A.status, STATUS_MAP[B.status] || B.status);
                    h += fieldDiff("简介", A.intro, B.intro);
                    h += fieldDiff("角色故事", A.story, B.story);
                    // 属性：按键名对齐比较
                    const am = {}, bm = {};
                    (A.attrs || []).forEach(x => { am[x.attr_key || ""] = x.attr_value || ""; });
                    (B.attrs || []).forEach(x => { bm[x.attr_key || ""] = x.attr_value || ""; });
                    const keys = [...new Set([...Object.keys(am), ...Object.keys(bm)])];
                    const lines = [];
                    keys.forEach(k => {
                        if (!(k in am)) lines.push({ t: "add", text: k + "：" + bm[k] });
                        else if (!(k in bm)) lines.push({ t: "del", text: k + "：" + am[k] });
                        else if (am[k] !== bm[k]) {
                            lines.push({ t: "del", text: k + "：" + am[k] });
                            lines.push({ t: "add", text: k + "：" + bm[k] });
                        }
                    });
                    h += '<div class="vp-sec"><div class="vp-sec-t">档案属性'
                        + (lines.length ? ' <span class="vdiff-badge chg">有差异</span>' : ' <span class="vdiff-badge same">一致</span>')
                        + "</div>" + _diffLinesHtml(lines) + "</div>";
                    h += '<div class="vp-sec"><div class="vp-sec-t">标签</div>'
                        + _setDiffHtml((A.tags || []).map(t => t.name), (B.tags || []).map(t => t.name), x => x) + "</div>";
                    h += '<div class="vp-sec"><div class="vp-sec-t">分组</div>'
                        + _setDiffHtml((A.groups || []).map(g => g.name), (B.groups || []).map(g => g.name), x => x) + "</div>";
                    h += '<div class="vp-sec"><div class="vp-sec-t">图集图片</div>'
                        + _setDiffHtml((A.images || []).map(im => (im.path || "").split("/").pop()
                            + (im.caption ? "（" + im.caption + "）" : "")),
                            (B.images || []).map(im => (im.path || "").split("/").pop()
                            + (im.caption ? "（" + im.caption + "）" : "")), x => x) + "</div>";
                    h += scalarDiff("封面", A.cover || "", B.cover || "");
                } else {
                    h += scalarDiff("标题", A.title, B.title);
                    h += fieldDiff("正文", A.content, B.content);
                    h += '<div class="vp-sec"><div class="vp-sec-t">配图</div>'
                        + _setDiffHtml((A.images || []).map(p => String(p).split("/").pop()),
                            (B.images || []).map(p => String(p).split("/").pop()), x => x) + "</div>";
                }
                return '<div class="vp-snap">' + h + "</div>";
            }

            reload();
        },
    });
};

/* ====================================================================
   富文本增强辅助（自定义颜色 / 字号）
   --------------------------------------------------------------------
   window.richWrap    —— 可撤销的选区包裹（颜色 / 字号标记，保留 Ctrl+Z）
   window.richStrip   —— 清除选区内的颜色 / 字号标记
   window.fmtPopover  —— 颜色 / 字号选择面板（fixed 定位，风格对齐 .group-pop）
   供角色故事分支编辑器（app.js）与合集章节编辑器（collections.js）复用。
   ==================================================================== */

/** 常用色板（swatch） */
window.RICH_COLORS = [
    "#000000", "#595959", "#8c5a2b", "#c0392b", "#e67e22",
    "#d9a13f", "#3d8b5e", "#2f6f8f", "#6c4fa1", "#c96a4e",
    "#0e8f8f", "#ffffff",
];
/** 字号档位（px）：「默认」= 不插入标记，沿用系统基准 14.5px */
window.RICH_SIZES = [
    { label: "小", px: 12 },
    { label: "默认", px: 14.5 },
    { label: "中", px: 17 },
    { label: "大", px: 20 },
    { label: "超大", px: 24 },
];

let _fmtPop = null;       // 当前打开的颜色/字号面板
let _fmtCleanup = null;   // 当前面板的清理函数

/**
 * 可撤销的选区包裹（用于颜色 / 字号标记）
 * 优先 document.execCommand("insertText") 保留原生 Ctrl+Z 撤销栈，失败回退 setRangeText；
 * 完成后在 textarea 上派发 input 事件（编辑器监听该事件 → 脏标记 / 自动草稿）。
 * 无选区时插入 open + 占位文字 + close，并选中占位文字。
 */
window.richWrap = function (ta, open, close, placeholder) {
    if (!ta) return;
    ta.focus();
    const s = ta.selectionStart, e = ta.selectionEnd;
    const sel = ta.value.slice(s, e);
    const ph = placeholder || "文字";
    const ins = open + (sel || ph) + close;
    let ok = false;
    try { ok = document.execCommand("insertText", false, ins); } catch (_) { ok = false; }
    if (!ok) {
        ta.setRangeText(ins, s, e, "end");
        ta.selectionStart = s;
        ta.selectionEnd = s + ins.length;
    } else if (!sel) {
        const st = s + open.length;   // execCommand 已插入，选中占位文字
        ta.selectionStart = st;
        ta.selectionEnd = st + ph.length;
    }
    ta.focus();
    ta.dispatchEvent(new Event("input", { bubbles: true }));
};

/** 清除选区内的颜色(tag="c") / 字号(tag="s")标记（可撤销） */
window.richStrip = function (ta, tag) {
    if (!ta) return;
    ta.focus();
    const s = ta.selectionStart, e = ta.selectionEnd;
    let sel = ta.value.slice(s, e);
    if (tag === "c") {
        sel = sel.replace(/\[c=[^\]]*\]|\[\/c\]/g, "");
    } else if (tag === "s") {
        sel = sel.replace(/\[s=[^\]]*\]|\[\/s\]/g, "");
    } else {
        sel = sel.replace(/\[(?:c|s)=[^\]]*\]|\[\/(?:c|s)\]/g, "");
    }
    let ok = false;
    try { ok = document.execCommand("insertText", false, sel); } catch (_) { ok = false; }
    if (!ok) ta.setRangeText(sel, s, e, "end");
    ta.focus();
    ta.dispatchEvent(new Event("input", { bubbles: true }));
};

/* ---- 格式清除面板（可勾选格式类型 + 选区/全文双模式） ----
   · 统一清除模式：勾选一项或多项格式（粗体/斜体/剧透/颜色/字号）→「全文」批量移除；
   · 单独清除模式：在编辑器中选中文字后勾选一项或多项 →「仅选区」精准移除（保留撤销栈）；
   · 标记白名单只覆盖五类格式标记（含 [c=#..] [s=Npx] 带值形式），
     绝不触碰 [img] 插图与 [[条目]] 双链。世界观条目 / 合集章节 / 故事分支编辑器共用。 */
window.FMT_CLEAR_RES = {
    b: /\[\/?b\]/g,
    i: /\[\/?i\]/g,
    spoiler: /\[\/?spoiler\]/g,
    c: /\[c=[^\]]*\]|\[\/c\]/g,
    s: /\[s=[^\]]*\]|\[\/s\]/g,
};
const FMT_CLEAR_LABELS = { b: "粗体", i: "斜体", spoiler: "剧透", c: "颜色", s: "字号" };

window.fmtClearPopover = function (btn, ta) {
    if (!btn || !ta) return;
    if (_fmtCleanup) { _fmtCleanup(); _fmtCleanup = null; _fmtPop = null; }

    const pop = document.createElement("div");
    pop.className = "fmt-pop fmt-clear-pop";
    pop._btn = btn;
    // 打开面板时捕获选区（工具条按钮 mousedown 已 preventDefault，选区完好）
    const _sel = { s: ta.selectionStart, e: ta.selectionEnd };
    const hasSel = _sel.e > _sel.s;
    const opts = Object.keys(window.FMT_CLEAR_RES).map(k =>
        '<label class="fmt-clear-opt"><input type="checkbox" value="' + k + '" checked>' +
        escapeHtml(FMT_CLEAR_LABELS[k]) + "</label>").join("");
    pop.innerHTML =
        '<div class="fmt-pop-head">清除格式</div>' +
        '<div class="fmt-clear-opts">' + opts + "</div>" +
        '<div class="fmt-clear-range">' +
            '<label class="fmt-clear-r"><input type="radio" name="fclr-range" value="sel"' +
            (hasSel ? " checked" : " disabled") + '>仅选区' + (hasSel ? "" : "（当前无选区）") + "</label>" +
            '<label class="fmt-clear-r"><input type="radio" name="fclr-range" value="all"' +
            (hasSel ? "" : " checked") + ">全文</label>" +
        "</div>" +
        '<button type="button" class="fmt-clear-go">清除所选格式</button>';

    $(".fmt-clear-go", pop).addEventListener("click", () => {
        const kinds = $$("input[type=checkbox]:checked", pop).map(x => x.value);
        if (!kinds.length) { toast("请至少勾选一种要清除的格式", "warn"); return; }
        const rangeRadio = $('input[name="fclr-range"]:checked', pop);
        const range = rangeRadio ? rangeRadio.value : "all";
        let removed = 0;
        ta.focus();
        if (range === "sel") {
            // 单独清除：仅处理选区片段；execCommand 保留 Ctrl+Z 撤销栈，失败回退 setRangeText
            try { ta.setSelectionRange(_sel.s, _sel.e); } catch (_) { /* 忽略 */ }
            let seg = ta.value.slice(_sel.s, _sel.e);
            kinds.forEach(k => {
                seg = seg.replace(window.FMT_CLEAR_RES[k], (m) => { removed++; return ""; });
            });
            let ok = false;
            try { ok = document.execCommand("insertText", false, seg); } catch (_) { ok = false; }
            if (!ok) ta.setRangeText(seg, _sel.s, _sel.e, "end");
        } else {
            // 统一清除：全文批量移除勾选的格式标记
            let v = ta.value;
            kinds.forEach(k => {
                v = v.replace(window.FMT_CLEAR_RES[k], (m) => { removed++; return ""; });
            });
            ta.value = v;
        }
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        close();
        toast(removed
            ? "已清除 " + removed + " 处格式标记（" + (range === "sel" ? "选区" : "全文") + "）"
            : "所选范围内没有可清除的格式标记", removed ? "ok" : "info");
    });

    // 定位到按钮下方（越界时自动翻转 / 收缩，与 fmtPopover 同款）
    document.body.appendChild(pop);
    const br = btn.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    let left = br.left;
    if (left + pr.width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - pr.width - 8);
    let top = br.bottom + 6;
    if (top + pr.height > window.innerHeight - 8) top = Math.max(8, br.top - pr.height - 6);
    pop.style.left = left + "px";
    pop.style.top = top + "px";

    const onDown = (ev) => {
        if (!pop.contains(ev.target) && ev.target !== btn) close();
    };
    const close = () => {
        if (pop.parentNode) pop.remove();
        document.removeEventListener("mousedown", onDown);
        if (_fmtPop === pop) { _fmtPop = null; _fmtCleanup = null; }
    };
    document.addEventListener("mousedown", onDown);
    _fmtPop = pop;
    _fmtCleanup = close;
};

/**
 * 颜色 / 字号选择面板（在工具条按钮旁弹出，参照 .group-pop 关闭模式）
 * @param {HTMLElement} btn  工具条按钮
 * @param {HTMLTextAreaElement} ta 目标 textarea
 * @param {"color"|"size"} kind 面板类型
 */
window.fmtPopover = function (btn, ta, kind) {
    if (!btn || !ta) return;
    // 已打开同按钮面板则关闭；先清理上一个面板
    if (_fmtCleanup) { _fmtCleanup(); _fmtCleanup = null; _fmtPop = null; }

    const pop = document.createElement("div");
    pop.className = "fmt-pop";
    pop._btn = btn;

    // 记录打开面板时的选区（工具条按钮 mousedown 已 preventDefault，选区完好；
    // 点击面板内色块 / 档位会令 textarea 失焦并清空选区，故应用前恢复）
    const _sel = { s: ta.selectionStart, e: ta.selectionEnd };
    const applyWrap = (open, close, ph) => {
        ta.focus();
        try { ta.setSelectionRange(_sel.s, _sel.e); } catch (_) { /* 忽略 */ }
        window.richWrap(ta, open, close, ph);
    };
    const applyStrip = (tag) => {
        ta.focus();
        try { ta.setSelectionRange(_sel.s, _sel.e); } catch (_) { /* 忽略 */ }
        window.richStrip(ta, tag);
    };

    if (kind === "color") {
        const swatches = window.RICH_COLORS.map(c =>
            '<button type="button" class="fmt-swatch" data-c="' + c + '" style="background:' + c + ';' +
            (c === "#ffffff" ? "border:1px solid var(--line-d);" : "") + '" title="' + c + '"></button>').join("");
        pop.innerHTML =
            '<div class="fmt-pop-head">字体颜色</div>' +
            '<div class="fmt-swatches">' + swatches + "</div>" +
            '<div class="fmt-custom-row">' +
                '<input type="color" class="fmt-custom" value="#c0392b" title="自定义颜色">' +
                '<button type="button" class="fmt-strip" title="移除选中文字的颜色标记">取消颜色</button>' +
            "</div>";
        pop.addEventListener("click", (e) => {
            const sw = e.target.closest(".fmt-swatch");
            const strip = e.target.closest(".fmt-strip");
            if (sw) applyWrap("[c=" + sw.dataset.c + "]", "[/c]", "颜色文字");
            else if (strip) applyStrip("c");
        });
        const custom = $(".fmt-custom", pop);
        if (custom) custom.addEventListener("change", () => {
            applyWrap("[c=" + custom.value + "]", "[/c]", "颜色文字");
        });
    } else {
        const rows = window.RICH_SIZES.map(z =>
            '<button type="button" class="fmt-size-row" data-px="' + z.px + '" style="font-size:' + z.px + 'px">' +
            escapeHtml(z.label) + ' <span class="text-muted">' + z.px + "px</span></button>").join("");
        pop.innerHTML =
            '<div class="fmt-pop-head">字号大小</div>' +
            rows +
            '<button type="button" class="fmt-strip" title="移除选中文字的字号标记">恢复默认字号</button>';
        pop.addEventListener("click", (e) => {
            const row = e.target.closest(".fmt-size-row");
            const strip = e.target.closest(".fmt-strip");
            if (row) applyWrap("[s=" + row.dataset.px + "]", "[/s]", "文字");
            else if (strip) applyStrip("s");
        });
    }

    // 定位到按钮下方（越界时自动翻转 / 收缩）
    document.body.appendChild(pop);
    const br = btn.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    let left = br.left;
    if (left + pr.width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - pr.width - 8);
    let top = br.bottom + 6;
    if (top + pr.height > window.innerHeight - 8) top = Math.max(8, br.top - pr.height - 6);
    pop.style.left = left + "px";
    pop.style.top = top + "px";

    // 外部点击关闭（面板与按钮内的点击不关闭）
    const onDown = (ev) => {
        if (!pop.contains(ev.target) && ev.target !== btn) close();
    };
    const close = () => {
        if (pop.parentNode) pop.remove();
        document.removeEventListener("mousedown", onDown);
        if (_fmtPop === pop) { _fmtPop = null; _fmtCleanup = null; }
    };
    document.addEventListener("mousedown", onDown);
    _fmtPop = pop;
    _fmtCleanup = close;
};

/* ====================================================================
   全局命令面板（C-O2 · Ctrl+K / Cmd+K）
   --------------------------------------------------------------------
   统一搜索：角色 / 世界观条目 / 合集 / 章节（GET /api/search 一次聚合）；
   ↑↓ 导航、Enter 跳转、Esc 关闭；空查询显示最近搜索与快捷动作；
   最近 5 条搜索词存 localStorage（oc_ksearch_recent）。
   ==================================================================== */
(() => {
    const RECENT_KEY = "oc_ksearch_recent";
    let mask = null, items = [], active = -1, timer = null, curMode = "";

    const recents = () => {
        try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); }
        catch (_) { return []; }
    };
    const pushRecent = (q) => {
        if (!q) return;
        const list = recents().filter(x => x !== q);
        list.unshift(q);
        try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 5))); } catch (_) { /* 忽略 */ }
    };

    const GROUPS = [
        ["characters", "👤 角色"],
        ["worlds", "🌐 世界观"],
        ["collections", "📚 合集"],
        ["chapters", "📄 章节"],
    ];
    const goOf = (g, it) =>
        g === "characters" ? "/?open=" + it.id
        : g === "worlds" ? "/world?open=" + it.id
        : g === "collections" ? "/collections/" + it.id
        : "/collections/" + it.collection_id + "#ch" + it.id;

    function close() {
        if (!mask) return;
        mask.remove(); mask = null; items = []; active = -1;
        document.removeEventListener("keydown", onKey, true);
    }
    function onKey(e) {
        if (e.key === "Escape") { e.preventDefault(); close(); return; }
        if (!items.length) return;
        if (e.key === "ArrowDown") { e.preventDefault(); setActive(active + 1); }
        else if (e.key === "ArrowUp") { e.preventDefault(); setActive(active - 1); }
        else if (e.key === "Enter") { e.preventDefault(); if (items[active]) activate(active); }
    }
    function setActive(i) {
        if (!items.length) { active = -1; return; }
        active = (i + items.length) % items.length;
        $$(".ks-item", mask).forEach((el, idx) => el.classList.toggle("on", idx === active));
        const on = $$(".ks-item", mask)[active];
        if (on) on.scrollIntoView({ block: "nearest" });
    }
    function activate(i) {
        const it = items[i];
        if (!it) return;
        if (it.kind === "recent") {           // 最近搜索词：回填并搜索
            const q = it.q;
            close(); build();
            const inp = $(".ks-input", mask);
            inp.value = q;
            runSearch(q);
            return;
        }
        if (it.kind === "quick") { close(); location.href = it.go; return; }
        if (it.go) {
            if (curMode === "search") pushRecent(curQ);
            close();
            location.href = it.go;
        }
    }
    function renderEmpty() {
        items = [];
        const rec = recents();
        const quick = [
            { label: "＋ 新建角色档案", go: "/?new=1" },
            { label: "🕸 打开人物关系图", go: "/relations" },
            { label: "🏠 打开书房总览", go: "/dashboard" },
            { label: "📚 合集故事", go: "/collections" },
        ];
        $(".ks-results", mask).innerHTML =
            (rec.length ? '<div class="ks-group">最近搜索</div>' +
                rec.map(q => '<div class="ks-item" data-kind="recent" data-q="' + escapeHtml(q) + '">🕘 ' +
                    escapeHtml(q) + "</div>").join("") : "") +
            '<div class="ks-group">快捷动作</div>' +
            quick.map((q, i) => '<div class="ks-item" data-kind="quick" data-i="' + i + '">⚡ ' +
                q.label + "</div>").join("");
        curMode = "empty";
        $$(".ks-item", mask).forEach(el => {
            el.onclick = () => {
                if (el.dataset.kind === "recent") {
                    const q = el.dataset.q;
                    close(); build();
                    const inp = $(".ks-input", mask);
                    inp.value = q;
                    runSearch(q);
                } else {
                    close();
                    location.href = quick[+el.dataset.i].go;
                }
            };
        });
        active = -1;
    }
    function runSearch(q) {
        clearTimeout(timer);
        timer = setTimeout(async () => {
            if (!q.trim()) { renderEmpty(); return; }
            curMode = "search"; curQ = q.trim();
            try {
                const r = await api("/api/search?q=" + encodeURIComponent(curQ));
                items = []; let html = "";
                GROUPS.forEach(([key, label]) => {
                    const list = r[key] || [];
                    if (!list.length) return;
                    html += '<div class="ks-group">' + label + "</div>";
                    list.forEach(it => {
                        const idx = items.length;
                        const sub = key === "chapters"
                            ? escapeHtml((it.collection_name || "") + (it.snippet ? " · " + it.snippet : ""))
                            : (key === "worlds" ? escapeHtml(it.category || "") : escapeHtml(it.intro || ""));
                        html += '<div class="ks-item" data-i="' + idx + '">' +
                            '<span class="ks-label">' + escapeHtml(it.name || it.title || "未命名") + "</span>" +
                            (sub ? '<span class="ks-sub">' + sub + "</span>" : "") + "</div>";
                        items.push({ go: goOf(key, it), kind: "result" });
                    });
                });
                $(".ks-results", mask).innerHTML = html || '<div class="ks-empty">无匹配结果</div>';
                $$(".ks-item", mask).forEach(el => {
                    el.onclick = () => activate(+el.dataset.i);
                    el.onmouseenter = () => setActive(+el.dataset.i);
                });
                setActive(items.length ? 0 : -1);
            } catch (e) {
                $(".ks-results", mask).innerHTML = '<div class="ks-empty">' + escapeHtml(e.message) + "</div>";
            }
        }, 300);
    }
    let curQ = "";
    function build() {
        mask = document.createElement("div");
        mask.className = "ks-mask";
        mask.innerHTML =
            '<div class="ks-panel"><div class="ks-head">' +
                '<input class="ks-input" placeholder="搜索角色 / 世界观 / 合集 / 章节…" maxlength="60">' +
                '<span class="ks-hint">Esc 关闭 · ↑↓ 选择 · Enter 打开</span></div>' +
                '<div class="ks-results"></div></div>';
        document.body.appendChild(mask);
        mask.addEventListener("mousedown", (e) => { if (e.target === mask) close(); });
        const inp = $(".ks-input", mask);
        inp.addEventListener("input", () => runSearch(inp.value));
        renderEmpty();
        setTimeout(() => inp.focus(), 60);
        document.addEventListener("keydown", onKey, true);
    }
    function openPanel() { if (!mask) build(); }
    document.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
            e.preventDefault();
            openPanel();
        }
    });
    document.addEventListener("DOMContentLoaded", () => {
        const btn = $("#global-search-btn");
        if (btn) btn.onclick = openPanel;
    });
    window.openKSearch = openPanel;
})();