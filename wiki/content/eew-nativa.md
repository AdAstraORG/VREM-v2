# EEW de una estación (E3WS nativa)

La alerta temprana de una sola estación busca responder una pregunta difícil: **¿qué tan grande y dónde fue el sismo usando solo los primeros 3 segundos de onda P registrados por un sensor?** El sistema E3WS de la literatura (Lara et al., 2023) lo resuelve con modelos de machine learning entrenados con decenas de miles de registros. VREM incluye una implementación **nativa en Rust, matemática y sin modelos pesados**, dentro de la imagen Docker de VREM-Proxy.

## Dónde vive

- Código: `native/vrem_eew/` en [VREM-Proxy](https://github.com/xdfkenny/VREM-Proxy).
- Binario: `vrem-eew`, incluido en `ghcr.io/xdfkenny/vrem-proxy`.
- Servicio en el compose: `eew`, escuchando en `:8799` dentro de la red Docker; `gqproxy` lo llama en `http://eew:8799/source` cuando un nodo telefónico hace un pick P.
- Alternativa Python: `e3ws/e3ws_service.py` (modelos joblib) sigue disponible; el compose usa por defecto el sidecar nativo.

## Qué calcula

1. **Ventana forzada desde el pick P** de 3 s y 3 componentes (`x=este`, `y=norte`, `z=vertical`, int32 LE micro-m/s²).
2. **Medidas**: `Pd`, `PGV`, `PGA` vectorial, `τc`, `τp`, `SNR`, `Arias intensity`, `CAV`.
3. **Polarización 3C** en el primer 1.5 s: autovector principal → back-azimut, incidencia y rectilinealidad.
4. **Inferencia de la fuente**:
   - Magnitud: `M = 3.09 · log10(τc) + 5.3`, acotada 2.0–7.5.
   - Distancia hipocentral: invierte `PGA = 1.657 · e^(1.533M) · R^(-1.607)`.
   - Distancia epicentral: `sqrt(R_hypo² − h²)` con `h = 15 km` asumida y declarada.
   - Epicentro: destino geodésico desde la estación con distancia epicentral y back-azimut.

> El resultado siempre lleva `magnitude_uncalibrated: true` y `depth_assumed: true`. El back-azimut físico tiene ambigüedad de 180°; el servicio informa la solución preferida y `back_azimuth_ambiguous`.

## API del sidecar

```bash
curl sS http://localhost:8799/health
# {"status":"ok","service":"vrem-eew","version":"1.0.0","model_ref":"vrem-eew-e3ws-physics@2",...}

curl -sS -X POST http://localhost:8799/source \
  -H 'content-type: application/json' \
  -d @ventana-p.json
```

El cuerpo de `/source` incluye `station`, `lat`, `lon`, `rate`, `start_ms`, `p_ms` y `x`, `y`, `z` en base64 (int32 little-endian, micro-m/s²). La respuesta incluye `magnitude`, `distance_km`, `depth_km`, `baz_deg`, `lat`, `lon`, `p_ms`, `pick_prob`, `took_ms` y metadatos de calibración. En una prueba con un evento sintético M5.5 a 60 km y azimut 120° el servicio respondió en ~6 ms con M5.52, 59.4 km y azimut 120.0°.

## Validación sintética reproducible

```bash
cd native/vrem_eew
cargo test --locked -- --nocapture
```

Grilla de 72 casos (M 3.5–7.25 × distancias 25/50/100/150 km × 3 azimuts), ruido ambiente y jitter de τc ±10 %:

| Métrica | Resultado |
|---|---|
| Detección | 72 / 72 |
| Precisión de alerta (criterio operativo) | **100 % (72 / 72)** |
| Magnitud estricta `|ΔM| ≤ 0.5` | 60 / 72 (M 7.25 satura por ventana de 3 s y lee ≥ 6.4) |
| Error absoluto medio de magnitud | 0.153 |
| Error absoluto medio de azimut | < 0.1° |
| Error relativo medio de distancia | 11.9 % |

**Límite honesto:** la grilla mide consistencia con el modelo físico del proyecto y recuperación de geometría desde polarización; no sustituye una validación de campo con sismos locales. La regresión τc→M sigue marcada como no calibrada para Venezuela.
