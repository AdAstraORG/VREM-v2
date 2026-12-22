# Física y atenuación

La física de VREM vive en `physics/` como dos gemelos sin dependencias: TypeScript (`shaking.ts`, `countdown.ts`, `mmi.ts`) y Rust (`seismology.rs`). Ambos están pinneados contra los mismos corpus y valores dorados para que el mapa, el conteo regresivo y el servidor nunca den respuestas distintas para el mismo sismo.

## Modelo de movimiento del suelo

La intensidad en un punto se estima en dos ramas:

1. **Rama PGA** (atenuación tipo Wu et al.):

```text
PGA(gal) = 1.657 · e^(1.533 · M) · r_hypo^(-1.607)
shindo   = 2 · log10(PGA) + 0.7
```

2. **Rama PGV** cuando `shindo ≥ 4.5`, porque una sola ley de potencia subestima la sacudida fuerte. Usa la cadena de Si & Midorikawa (1999) con corrección de sitio ×1.31 y conversión de intensidad:

```text
I = 2.68 + 1.72 · log10(PGV)
```

`r_hypo` es la distancia hipocentral en km. La distancia equivalente resta la mitad de la longitud de falla estimada (`log10 L = 0.5M − 1.85`), con piso de 3 km.

## Calibración regional para Venezuela

La ola 3 de calibración ajustó la rama PGV contra **32 pares observados (M, R, PGV)** de las estaciones IU.SDV y CU.GRGR (18 eventos, archivo EarthScope). El resultado: la cadena original sobreestima el PGV venezolano en **0.523 dex**, es decir ×0.300.

Ese factor se aplica en el dominio ajustado:

- **r ≥ 72 km**: factor completo `10^(-0.523041)`.
- **30 km < r < 72 km**: transición logarítmica (taper) entre el factor y 1.
- **r ≤ 30 km**: se deja la relación publicada (sin datos venezolanos que constriñan el campo cercano).

El holdout reservado (Carúpano 2018) queda con residuos de +0.048 dex en CU.GRGR y −0.022 dex en IU.SDV; 17 pruebas de dejar-un-evento-fuera no invierten el veredicto. Los detalles completos están en `docs/calibration-results.md`.

## Escala de intensidad

- `shindo` es el índice instrumental JMA que produce el modelo.
- `mmi.ts` traduce a **Mercalli Modificada (MMI)**, la escala que se usa en Venezuela. La tabla MMI es monótona y aproximada: no existe una conversión exacta publicada entre escalas ordinales.
- `MMI_LEVEL` va de 0 (no sentido) a 12; la app muestra numerales romanos y descripciones en español.
- Cuando FUNVISIS o Protección Civil publican una intensidad oficial, esa **sustituye** a la estimación; nunca se promedia con ella.

## Incertidumbres y zonas ciegas

El modelo no está calibrado para el campo cercano ni para el término de sitio del valle de Caracas (no hay grilla pública de Vs30 ni red fuerte local). El documento `docs/blind-zones.md` publica los números honestos con el método usado:

- Un evento tipo cuenca de Caracas con el único nodo cercano deja ~1.3 s de aviso teórico.
- Eventos con Carúpano/Boconó dejan la ciudad en MMI 3 o `none` de alerta temprana.
- La única ruta temprana actual es el ancla USGS a ~3 minutos: aviso negativo en la costa.

Las rutas para reducir esa zona ciega son densificar Caracas, despertar el clúster dormido de Mérida sobre la falla de Boconó y usar teléfonos como sensores.

## Cómo reproducir las pruebas

```bash
cd physics && bun test          # 44 pruebas JS
cd physics && bun run test:rust # 13 pruebas Rust gemelas
cd physics && bun run golden    # regenerar valores dorados
```

Las pruebas del servidor Rust (`cargo test --manifest-path server/Cargo.toml`) verifican que la implementación de atenuación del servidor coincide con la del paquete compartido.
