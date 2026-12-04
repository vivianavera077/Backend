-- =====================================================================
-- TASK-086 — RESPALDO VERIFICABLE previo a la migración propuesta.
-- ESTADO: PROPUESTA, NO EJECUTADA. No contiene datos reales en texto:
-- solo consultas de conteo/huella y rutas MARCADOR que Viviana debe
-- sustituir. Ejecutar SOLO con autorización específica, antes de aplicar
-- la migración, y guardar la salida fuera del repositorio (nunca fotos,
-- correos, tokens ni credenciales).
-- =====================================================================

\echo 'TASK-086: respaldo previo a la ampliación de maquillaje propio'

-- 1) Conteos y huellas de las tablas existentes que la migración referencia
--    o con las que convive. Sirve para demostrar que no se borró ni se
--    reescribió ninguna fila histórica. La migración SOLO crea una tabla
--    nueva: no altera ninguna de estas.
select 'profiles' as tabla, count(*) as filas,
       md5(coalesce(string_agg(t::text, '|' order by t.id), '')) as huella
  from public.profiles t
union all
select 'garments', count(*),
       md5(coalesce(string_agg(t::text, '|' order by t.id), ''))
  from public.garments t
union all
select 'saved_outfits', count(*),
       md5(coalesce(string_agg(t::text, '|' order by t.id), ''))
  from public.saved_outfits t
union all
select 'saved_outfit_items', count(*),
       md5(coalesce(string_agg(t::text, '|' order by t.id), ''))
  from public.saved_outfit_items t
union all
select 'outfit_usage_events', count(*),
       md5(coalesce(string_agg(t::text, '|' order by t.id), ''))
  from public.outfit_usage_events t
union all
select 'outfit_plans', count(*),
       md5(coalesce(string_agg(t::text, '|' order by t.id), ''))
  from public.outfit_plans t;

-- 2) Confirmación de que la tabla nueva NO existe todavía (estado esperado).
--    Resultado esperado ANTES de aplicar la migración: 0 filas.
select table_name
  from information_schema.tables
 where table_schema = 'public'
   and table_name = 'makeup_products'
 order by table_name;

-- 3) Confirmación de que no hay políticas ni índices TASK-086 previos.
--    Resultado esperado ANTES de aplicar: 0 filas en ambas consultas.
select policyname
  from pg_policies
 where schemaname = 'public'
   and tablename = 'makeup_products'
   and policyname like 'makeup_products_%'
 order by policyname;

select indexname
  from pg_indexes
 where schemaname = 'public'
   and tablename = 'makeup_products'
   and indexname like 'makeup_products_%'
 order by indexname;

-- 4) Plantillas de copia de seguridad (NO ejecutadas, sin datos en texto).
--    Rutas marcador: sustituir por una ruta local autorizada antes de
--    ejecutar. Nunca versionar la salida ni incluir fotos o credenciales.
-- copy (
--   select id, user_id, categoria, nombre, color, color_hex, acabado,
--          disponibilidad, foto_path, tonos, activa, creado_en, actualizado_en
--     from public.makeup_products order by creado_en
-- ) to '<RUTA_LOCAL_AUTORIZADA>/task086_makeup_products.csv'
--   with (format csv, header true);
--
-- Nota: la consulta 4 debe ejecutarse DESPUÉS de aplicar la migración y
-- antes de cualquier baja lógica o corrección. Antes de la migración, las
-- consultas 1 a 3 son el respaldo y la verificación de estado inicial.
