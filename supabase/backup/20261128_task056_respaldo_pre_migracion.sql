-- =====================================================================
-- TASK-056 — RESPALDO VERIFICABLE previo a la migración propuesta.
-- ESTADO: PROPUESTA, NO EJECUTADA. No contiene datos reales en texto:
-- solo definiciones/consultas y rutas marcador que Viviana debe sustituir.
-- Ejecutar SOLO con autorización específica, antes de aplicar la migración,
-- y guardar la salida fuera del repositorio (nunca fotos ni credenciales).
-- =====================================================================

\echo 'TASK-056: respaldo previo a la migración de historial M6'

-- 1) Conteos y huellas de las tablas que la migración referencia o toca.
--    Guardar esta salida como evidencia: permite demostrar que no se borró
--    ni se reescribió ninguna fila histórica.
select 'saved_outfits' as tabla, count(*) as filas,
       md5(coalesce(string_agg(t::text, '|' order by t.id), '')) as huella
  from public.saved_outfits t
union all
select 'saved_outfit_items', count(*),
       md5(coalesce(string_agg(t::text, '|' order by t.id), ''))
  from public.saved_outfit_items t
union all
select 'garments', count(*),
       md5(coalesce(string_agg(t::text, '|' order by t.id), ''))
  from public.garments t
union all
select 'profiles', count(*),
       md5(coalesce(string_agg(t::text, '|' order by t.id), ''))
  from public.profiles t;

-- 2) Copia de seguridad de las columnas que intervienen en la instantánea.
--    Rutas marcador: NO incluir datos de usuarias en el repositorio ni en
--    mensajes. Sustituir por una ruta local autorizada antes de ejecutar.
-- copy (
--   select id, user_id, fecha_seleccionada, criterios, sugerencias, created_at
--     from public.saved_outfits order by created_at
-- ) to '<RUTA_LOCAL_AUTORIZADA>/task056_saved_outfits.csv' with (format csv, header true);
--
-- copy (
--   select id, outfit_id, garment_id, rol, posicion
--     from public.saved_outfit_items order by outfit_id, rol, posicion
-- ) to '<RUTA_LOCAL_AUTORIZADA>/task056_saved_outfit_items.csv' with (format csv, header true);
--
-- copy (
--   select id, repeticion_umbral_dias
--     from public.profiles order by id
-- ) to '<RUTA_LOCAL_AUTORIZADA>/task056_profiles_umbral.csv' with (format csv, header true);
-- Nota: la última consulta se ejecuta DESPUÉS de la migración (la columna no
-- existe antes). Antes de la migración, las dos primeras son el respaldo.

-- 3) Confirmación de que las tablas nuevas NO existen todavía (estado esperado).
select table_name
  from information_schema.tables
 where table_schema = 'public'
   and table_name in ('outfit_usage_events', 'outfit_plans')
 order by table_name;
-- Resultado esperado antes de aplicar: 0 filas.
