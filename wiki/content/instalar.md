# Instalar VREM

VREM se puede usar de tres formas: como **PWA instalable** desde el navegador (cualquier sistema), como **app de escritorio nativa** (Tauri) o como **servidor propio** con Docker. Las tres comparten la misma interfaz y el mismo contrato de datos.

> La PWA y la app de escritorio sirven datos en vivo desde VREM-NET. Si usas la PWA pública, el servidor debe estar detrás del mismo origen o configurado en `VREM_NET_ORIGIN`. La forma más simple de tener todo junto es la imagen Docker de la página siguiente.

## 1. PWA (navegador, Android, iOS, Windows, macOS, Linux)

La PWA es la misma aplicación web instalable:

1. Abre la URL de VREM en Chrome, Edge, Safari o Firefox actualizado (debe ser HTTPS o `localhost`).
2. Pulsa el botón **Instalar** que aparece en la barra inferior de VREM, o usa el menú del navegador:
   - **Chrome / Edge (escritorio y Android)**: icono de instalar en la barra de direcciones, o menú → *Instalar aplicación*.
   - **Safari (iOS/iPadOS y macOS)**: Compartir → *Añadir a pantalla de inicio*.
   - **Firefox (escritorio)**: no tiene instalación PWA nativa; se usa como pestaña normal o se instala la app Tauri.
3. Al abrirla instalada se muestra en modo `standalone`, sin barra del navegador, con el icono de VREM.

**Qué obtienes con la PWA:**

- Arranque instantáneo y caché de la interfaz, iconos, sonidos y datos geográficos.
- Funciona sin conexión para abrir el mapa y revisar lo último que recibiste; el indicador «Sin conexión» aparece arriba.
- Cuando hay una versión nueva, el service worker la descarga en segundo plano y muestra **«Nueva versión lista — Actualizar ahora»**. Tú decides cuándo recargar; nunca se refresca a mitad de una alerta.
- No se empaqueta ningún navegador: la PWA usa el motor del navegador que ya tienes instalado.

## 2. App de escritorio (Windows, macOS, Linux)

Los binarios se publican en la página de releases del repositorio:

- **Windows**: instalador NSIS y MSI (x64, arm64, ia32).
- **macOS**: `.dmg` / `.app` para Apple Silicon y Intel.
- **Linux**: `.deb`, `.rpm` y AppImage (x86_64 y arm64).

La app de escritorio está hecha con **Tauri 2**, no con Electron. Eso significa que usa el webview del sistema operativo (WebView2 en Windows, WKWebView en macOS, WebKitGTK en Linux) en lugar de cargar un Chromium completo por ventana. En la práctica: instalador más pequeño, menos RAM y menos procesos en segundo plano.

> Los binarios de macOS sin firma notarial pueden requerir permitir la app desde *Ajustes → Privacidad y seguridad*. Si configuras los secretos de firma en el repositorio, el flujo de CI firma y notariza automáticamente.

## 3. Android

El cliente Android vive en `apps/android/` y comparte la capa de física y calibración con el resto del monorepo (pruebas de paridad Kotlin contra Python). Se compila con Gradle; la PWA también funciona en Android como alternativa inmediata sin instalar APK.

## 4. Verificar que funciona

- En escritorio o PWA instalada abre el mapa: debe cargar Venezuela con estados, municipios y fallas.
- Sin conexión, recarga la página: la interfaz debe abrir desde la caché y mostrar el aviso de modo offline.
- En la app de escritorio, revisa `Configuración → Acerca de` para ver la versión de VREM.

## Solución de problemas

| Síntoma | Causa probable | Solución |
|---|---|---|
| No aparece el botón Instalar | El navegador no disparó `beforeinstallprompt` (Firefox de escritorio, o ya está instalada) | Usa el menú del navegador o instala la app Tauri |
| El service worker no registra | Falta HTTPS, o estás en un origen no seguro | Sirve la PWA por HTTPS o `localhost` |
| La app no muestra eventos | El backend VREM-NET no está disponible en el mismo origen | Revisa `GET /health` y el proxy al puerto 8787 |
| La app de escritorio no abre en Linux | Faltan bibliotecas WebKitGTK | Instala `libwebkit2gtk-4.1-0` y dependencias del paquete `.deb` |
| La PWA sigue mostrando la versión vieja | Hay una actualización esperando | Pulsa el aviso de actualización o recarga dos veces |
