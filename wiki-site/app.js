(() => {
  const root = document.documentElement;
  const saved = localStorage.getItem("vrem-wiki-theme");
  const prefersLight = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches;
  root.dataset.theme = saved || (prefersLight ? "light" : "dark");

  const themeBtn = document.getElementById("themeBtn");
  themeBtn?.addEventListener("click", () => {
    root.dataset.theme = root.dataset.theme === "light" ? "dark" : "light";
    localStorage.setItem("vrem-wiki-theme", root.dataset.theme);
  });

  const body = document.body;
  const menuBtn = document.getElementById("menuBtn");
  menuBtn?.addEventListener("click", () => {
    const open = body.classList.toggle("nav-open");
    menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
  });
  document.addEventListener("click", (event) => {
    if (!body.classList.contains("nav-open")) return;
    const target = event.target;
    if (target instanceof Element && (target.closest(".sidebar") || target.closest("#menuBtn"))) return;
    body.classList.remove("nav-open");
    menuBtn?.setAttribute("aria-expanded", "false");
  });

  // Copy code buttons
  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const code = btn.closest(".code-block")?.querySelector("code")?.textContent || "";
      try {
        await navigator.clipboard.writeText(code);
        const old = btn.textContent;
        btn.textContent = "Copiado ✓";
        setTimeout(() => (btn.textContent = old), 1400);
      } catch {
        btn.textContent = "No permitido";
      }
    });
  });

  // Search over the embedded index (works from file:// and offline)
  const input = document.getElementById("searchInput");
  const results = document.getElementById("searchResults");
  const search = Array.isArray(window.__WIKI_SEARCH__) ? window.__WIKI_SEARCH__ : [];
  const normalise = (s) =>
    String(s)
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");

  function find(query) {
    const q = normalise(query).trim();
    if (!q) return [];
    const terms = q.split(/\s+/).filter(Boolean);
    const scored = [];
    for (const page of search) {
      const title = normalise(page.title);
      const desc = normalise(page.description || "");
      const text = normalise(page.text || "");
      const headings = (page.headings || []).map((h) => ({ ...h, norm: normalise(h.text) }));
      let score = 0;
      let matchedHeading = null;
      for (const term of terms) {
        if (title.includes(term)) score += 12;
        if (desc.includes(term)) score += 4;
        if (text.includes(term)) score += 2;
        for (const h of headings) {
          if (h.norm.includes(term)) {
            score += 5;
            if (!matchedHeading) matchedHeading = h;
          }
        }
      }
      if (score > 0) scored.push({ page, score, matchedHeading });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, 8);
  }

  function render(query) {
    if (!results) return;
    const hits = find(query);
    if (!String(query).trim()) {
      results.hidden = true;
      results.innerHTML = "";
      return;
    }
    if (!hits.length) {
      results.innerHTML = '<div class="search-empty">Sin resultados</div>';
      results.hidden = false;
      return;
    }
    results.innerHTML = hits
      .map(({ page, matchedHeading }) => {
        const suffix = matchedHeading ? `#${matchedHeading.id}` : "";
        const meta = matchedHeading ? `${page.group} · ${matchedHeading.text}` : page.group;
        return `<a href="${page.slug}.html${suffix}"><span class="res-title">${escapeHtml(page.title)}</span><span class="res-meta">${escapeHtml(meta)}</span></a>`;
      })
      .join("");
    results.hidden = false;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  input?.addEventListener("input", () => render(input.value));
  input?.addEventListener("focus", () => {
    if (input.value.trim()) render(input.value);
  });
  input?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      input.value = "";
      render("");
      input.blur();
    }
    if (event.key === "Enter") {
      const first = results?.querySelector("a");
      if (first) window.location.href = first.getAttribute("href");
    }
  });
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (results && target instanceof Node && !results.contains(target) && target !== input) {
      results.hidden = true;
    }
  });

  // Highlight active TOC entry while scrolling.
  const tocLinks = [...document.querySelectorAll(".toc a")];
  if (tocLinks.length && "IntersectionObserver" in window) {
    const map = new Map(tocLinks.map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const link = map.get(entry.target.id);
          if (!link) continue;
          tocLinks.forEach((a) => a.classList.remove("active"));
          link.classList.add("active");
        }
      },
      { rootMargin: "-80px 0px -70% 0px" },
    );
    document.querySelectorAll(".prose h2[id], .prose h3[id]").forEach((h) => observer.observe(h));
  }
})();
