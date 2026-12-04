# TASK-056 — SQL propuesto del Módulo 6 (NO EJECUTADO)

| Dato | Valor |
|---|---|
| Estado | **PROPUESTA, NO EJECUTADA**. Sin migración real, sin Supabase MCP y sin datos reales. |
| Contrato | `docs/contratos/TASK-054-HISTORIAL-ESTADISTICAS.md` (v4). |
| Autorización pendiente | Aplicación a Supabase real:requiere autorización específica registrada de Viviana y revisión de ORQ. |
| Fase | Backend M6 (TASK-056). No incluye M7 (`/api/v1/stats`), AdminWeb ni cambios al PDF. |

## Archivos

| Ruta | Contenido |
|---|---|
| `migrations/20261128_task056_historial_m6.sql` | Crea `outfit_usage_events`, `outfit_plans`, la columna `profiles.repeticion_umbral_dias`, constraints UNIQUE/CHECK/FK RESTRICT, índices, RLS por `auth.uid()` y grants. |
| `migrations/20261128_task056_historial_m6_rollback.sql` | Reversión: políticas → índices → tablas → columna. |
| `backup/20261128_task056_respaldo_pre_migracion.sql` | Conteos y huellas verificables, más `COPY` con rutas marcador. Sin datos reales en texto. |
| `tests/20261128_task056_prueba_rollback.sql` | Prueba sintética dentro de `BEGIN; … ROLLBACK;`. **No ejecutada contra Supabase real.** |

## Justificación y decisiones

- **Un uso por día y outfit:** `UNIQUE (user_id, outfit_id, fecha_uso)` impide el doble recuento (RF-604/CP-38) y permite repetir en fechas distintas. `solicitudId` se guarda en `metadatos.solicitudId` con un índice único parcial: dos toques con el mismo identificador devuelven el mismo evento aunque el reintento llegue con otra fecha.
- **Sin CHECK de fecha contra `now()`:** la fecha es civil del dispositivo; `hoy` lo envía el cliente y lo valida el backend (RF-605). Un CHECK con la fecha UTC del servidor desplazaría el día 5 en dispositivos con otra zona.
- **`hoy` en repetición:** el contrato v4 §2 lista solo `outfitId` y `firma` en `GET /history/repetition`, pero `avisar` necesita comparar con el día actual. Se acepta `hoy` como parámetro opcional y se recomienda que FE lo envíe. Sin él, el adaptador real no inventa una fecha civil desde el reloj del servidor: `avisar` queda en `false` (el aviso nunca bloquea). **Discrepancia a elevar a ORQ** para reflejarla en el contrato.
- **FK `ON DELETE RESTRICT`:** ni el guardado ni la prenda se borran por archivar; la instantánea (`firma_prendas`, `garment_ids`, `metadatos`) conserva rol, posición, subtipo, criterios y sugerencias —incluido `maquillaje`— para RF-612/CP-43.
- **Planes con la misma instantánea:** el encargo TASK-056 exige que eventos **y planes** guarden `firma_prendas`, `garment_ids` y `metadatos`; el contrato v4 §1 solo nombraba `firma_prendas` para planes. Se añaden las dos columnas restantes como extensión del encargo, sin cambiar la API acordada. Elevar la discrepancia a ORQ si quiere reflejarla en el contrato.
- **RLS:** `TO authenticated` con `(select auth.uid()) = user_id` en las cuatro operaciones; SELECT presente para que UPDATE/DELETE vean la fila; UPDATE con `USING` y `WITH CHECK`. Sin `SECURITY DEFINER` ni vistas que sorteen RLS.
- **Compatibilidad:** `add column … not null default 7` no reescribe filas de `profiles`; las tablas son nuevas y no tocan `saved_outfits`, `saved_outfit_items` ni sus políticas. La reversión no afecta datos históricos si no se ha aplicado la migración con filas reales.

## Prueba de la migración

`tests/20261128_task056_prueba_rollback.sql` está concebido para un psql local o entorno efímero: incluye la migración con `\ir`, inserta usuarias sintéticas, comprueba defaults, CHECK, UNIQUE (incluido `solicitudId`), FK RESTRICT y que los planes no generan usos, y termina con `ROLLBACK`. **No se ha ejecutado**: hacerlo contra Supabase real está fuera de esta tarea.

## Estado de la verificación en esta entrega

Las pruebas ejecutadas en TASK-056 son `npm test` sobre los servicios y rutas con puertos simulados (sin red) y comprobaciones estáticas de estos archivos SQL. Ninguna de ellas aplica ni valida el SQL contra PostgreSQL. La migración sigue **pendiente de autorización** y su ejecución real queda registrada como NO EJECUTADA.
