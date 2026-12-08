-- =====================================================================
-- TASK-122 — REVERSIÓN de la migración administrativa.
-- ESTADO: PROPUESTA, NO EJECUTADA. Solo se aplicaría con autorización
-- explícita, dentro de una transacción y tras verificar el respaldo.
-- Orden inverso: privilegios de funciones → funciones → políticas →
-- índices → tablas.
-- ADVERTENCIA: si ya existen datos administrativos (membresías, auditoría,
-- estados de cuenta o catálogos), SUSTITUIR el DROP por un respaldo y una
-- decisión de Viviana. Ningún borrado físico de datos sin autorización.
-- La tabla nueva se elimina con CASCADE solo mientras no contenga datos de
-- producción.
-- =====================================================================

-- 1) Privilegios de funciones.
revoke all on function public.admin_bootstrap_membresia(uuid, text, uuid, text) from service_role;
revoke all on function public.admin_resumen_estadisticas(date, date, text) from authenticated;
revoke all on function public.admin_actualizar_catalogo(text, uuid, text, text, text, text, integer, uuid) from authenticated;
revoke all on function public.admin_crear_catalogo(text, text, text, text, uuid) from authenticated;
revoke all on function public.admin_listar_catalogos(text, text, text, integer, integer) from authenticated;
revoke all on function public.admin_actualizar_estado_cuenta(uuid, text, text, integer, uuid) from authenticated;
revoke all on function public.admin_listar_cuentas(text, integer, integer, text) from authenticated;
revoke all on function public.admin_sesion_actual() from authenticated;
revoke all on function public.es_admin_activo() from authenticated;
revoke all on function public.es_cuenta_activa() from authenticated;

-- 2) Funciones (primero las RPC y luego las auxiliares de las que dependen).
drop function if exists public.admin_bootstrap_membresia(uuid, text, uuid, text);
drop function if exists public.admin_resumen_estadisticas(date, date, text);
drop function if exists public.admin_actualizar_catalogo(text, uuid, text, text, text, text, integer, uuid);
drop function if exists public.admin_crear_catalogo(text, text, text, text, uuid);
drop function if exists public.admin_listar_catalogos(text, text, text, integer, integer);
drop function if exists public.admin_actualizar_estado_cuenta(uuid, text, text, integer, uuid);
drop function if exists public.admin_listar_cuentas(text, integer, integer, text);
drop function if exists public.admin_sesion_actual();
drop function if exists public.admin_correo_parcial(text);
drop function if exists public.admin_exigir_actor();
drop function if exists public.es_admin_activo();
drop function if exists public.es_cuenta_activa();

-- 3) Privilegios de tablas y políticas.
revoke all on public.admin_audit_events from authenticated;
revoke all on public.catalog_entries from authenticated;
revoke all on public.admin_memberships from authenticated;
revoke all on public.account_access from authenticated;

drop policy if exists catalog_entries_select_activos on public.catalog_entries;
drop policy if exists admin_memberships_select_own on public.admin_memberships;
drop policy if exists account_access_select_own on public.account_access;

-- 4) Índices.
drop index if exists public.catalog_entries_tipo_estado_idx;
drop index if exists public.admin_audit_events_actor_idx;
drop index if exists public.admin_audit_events_ocurrido_idx;
drop index if exists public.account_access_estado_idx;

-- 5) Tablas (la auditoría y las membresías primero, por dependencias lógicas).
drop table if exists public.admin_audit_events cascade;
drop table if exists public.catalog_entries cascade;
drop table if exists public.admin_memberships cascade;
drop table if exists public.account_access cascade;

-- Verificación posterior esperada: 0 tablas, 0 funciones, 0 políticas y
-- 0 índices TASK-122; los conteos/huellas de profiles, garments,
-- saved_outfits, saved_outfit_items, outfit_usage_events, outfit_plans y
-- makeup_products idénticos al respaldo previo. La reversión NO elimina
-- fotos ni datos de usuarias: las políticas de Storage se gestionan aparte.
