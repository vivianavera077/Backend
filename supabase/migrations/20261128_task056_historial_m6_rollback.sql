-- =====================================================================
-- TASK-056 — REVERSIÓN de la migración propuesta de M6.
-- ESTADO: PROPUESTA, NO EJECUTADA. Solo se aplicaría con autorización
-- explícita, dentro de una transacción y tras verificar el respaldo de
-- backup/20261128_task056_respaldo_pre_migracion.sql.
-- Orden inverso: políticas/privilegios → índices → tablas → columna.
-- Las tablas nuevas se eliminan con CASCADE porque no contienen datos de
-- producción mientras la migración está pendiente; si se aplicó con datos,
-- sustituir DROP TABLE por un respaldo y decisión de Viviana primero.
-- =====================================================================

drop policy if exists outfit_usage_events_select_own on public.outfit_usage_events;
drop policy if exists outfit_usage_events_insert_own on public.outfit_usage_events;
drop policy if exists outfit_usage_events_update_own on public.outfit_usage_events;
drop policy if exists outfit_usage_events_delete_own on public.outfit_usage_events;
drop policy if exists outfit_plans_select_own on public.outfit_plans;
drop policy if exists outfit_plans_insert_own on public.outfit_plans;
drop policy if exists outfit_plans_update_own on public.outfit_plans;
drop policy if exists outfit_plans_delete_own on public.outfit_plans;

drop index if exists public.outfit_usage_evento_solicitud_unico;
drop index if exists public.outfit_usage_evento_usuario_fecha_idx;
drop index if exists public.outfit_usage_evento_usuario_outfit_idx;
drop index if exists public.outfit_plan_solicitud_unico;
drop index if exists public.outfit_plan_usuario_fecha_idx;
drop index if exists public.outfit_plan_usuario_outfit_idx;

drop table if exists public.outfit_usage_events cascade;
drop table if exists public.outfit_plans cascade;

alter table public.profiles
  drop constraint if exists profiles_repeticion_umbral_dias_check;
alter table public.profiles
  drop column if exists repeticion_umbral_dias;

-- Verificación posterior esperada: 0 tablas TASK-056, 0 políticas TASK-056,
-- columna `profiles.repeticion_umbral_dias` ausente, y filas originales de
-- `saved_outfits`, `saved_outfit_items`, `garments` y `profiles` intactas.
