#!/usr/bin/env node
/**
 * VREM Wiki static builder — zero dependencies.
 *
 *   node wiki/build.mjs          (or: bun wiki/build.mjs)
 *
 * Reads wiki/content/site.json + *.md, writes the ready-to-upload static site
 * into wiki-site/. Upload that folder to Cloudflare Pages and bind it to the
 * wiki subdomain (wiki.xdfke.me), never to the portfolio at xdfke.me.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const CONTENT = join(HERE, "content");
const OUT = join(ROOT, "wiki-site");
const SITE = JSON.parse(readFileSync(join(CONTENT, "site.json"), "utf8"));

const escapeHtml = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function slugify(text) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

function inline(text) {
  let out = escapeHtml(text);
  // inline code first, protect placeholders
  const codes = [];
  out = out.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(`<code class="inline">${c}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img alt="$1" src="$2" loading="lazy" />');
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
    const external = /^https?:\/\//.test(href);
    return `<a href="${href}"${external ? ' target="_blank" rel="noopener noreferrer"' : ""}>${label}</a>`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  out = out.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
  return out;
}

function renderMarkdown(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const html = [];
  const headings = [];
  let i = 0;
  let hCount = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }
    const fence = line.match(/^```(\w*)\s*$/);
    if (fence) {
      const lang = fence[1] || "text";
      const code = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) code.push(lines[i++]);
      i++;
      html.push(
        `<div class="code-block"><div class="code-head"><span>${escapeHtml(lang)}</span><button type="button" class="copy-btn" data-copy>Copiar</button></div><pre><code>${escapeHtml(code.join("\n"))}</code></pre></div>`,
      );
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].trim();
      const id = slugify(text) || `s${hCount++}`;
      if (level === 1 && headings.length === 0) {
        headings.push({ level: 1, text, id });
      } else if (level === 2 || level === 3) {
        headings.push({ level, text, id });
      }
      html.push(`<h${level} id="${id}">${inline(text)}</h${level}>`);
      i++;
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      html.push("<hr />");
      i++;
      continue;
    }
    if (line.startsWith("> ")) {
      const quote = [];
      while (i < lines.length && lines[i].startsWith("> ")) quote.push(lines[i++].slice(2));
      html.push(`<blockquote>${renderMarkdown(quote.join("\n"))}</blockquote>`);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*[-*]\s+/, ""))}</li>`);
        i++;
      }
      html.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
        i++;
      }
      html.push(`<ol>${items.join("")}</ol>`);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|/.test(lines[i + 1])) {
      const header = line.split("|").map((c) => c.trim()).filter(Boolean);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(lines[i].split("|").map((c) => c.trim()).filter((c, idx, arr) => !(idx === 0 && c === "") && !(idx === arr.length - 1 && c === "")));
        i++;
      }
      html.push(
        `<div class="table-wrap"><table><thead><tr>${header.map((h) => `<th>${inline(h)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
      continue;
    }
    // paragraph
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,4}\s|```|>\s|\s*[-*]\s|\s*\d+\.\s|---+)/.test(lines[i])
    ) {
      para.push(lines[i++].trim());
    }
    if (para.length) html.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return { html: html.join("\n"), headings };
}

function extractText(md) {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*`|_\-\[\]()!]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2500);
}

const pages = SITE.pages.map((p) => {
  const md = readFileSync(join(CONTENT, p.file), "utf8");
  const { html, headings } = renderMarkdown(md);
  const title = headings[0]?.text || p.title;
  return { ...p, md, html, headings, title, text: extractText(md) };
});

const bySlug = new Map(pages.map((p) => [p.slug, p]));
const groups = [...new Set(pages.map((p) => p.group))];

function sidebar(currentSlug) {
  return groups
    .map((group) => {
      const links = pages
        .filter((p) => p.group === group)
        .map((p) => {
          const active = p.slug === currentSlug ? ' class="active" aria-current="page"' : "";
          return `<li><a href="${p.slug}.html"${active}>${escapeHtml(p.navTitle || p.title)}</a></li>`;
        })
        .join("");
      return `<section class="nav-group"><h2>${escapeHtml(group)}</h2><ul>${links}</ul></section>`;
    })
    .join("");
}

function layout(page, body, toc) {
  const title = !page
    ? `${SITE.name} · ${SITE.tagline}`
    : page.title === SITE.name
      ? `${SITE.name} · ${SITE.tagline}`
      : `${page.title} · ${SITE.name}`;
  const description = page?.description || SITE.description;
  const canonical = `${SITE.url}${page && page.slug !== "index" ? page.slug + ".html" : ""}`;
  return `<!doctype html>
<html lang="${SITE.lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <meta name="theme-color" content="#0b1220" />
  <link rel="canonical" href="${canonical}" />
  <link rel="icon" href="assets/icon-192.png" type="image/png" />
  <link rel="stylesheet" href="style.css" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:type" content="website" />
</head>
<body>
  <a class="skip-link" href="#content">Saltar al contenido</a>
  <header class="topbar">
    <button type="button" class="menu-btn" id="menuBtn" aria-label="Abrir navegación" aria-expanded="false">☰</button>
    <a class="brand" href="index.html">
      <img src="assets/icon-192.png" alt="" width="30" height="30" />
      <span><strong>VREM</strong> <small>Wiki</small></span>
    </a>
    <div class="search-wrap">
      <input id="searchInput" type="search" placeholder="Buscar en la wiki…" autocomplete="off" aria-label="Buscar" />
      <div id="searchResults" class="search-results" hidden></div>
    </div>
    <nav class="top-links" aria-label="Enlaces">
      <a href="https://github.com/xdfkenny/VREM-v2" target="_blank" rel="noopener">GitHub</a>
      <button type="button" id="themeBtn" class="icon-btn" aria-label="Cambiar tema" title="Cambiar tema">◐</button>
    </nav>
  </header>
  <div class="shell">
    <aside class="sidebar" id="sidebar">
      <div class="sidebar-brand">
        <img src="assets/icon-192.png" alt="" width="42" height="42" />
        <div><strong>VREM Wiki</strong><span>${escapeHtml(SITE.tagline)}</span></div>
      </div>
      <nav aria-label="Principal">${sidebar(page?.slug)}</nav>
      <div class="sidebar-foot">
        <a href="${escapeHtml(SITE.repo)}" target="_blank" rel="noopener">Editar / reportar en GitHub</a>
        <span>AGPL-3.0 · wiki.xdfke.me</span>
      </div>
    </aside>
    <main class="main" id="content">
      <article class="prose">${body}</article>
      ${toc}
      <footer class="page-foot">
        <span>VREM — Venezuela Real-time Earthquake Monitoring.</span>
        <span>Información referencial; sigue siempre las indicaciones de FUNVISIS y Protección Civil.</span>
      </footer>
    </main>
  </div>
  <script src="search.js"></script>
  <script src="app.js"></script>
</body>
</html>`;
}

function tocFor(headings) {
  const items = headings.filter((h) => h.level === 2 || h.level === 3);
  if (items.length < 3) return "";
  return `<aside class="toc" aria-label="En esta página"><strong>En esta página</strong><ul>${items
    .map((h) => `<li class="lvl-${h.level}"><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`)
    .join("")}</ul></aside>`;
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "assets"), { recursive: true });

for (const page of pages) {
  const toc = tocFor(page.headings);
  writeFileSync(join(OUT, `${page.slug}.html`), layout(page, page.html, toc), "utf8");
}
// Root index = home page content (same file serves "/").
const home = bySlug.get("index") || pages[0];
writeFileSync(join(OUT, "index.html"), layout(home, home.html, tocFor(home.headings)), "utf8");
writeFileSync(join(OUT, "404.html"), layout(bySlug.get("index") || home, `<h1>404 — Página no encontrada</h1><p>La página que buscas no existe. Vuelve al <a href="index.html">inicio de la wiki</a> o usa el buscador.</p>`, ""), "utf8");

const search = pages.map((p) => ({
  title: p.title,
  slug: p.slug,
  group: p.group,
  headings: p.headings
    .filter((h) => h.level > 1)
    .map((h) => ({ id: h.id, text: h.text }))
    .slice(0, 20),
  text: p.text,
  description: p.description || "",
}));
writeFileSync(join(OUT, "search.js"), `window.__WIKI_SEARCH__ = ${JSON.stringify(search)};\n`, "utf8");
writeFileSync(join(OUT, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${SITE.url}sitemap.xml\n`, "utf8");
writeFileSync(
  join(OUT, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages
    .map((p) => `  <url><loc>${SITE.url}${p.slug === "index" ? "" : p.slug + ".html"}</loc></url>`)
    .join("\n")}\n</urlset>\n`,
  "utf8",
);
writeFileSync(
  join(OUT, "_headers"),
  `/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: SAMEORIGIN\n  Permissions-Policy: geolocation=(), microphone=(), camera=()\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n/style.css\n  Cache-Control: public, max-age=300\n/app.js\n  Cache-Control: public, max-age=300\n/search.js\n  Cache-Control: public, max-age=300\n`,
  "utf8",
);
writeFileSync(
  join(OUT, "README.txt"),
  `VREM Wiki — carpeta lista para Cloudflare Pages\n================================================\n\n1. En Cloudflare Dashboard → Workers & Pages → Create → Pages → Direct Upload\n   (o "Upload assets"), sube TODO el contenido de esta carpeta.\n2. Nombre del proyecto: vrem-wiki (o el que prefieras).\n3. En Custom domains agrega el SUBDOMINIO: wiki.xdfke.me\n   (NO uses xdfke.me a secas: ese dominio es tu portafolio).\n4. Cloudflare crea el registro DNS CNAME automáticamente. Si lo haces a mano:\n   Tipo CNAME · Nombre: wiki · Destino: <tu-proyecto>.pages.dev · Proxy: activado.\n5. Este sitio es 100% estático: no requiere build ni Functions.\n\nEl contenido se mantiene en wiki/content/*.md; para regenerar:\n  node wiki/build.mjs\n`,
  "utf8",
);

// Static assets (CSS/JS are authored below as templates; icon copied from app).
const iconSrc = join(ROOT, "apps/pc/packages/core/static/icons/icon-192.png");
const iconDst = join(OUT, "assets/icon-192.png");
if (existsSync(iconSrc)) copyFileSync(iconSrc, iconDst);
if (existsSync(join(CONTENT, "logo-512.png"))) copyFileSync(join(CONTENT, "logo-512.png"), join(OUT, "assets/logo-512.png"));

writeFileSync(join(OUT, "style.css"), readFileSync(join(HERE, "assets", "style.css"), "utf8"), "utf8");
writeFileSync(join(OUT, "app.js"), readFileSync(join(HERE, "assets", "app.js"), "utf8"), "utf8");

console.log(`wiki-site/ built: ${pages.length} pages, ${pages.reduce((n, p) => n + p.headings.length, 0)} headings`);
