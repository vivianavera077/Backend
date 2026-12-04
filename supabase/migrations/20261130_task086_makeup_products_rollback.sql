-- =====================================================================
-- TASK-086 — REVERSIÓN de la migración propuesta de maquillaje propio.
-- ESTADO: PROPUESTA, NO EJECUTADA. Solo se aplicaría con autorización
-- explícita, dentro de una transacción y tras verificar el respaldo de
-- backup/20261130_task086_respaldo.sql.
-- Orden inverso: privilegios → políticas → índices → tabla.
-- La tabla nueva se elimina con CASCADE porque, mientras la migración está
-- pendiente, no contiene datos de producción. Si se aplicó con datos
-- reales, SUSTITUIR el DROP por un respaldo y una decisión de Viviana:
-- ningún borrado físico de fichas de usuarias sin autorización.
-- =====================================================================

revoke all on public.makeup_products from authenticated;
revoke all on public.makeup_products from anon, public;

drop policy if exists makeup_products_select_own on public.makeup_products;
drop policy if exists makeup_products_insert_own on public.makeup_products;
drop policy if exists makeup_products_update_own on public.makeup_products;
drop policy if exists makeup_products_delete_own on public.makeup_products;

drop index if exists public.makeup_products_usuario_idx;
drop index if exists public.makeup_products_usuario_categoria_idx;
drop index if exists public.makeup_products_usuario_activa_idx;

drop table if exists public.makeup_products cascade;

-- Verificación posterior esperada: 0 tablas TASK-086, 0 políticas TASK-086,
-- 0 índices TASK-086, y conteos/huellas de profiles, garments,
-- saved_outfits, saved_outfit_items, outfit_usage_events y outfit_plans
-- idénticos a los registrados por backup/20261130_task086_respaldo.sql.
-- El ROLLBACK NO elimina fotografías: la política de Storage privado se
-- gestiona por separado y nunca se revierte borrando archivos de usuarias.
