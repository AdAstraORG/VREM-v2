# Wiki de VREM

Esta carpeta contiene la fuente editable de la wiki y el generador estático.
El resultado listo para subir a **Cloudflare Pages** está en `../wiki-site/`.

## Publicar como subdominio (no en `xdfke.me`)

1. Entra a Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Direct Upload**.
2. Sube todo el contenido de `wiki-site/` (no la carpeta `wiki/`).
3. Nombre del proyecto: por ejemplo `vrem-wiki`.
4. En **Custom domains**, agrega `vrem.xdfke.me` (subdominio). **No** agregues `xdfke.me`, que es tu portafolio.
   - Cloudflare crea el registro `CNAME` `wiki` → `vrem-wiki.pages.dev`; si lo haces manual, deja Proxy activado.
5. El sitio es 100 % estático: no necesita build en Cloudflare ni Functions.

## Editar contenido

- Páginas en Markdown: `wiki/content/*.md`.
- Navegación y metadatos: `wiki/content/site.json`.
- Estilos y comportamiento: `wiki/assets/style.css`, `wiki/assets/app.js`.
- Diseño/plantilla HTML: `wiki/build.mjs`.

Regenerar:

```bash
node wiki/build.mjs        # o: bun wiki/build.mjs
```

Esto borra y recrea `wiki-site/` con HTML, CSS, JS, buscador embebido, iconos, sitemap y `_headers` para Cloudflare Pages.

## Ver localmente

```bash
cd wiki-site && python3 -m http.server 8080
# abrir http://localhost:8080
```

La URL canónica configurada es `https://vrem.xdfke.me/` (en `site.json`). Si usas otro subdominio, cámbiala allí y vuelve a generar.
