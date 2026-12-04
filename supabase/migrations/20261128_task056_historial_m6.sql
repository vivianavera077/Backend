-- =====================================================================
-- TASK-056 — Módulo 6: historial, calendario y repetición
-- CONTRATO v4: docs/contratos/TASK-054-HISTORIAL-ESTADISTICAS.md
-- ESTADO: PROPUESTA, NO EJECUTADA.
-- Requiere autorización específica de Viviana antes de aplicarse a Supabase
-- real. No se han ejecutado estas sentencias contra ninguna base de datos.
-- La herramienta de migraciones debe envolverlas en una transacción; para
-- verificación local existe tests/20261128_task056_prueba_rollback.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) RF-609: umbral personal de repetición (3/7/14/30, default 7).
--    Una fila existente de `profiles` conserva su resto de columnas; la
--    nueva columna es NOT NULL con default, por lo que no hay backfill
--    manual ni se reescribe historia.
-- ---------------------------------------------------------------------
alter table public.profiles
  add column if not exists repeticion_umbral_dias smallint not null default 7;

alter table public.profiles
  drop constraint if exists profiles_repeticion_umbral_dias_check;
alter table public.profiles
  add constraint profiles_repeticion_umbral_dias_check
  check (repeticion_umbral_dias in (3, 7, 14, 30));

comment on column public.profiles.repeticion_umbral_dias is
  'RF-609: ventana en días del aviso no bloqueante de repetición; 7 por defecto.';

-- ---------------------------------------------------------------------
-- 2) RF-603/604/701: eventos CONFIRMADOS de uso.
--    UNIQUE (user_id, outfit_id, fecha_uso) => un uso por día y outfit;
--    dos toques o reintentos no suman (CP-38). Fechas distintas sí se
--    permiten (RF-604). `solicitudId` viaja en metadatos y tiene su propio
--    índice único parcial para idempotencia incluso si el reintento cambia
--    de fecha. NO se añade CHECK de fecha contra `now()`: la fecha es civil
--    del dispositivo y `hoy` lo valida el backend (RF-605, sin UTC).
-- ---------------------------------------------------------------------
create table if not exists public.outfit_usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  outfit_id uuid not null references public.saved_outfits(id) on delete restrict,
  fecha_uso date not null,
  firma_prendas text not null default '',
  garment_ids text[] not null default '{}',
  metadatos jsonb not null default '{}'::jsonb,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  constraint outfit_usage_evento_unico unique (user_id, outfit_id, fecha_uso),
  constraint outfit_usage_evento_firma_limite check (char_length(firma_prendas) <= 500),
  constraint outfit_usage_evento_garment_ids_limite check (cardinality(garment_ids) <= 60)
);

comment on table public.outfit_usage_events is
  'RF-701: hechos de uso confirmados; guardados y planes NO generan filas aquí.';
comment on column public.outfit_usage_events.metadatos is
  'RF-612: instantánea (items con rol/posición/subtipo, criterios y sugerencias, incluido maquillaje) y solicitudId opcional.';

create unique index if not exists outfit_usage_evento_solicitud_unico
  on public.outfit_usage_events (user_id, (metadatos->>'solicitudId'))
  where metadatos->>'solicitudId' is not null;

create index if not exists outfit_usage_evento_usuario_fecha_idx
  on public.outfit_usage_events (user_id, fecha_uso desc);

create index if not exists outfit_usage_evento_usuario_outfit_idx
  on public.outfit_usage_events (user_id, outfit_id, fecha_uso desc);

-- ---------------------------------------------------------------------
-- 3) RF-605/606/607: planes. Fecha futura validada en backend con `hoy`
--    del dispositivo; NO se guarda como uso. FK RESTRICT para conservar la
--    trazabilidad si una prenda se da de baja (RF-612).
-- ---------------------------------------------------------------------
create table if not exists public.outfit_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  outfit_id uuid not null references public.saved_outfits(id) on delete restrict,
  fecha date not null,
  firma_prendas text not null default '',
  -- Extensión respecto de §1 del contrato v4, exigida por el encargo TASK-056:
  -- planes y eventos guardan la MISMA instantánea para conservar la ficha.
  garment_ids text[] not null default '{}',
  metadatos jsonb not null default '{}'::jsonb,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  constraint outfit_plan_unico unique (user_id, outfit_id, fecha),
  constraint outfit_plan_firma_limite check (char_length(firma_prendas) <= 500),
  constraint outfit_plan_garment_ids_limite check (cardinality(garment_ids) <= 60)
);

comment on table public.outfit_plans is
  'RF-606: planificación futura; no incrementa estadísticas de uso (CA-G06).';

create unique index if not exists outfit_plan_solicitud_unico
  on public.outfit_plans (user_id, (metadatos->>'solicitudId'))
  where metadatos->>'solicitudId' is not null;

create index if not exists outfit_plan_usuario_fecha_idx
  on public.outfit_plans (user_id, fecha);

create index if not exists outfit_plan_usuario_outfit_idx
  on public.outfit_plans (user_id, outfit_id);

-- ---------------------------------------------------------------------
-- 4) RLS y privilegios. `TO authenticated` SIEMPRE acompañado de propiedad;
--    SELECT explícito para que UPDATE/DELETE puedan ver la fila; UPDATE con
--    USING y WITH CHECK para impedir reasignar `user_id` (skill supabase).
--    Sin funciones con privilegios elevados, sin vistas que sorteen RLS y sin
--    credenciales privilegiadas en el cliente.
-- ---------------------------------------------------------------------
alter table public.outfit_usage_events enable row level security;
alter table public.outfit_plans enable row level security;

drop policy if exists outfit_usage_events_select_own on public.outfit_usage_events;
create policy outfit_usage_events_select_own on public.outfit_usage_events
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists outfit_usage_events_insert_own on public.outfit_usage_events;
create policy outfit_usage_events_insert_own on public.outfit_usage_events
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists outfit_usage_events_update_own on public.outfit_usage_events;
create policy outfit_usage_events_update_own on public.outfit_usage_events
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists outfit_usage_events_delete_own on public.outfit_usage_events;
create policy outfit_usage_events_delete_own on public.outfit_usage_events
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists outfit_plans_select_own on public.outfit_plans;
create policy outfit_plans_select_own on public.outfit_plans
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists outfit_plans_insert_own on public.outfit_plans;
create policy outfit_plans_insert_own on public.outfit_plans
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists outfit_plans_update_own on public.outfit_plans;
create policy outfit_plans_update_own on public.outfit_plans
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists outfit_plans_delete_own on public.outfit_plans;
create policy outfit_plans_delete_own on public.outfit_plans
  for delete to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.outfit_usage_events from anon;
revoke all on public.outfit_plans from anon;
grant select, insert, update, delete on public.outfit_usage_events to authenticated;
grant select, insert, update, delete on public.outfit_plans to authenticated;

-- Nota de compatibilidad: no se modifica `saved_outfits`,
-- `saved_outfit_items`, `garments` ni sus políticas; las FK son RESTRICT, por
-- lo que archivar una prenda (`activa=false`) conserva la instantánea sin
-- borrado físico (RF-612, contrato v4 §1).
