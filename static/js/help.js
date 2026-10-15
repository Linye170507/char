/* ====================================================================
   help.js —— 帮助中心脚本（v2：分组折叠目录 + 功能卡片）
   --------------------------------------------------------------------
   职责：
     · 分组折叠目录：按 .help-sec[data-group] 生成分组树，点击展开/收起
     · 当前阅读章节高亮（scroll spy）+ 自动展开当前分组
     · 关键词搜索：章节过滤 + 命中分组自动展开 + 安全 DOM 高亮（TreeWalker）
     · 打印（打印前展开 FAQ / 清过滤）、新手向导、教程中心、剧透示例、FAQ 开关、Ctrl+F
   ==================================================================== */

"use strict";

(async () => {
    await window.commonReady;

    /* ---------------- 元素引用 ---------------- */
    const searchBox = $("#help-search");
    const countEl = $("#help-count");
    const tocList = $("#toc-list");
    const tocToggle = $("#toc-toggle");
    const emptyEl = $("#help-empty");
    const sections = $$(".help-sec");
    const secText = sections.map(sec => (sec.textContent || "").toLowerCase());

    /* ====================================================================
       一、目录构建：按 data-group 分组生成折叠树
    ==================================================================== */
    const groupWraps = {};      // group名 → .toc-group 元素
    function buildToc() {
        if (!tocList) return;
        const order = [];
        const byName = {};
        sections.forEach(sec => {
            const g = sec.getAttribute("data-group") || "其他";
            if (!byName[g]) { byName[g] = []; order.push({ name: g, secs: byName[g] }); }
            byName[g].push(sec);
        });
        order.forEach((g, gi) => {
            const wrap = document.createElement("div");
            wrap.className = "toc-group" + (gi === 0 ? " open" : "");
            wrap.dataset.group = g.name;
            const head = document.createElement("div");
            head.className = "toc-ghead";
            head.innerHTML = "<span>" + g.name + "</span><span class='arrow'>▶</span>";
            head.addEventListener("click", () => wrap.classList.toggle("open"));
            const box = document.createElement("div");
            box.className = "toc-gitems";
            g.secs.forEach(sec => {
                const a = document.createElement("a");
                a.setAttribute("href", "#" + sec.id);
                a.textContent = sec.getAttribute("data-sec-title")
                    || (sec.querySelector("h2") ? sec.querySelector("h2").textContent : sec.id);
                a.addEventListener("click", e => { e.preventDefault(); scrollToSection(sec); });
                box.appendChild(a);
            });
            wrap.appendChild(head);
            wrap.appendChild(box);
            tocList.appendChild(wrap);
            groupWraps[g.name] = wrap;
        });
    }

    /* ---------------- 平滑滚动（避开 sticky 顶栏） ---------------- */
    function scrollToSection(sec) {
        const top = sec.getBoundingClientRect().top + window.scrollY - 76;
        window.scrollTo({ top: top, behavior: "smooth" });
    }

    /* ---------------- Ctrl+K / Ctrl+F 聚焦帮助搜索（帮助页内覆盖全局搜索） ---------------- */
    document.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "k" || e.key.toLowerCase() === "f") && searchBox) {
            e.preventDefault();
            e.stopPropagation();
            searchBox.focus();
            searchBox.select();
        }
    }, true);

    /* ---------------- 目录整侧折叠 / 展开 ---------------- */
    if (tocToggle) {
        tocToggle.addEventListener("click", () => {
            const tocEl = $("#help-toc");
            const collapsed = tocEl.classList.toggle("collapsed");
            tocToggle.textContent = collapsed ? "展开" : "收起";
        });
    }

    /* ====================================================================
       二、当前阅读章节高亮 + 自动展开当前分组
    ==================================================================== */
    let ticking = false;
    function openGroup(gname) {
        if (gname && groupWraps[gname]) groupWraps[gname].classList.add("open");
    }
    function updateActiveToc() {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(() => {
            ticking = false;
            const pos = window.scrollY + 120;
            let current = sections[0];
            sections.forEach(sec => {
                const top = sec.getBoundingClientRect().top + window.scrollY;
                if (top <= pos) current = sec;
            });
            const links = tocList ? $$("a", tocList) : [];
            links.forEach(a => {
                a.classList.toggle("active", a.getAttribute("href") === "#" + current.id);
            });
            if (!searchBox || !searchBox.value.trim()) openGroup(current.getAttribute("data-group"));
        });
    }
    window.addEventListener("scroll", updateActiveToc, { passive: true });

    /* ====================================================================
       三、关键词搜索（防抖 + 章节过滤 + 命中分组展开 + 安全高亮）
    ==================================================================== */
    function clearMarks() {
        $$("mark", document).forEach(m => {
            const parent = m.parentNode;
            if (parent) {
                parent.replaceChild(document.createTextNode(m.textContent), m);
                parent.normalize();
            }
        });
    }
    function countOccurrences(text, q) {
        let n = 0, idx = text.indexOf(q);
        while (idx >= 0) { n++; idx = text.indexOf(q, idx + q.length); }
        return n;
    }
    function highlightText(root, q) {
        const lower = q.toLowerCase();
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const p = node.parentElement;
                if (!p || !node.nodeValue) return NodeFilter.FILTER_REJECT;
                if (p.closest("script, style, mark, input, textarea, select")) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        const nodes = [];
        let n;
        while ((n = walker.nextNode())) nodes.push(n);
        nodes.forEach(node => {
            const text = node.nodeValue;
            const lowerText = text.toLowerCase();
            let idx = lowerText.indexOf(lower);
            if (idx < 0) return;
            const frag = document.createDocumentFragment();
            let last = 0;
            while (idx >= 0) {
                if (idx > last) frag.appendChild(document.createTextNode(text.slice(last, idx)));
                const mk = document.createElement("mark");
                mk.textContent = text.slice(idx, idx + q.length);
                frag.appendChild(mk);
                last = idx + q.length;
                idx = lowerText.indexOf(lower, last);
            }
            if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
            node.parentNode.replaceChild(frag, node);
        });
    }
    function applySearch(raw) {
        const q = (raw || "").trim().toLowerCase();
        clearMarks();
        if (!q) {
            sections.forEach(sec => sec.classList.remove("hidden"));
            Object.values(groupWraps).forEach(w => w.classList.remove("hidden"));
            if (emptyEl) emptyEl.classList.add("hidden");
            if (countEl) countEl.textContent = "";
            return;
        }
        let hits = 0, shown = 0;
        const hitGroups = new Set();
        sections.forEach((sec, i) => {
            const ok = secText[i].indexOf(q) >= 0;
            sec.classList.toggle("hidden", !ok);
            if (ok) {
                shown++;
                hits += countOccurrences(secText[i], q);
                highlightText(sec, q);
                hitGroups.add(sec.getAttribute("data-group") || "其他");
            }
        });
        // 目录联动：命中分组展开并显示，未命中分组隐藏
        Object.entries(groupWraps).forEach(([name, wrap]) => {
            wrap.classList.toggle("hidden", shown > 0 && !hitGroups.has(name));
            if (hitGroups.has(name)) wrap.classList.add("open");
        });
        if (countEl) countEl.textContent = shown > 0 ? ("命中 " + hits + " 处") : "";
        if (emptyEl) emptyEl.classList.toggle("hidden", shown > 0);
    }
    let searchTimer = null;
    if (searchBox) {
        searchBox.addEventListener("input", () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => applySearch(searchBox.value), 200);
        });
    }

    /* ====================================================================
       四、打印（打印前展开 FAQ、清除过滤）
    ==================================================================== */
    const printBtn = $("#btn-print");
    if (printBtn) printBtn.addEventListener("click", () => { window.print(); });
    window.addEventListener("beforeprint", () => {
        $$("details.help-faq").forEach(d => { d.open = true; });
        if (searchBox) searchBox.value = "";
        applySearch("");
    });

    /* ====================================================================
       五、新手向导 / 全部教程
    ==================================================================== */
    const obBtn = $("#btn-onboarding");
    if (obBtn) {
        obBtn.addEventListener("click", () => {
            if (typeof window.openOnboarding === "function") window.openOnboarding();
            else toast("新手教程暂未就绪，请稍后再试", "warn");
        });
    }
    const gcBtn = $("#btn-guide-center");
    if (gcBtn) {
        gcBtn.addEventListener("click", () => {
            if (typeof window.openGuideCenter === "function") window.openGuideCenter();
            else toast("新手教程暂未就绪，请稍后再试", "warn");
        });
    }

    /* ====================================================================
       六、剧透可交互示例
    ==================================================================== */
    const demo = $("#spoiler-demo");
    if (demo) {
        const raw = demo.getAttribute("data-raw") || "";
        const safe = escapeHtml(raw);
        demo.setAttribute("data-src", safe);
        demo.innerHTML = renderRich(safe);
        applySpoilerState(demo);
    }

    /* ====================================================================
       七、FAQ 展开全部 / 收起全部
    ==================================================================== */
    const faqOpen = $("#faq-open");
    const faqClose = $("#faq-close");
    if (faqOpen) faqOpen.addEventListener("click", () => { $$("details.help-faq").forEach(d => { d.open = true; }); });
    if (faqClose) faqClose.addEventListener("click", () => { $$("details.help-faq").forEach(d => { d.open = false; }); });

    /* ====================================================================
       八、Ctrl+F 聚焦帮助页搜索框
    ==================================================================== */
    document.addEventListener("keydown", e => {
        if ((e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F")) {
            if (!searchBox) return;
            const ae = document.activeElement;
            if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" ||
                       ae.tagName === "SELECT" || ae.isContentEditable)) return;
            e.preventDefault();
            searchBox.focus();
            searchBox.select();
        }
    });

    /* ---------------- 初始化 ---------------- */
    buildToc();
    updateActiveToc();
})();
