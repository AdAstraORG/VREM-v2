# Privacidad y ética

Una herramienta de alerta sísmica toca datos personales y situaciones de emergencia. VREM toma decisiones explícitas para reducir el daño y hacerlas verificables.

## Datos de reportes «¿lo sentiste?»

- **La ubicación precisa nunca se guarda.** Antes de almacenar o emitir un reporte, el servidor la reduce al centroide público del municipio correspondiente.
- Los campos permitidos están cerrados por esquema; un campo desconocido invalida el reporte en lugar de guardarse.
- El comentario tiene un límite de 280 caracteres y es opcional.
- Los reportes se agregan con mediana ponderada por decaimiento (vida media 1 h); un reporte extremo no desplaza la mediana.
- Un reporte es una observación ciudadana, **nunca** una alerta ni una fuente de magnitud.

## Nodos comunitarios

- La ingesta requiere consentimiento explícito (`node.consent.granted = true`) y un token bearer emitido por el operador del nodo.
- El servidor solo guarda el hash SHA-256 del token, nunca el token.
- La hora de llegada la fija el reloj del servidor; la hora declarada por el nodo se trata como una afirmación acotada y no confiable.
- El registro de nodos es un archivo de datos revisado por humanos; un nodo no puede promoverse a sí mismo a `trusted`.
- La trama no requiere datos personales; las coordenadas del sitio son las de la estación, declaradas por su operador.

## Seguridad operativa

- No hay secretos en el repositorio ni en la imagen Docker. Los flujos de CI usan `GITHUB_TOKEN` y secretos opcionales de firma de macOS.
- El contenedor corre como usuario sin privilegios y el compose aplica `no-new-privileges`.
- Las notas de release no se escriben a mano: se derivan de commits que pasaron un gate bilingüe.
- El código es AGPL-3.0; las atribuciones a TREM/ExpTech y a los datos de EarthScope/USGS se conservan.

## Comunicación de incertidumbre

- Las magnitudes de una sola estación llevan `uncalibrated: true` de forma incondicional.
- Las estimaciones de profundidad llevan `depth_assumed: true`.
- El back-azimut publica su solución opuesta y marca ambigüedad cuando la polarización es débil.
- Las predicciones de atenuación llevan su método, sus constantes y sus límites publicados (campo cercano sin calibrar, valle de Caracas sin término de sitio).
- El sistema **difiere ante las autoridades**: cuando FUNVISIS o Protección Civil publican una intensidad oficial, esa reemplaza la estimación del modelo.

## Qué no hace VREM

- No sustituye al Sistema de Alerta Temprana oficial ni a los servicios de emergencia.
- No garantiza aviso previo para todos los sismos: la zona ciega cerca del epicentro es real y se documenta.
- No vende ni comparte datos de ubicación precisa de usuarios.
- No presenta una detección de nodo como una alerta oficial.
