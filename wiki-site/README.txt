VREM Wiki — carpeta lista para Cloudflare Pages
================================================

1. En Cloudflare Dashboard → Workers & Pages → Create → Pages → Direct Upload
   (o "Upload assets"), sube TODO el contenido de esta carpeta.
2. Nombre del proyecto: vrem-wiki (o el que prefieras).
3. En Custom domains agrega el SUBDOMINIO: wiki.xdfke.me
   (NO uses xdfke.me a secas: ese dominio es tu portafolio).
4. Cloudflare crea el registro DNS CNAME automáticamente. Si lo haces a mano:
   Tipo CNAME · Nombre: wiki · Destino: <tu-proyecto>.pages.dev · Proxy: activado.
5. Este sitio es 100% estático: no requiere build ni Functions.

El contenido se mantiene en wiki/content/*.md; para regenerar:
  node wiki/build.mjs
