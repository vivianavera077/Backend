-- =====================================================================
-- TASK-122 — Admin Web StyleMate: base administrativa y funciones acotadas
-- ANEXO: DERCAS_StyleMate_Anexo_Administracion_Web_v1.md (ANX-ADM-01)
-- CONTRATO: docs/contratos/TASK-122-ADMIN-WEB.md v1 (CT-ADM-01)
-- DERCAS: RF-801–812, RN-26–33, RNF-32–35; CP-73–90.
-- ESTADO: PROPUESTA, NO EJECUTADA. Requiere autorización específica de
--          Viviana y aprobación académica registrada antes de aplicarse a
--          Supabase real. La herramienta de migraciones debe envolverla en
--          una transacción; la reversión está en el archivo *_rollback.sql.
-- APROBACIÓN ACADÉMICA: NO REGISTRADA. Este SQL no la sustituye.
-- =====================================================================
--
-- DECISIÓN DE AUTORIZACIÓN (CT-ADM-01 §7):
--   * Ningún service_role atiende peticiones del panel. El backend usa el JWT
--     de la persona y estas funciones SECURITY DEFINER, que comprueban
--     auth.uid(), cuenta activa y membresía vigente en cada llamada.
--   * search_path fijado a '' y todas las referencias cualificadas.
--   * Permisos mínimos: anon no ejecuta nada; authenticated solo las RPC
--     administrativas y las lecturas RLS acotadas.
--   * La credencial privilegiada solo se usa en scripts/admin-bootstrap.js,
--     ejecutado por la operadora técnica fuera del panel.
--
-- ALCANCE DE SUSPENSIÓN (RN-27): esta migración aporta public.es_cuenta_activa()
-- y la API la consulta en cada petición. Las políticas RLS/Storage existentes
-- de las tablas de usuarias NO se reescriben aquí: revisarlas y aplicarlas
-- requiere otra tarea autorizada. Hasta entonces CP-78 queda PARCIAL.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Tablas administrativas mínimas (contrato §6).
--    Sin credenciales, sin fotos, sin inventario y sin hábitos.
-- ---------------------------------------------------------------------

-- RF-803 / RN-27: estado de acceso de la cuenta. Fila ausente = activa.
create table if not exists public.account_access (
  user_id uuid primary key references auth.users(id) on delete cascade,
  estado text not null default 'active',
  version integer not null default 1,
  motivo_codigo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint account_access_estado_check check (estado in ('active', 'suspended')),
  constraint account_access_version_check check (version > 0),
  constraint account_access_motivo_limite check (motivo_codigo is null or char_length(motivo_codigo) <= 200)
);

comment on table public.account_access is
  'RF-803/RN-27: estado de acceso a StyleMate. Sin credenciales. Fila ausente = active (compatibilidad).';
comment on column public.account_access.updated_by is
  'Actor autenticado que cambió el estado; nunca se acepta del navegador.';
comment on column public.account_access.motivo_codigo is
  'RNF-34: código cerrado del motivo; el texto libre del panel no se persiste.';

-- RF-801 / RN-26: membresía administrativa. Solo el procedimiento técnico
-- controlado la concede o revoca; nunca /me, registro ni metadatos.
create table if not exists public.admin_memberships (
  user_id uuid primary key references auth.users(id) on delete cascade,
  estado text not null default 'activo',
  concedido_en timestamptz not null default now(),
  concedido_por uuid,
  revocado_en timestamptz,
  revocado_por uuid,
  motivo_codigo text,
  constraint admin_memberships_estado_check check (estado in ('activo', 'revocado')),
  constraint admin_memberships_motivo_limite check (motivo_codigo is null or char_length(motivo_codigo) <= 200)
);

comment on table public.admin_memberships is
  'RF-801/RN-26: autorización administrativa. La concede/revoca solo scripts/admin-bootstrap.js con auditoría.';

-- RF-804–807 / RN-28: catálogos administrables. IDs estables y baja lógica.
create table if not exists public.catalog_entries (
  id uuid primary key default gen_random_uuid(),
  tipo text not null,
  clave text not null,
  etiqueta text not null,
  estado text not null default 'borrador',
  mapeo_semantico text,
  es_valor_base boolean not null default false,
  version integer not null default 1,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  constraint catalog_entries_tipo_check check (tipo in ('categoria', 'estilo', 'ocasion')),
  constraint catalog_entries_estado_check check (estado in ('borrador', 'activo', 'inactivo')),
  constraint catalog_entries_clave_formato check (clave ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  constraint catalog_entries_etiqueta_limite check (char_length(etiqueta) between 1 and 80),
  constraint catalog_entries_mapeo_limite check (mapeo_semantico is null or char_length(mapeo_semantico) <= 60),
  constraint catalog_entries_version_check check (version > 0),
  constraint catalog_entries_tipo_clave_unica unique (tipo, clave)
);

comment on table public.catalog_entries is
  'RF-804–807/RN-28: catálogos. Desactivar no borra: IDs y referencias históricas se conservan.';
comment on column public.catalog_entries.es_valor_base is
  'Valor base del PDF: no puede desactivarse ni cambiar de significado desde el panel.';

-- RF-810 / RN-31 / RNF-34: auditoría mínima. Sin correos, tokens, fotos ni
-- copias del inventario. `accion_id` único da idempotencia a las escrituras.
create table if not exists public.admin_audit_events (
  id uuid primary key default gen_random_uuid(),
  accion_id uuid not null unique,
  actor_user_id uuid,
  tipo_accion text not null,
  recurso_tipo text not null,
  recurso_id uuid,
  ocurrido_en timestamptz not null default now(),
  motivo_codigo text,
  cambios jsonb not null default '{}'::jsonb,
  constraint admin_audit_events_tipo_limite check (char_length(tipo_accion) <= 60),
  constraint admin_audit_events_recurso_limite check (char_length(recurso_tipo) <= 40),
  constraint admin_audit_events_motivo_limite check (motivo_codigo is null or char_length(motivo_codigo) <= 200)
);

comment on table public.admin_audit_events is
  'RF-810/RN-31: auditoría transaccional. actor_user_id nulo solo en bootstrap técnico. Retención pendiente de definir.';
comment on column public.admin_audit_events.motivo_codigo is
  'RNF-34: código cerrado (solicitud_usuaria, inactividad, seguridad, soporte, operacion_tecnica, otro). Nunca texto libre, correos, teléfonos ni tokens.';
comment on column public.admin_audit_events.accion_id is
  'UUID de idempotencia enviado por el cliente; un reintento no duplica efecto ni auditoría.';

create index if not exists admin_audit_events_ocurrido_idx
  on public.admin_audit_events (ocurrido_en desc);
create index if not exists admin_audit_events_actor_idx
  on public.admin_audit_events (actor_user_id, ocurrido_en desc);
create index if not exists catalog_entries_tipo_estado_idx
  on public.catalog_entries (tipo, estado);
create index if not exists account_access_estado_idx
  on public.account_access (estado);

-- ---------------------------------------------------------------------
-- 2) RLS mínima (contrato §7).
--    * account_access / admin_memberships: la persona solo LEE su fila.
--    * catalog_entries: la app autenticada solo lee valores activos; la
--      lectura administrativa completa pasa por función acotada.
--    * admin_audit_events: sin acceso de cliente (sin políticas).
--    Ninguna tabla administrativa acepta INSERT/UPDATE/DELETE directos.
-- ---------------------------------------------------------------------
alter table public.account_access enable row level security;
alter table public.admin_memberships enable row level security;
alter table public.catalog_entries enable row level security;
alter table public.admin_audit_events enable row level security;

drop policy if exists account_access_select_own on public.account_access;
create policy account_access_select_own on public.account_access
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists admin_memberships_select_own on public.admin_memberships;
create policy admin_memberships_select_own on public.admin_memberships
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists catalog_entries_select_activos on public.catalog_entries;
create policy catalog_entries_select_activos on public.catalog_entries
  for select to authenticated
  using (estado = 'activo');

-- Privilegios: sin escritura directa para clientes y SIN privilegios heredados
-- de los grants por defecto de Supabase. RLS sigue siendo la segunda capa:
-- revocar privilegios no sustituye las políticas.
revoke all on public.account_access from anon, authenticated, public;
revoke all on public.admin_memberships from anon, authenticated, public;
revoke all on public.catalog_entries from anon, authenticated, public;
revoke all on public.admin_audit_events from anon, authenticated, public;

-- Lectura mínima: fila propia y catálogo activo según RLS. La auditoría no
-- tiene ningún privilegio para clientes.
grant select on public.account_access to authenticated;
grant select on public.admin_memberships to authenticated;
grant select on public.catalog_entries to authenticated;

-- ---------------------------------------------------------------------
-- 3) Funciones auxiliares.
-- ---------------------------------------------------------------------

-- RN-27: estado actual de la cuenta. Fila ausente = activa (compatibilidad
-- con cuentas anteriores). Disponible para RLS/Storage en una tarea futura.
create or replace function public.es_cuenta_activa()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select a.estado = 'active' from public.account_access a where a.user_id = auth.uid()),
    true
  );
$$;

comment on function public.es_cuenta_activa() is
  'RN-27: true si la cuenta del JWT está activa o no tiene fila. Pendiente de aplicar a políticas RLS/Storage existentes.';

-- RN-26: cuenta activa Y membresía administrativa vigente.
create or replace function public.es_admin_activo()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.es_cuenta_activa() and exists (
    select 1 from public.admin_memberships m
    where m.user_id = auth.uid() and m.estado = 'activo'
  );
$$;

-- Verificación interna reutilizada por todas las RPC. No se concede a clientes.
create or replace function public.admin_exigir_actor()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null then
    raise exception 'ADMIN_ACCESS_DENIED';
  end if;
  if not public.es_cuenta_activa() then
    raise exception 'ACCOUNT_SUSPENDED';
  end if;
  if not exists (
    select 1 from public.admin_memberships m
    where m.user_id = v_actor and m.estado = 'activo'
  ) then
    raise exception 'ADMIN_ACCESS_DENIED';
  end if;
  return v_actor;
end;
$$;

-- Correo parcial del contrato §4: primera letra + *** + dominio completo.
-- Nunca el correo completo. Uso interno de las funciones administrativas.
create or replace function public.admin_correo_parcial(p_correo text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_correo is null or position('@' in p_correo) = 0 then null
    when char_length(split_part(p_correo, '@', 1)) <= 1
      then '***@' || split_part(p_correo, '@', 2)
    else left(split_part(p_correo, '@', 1), 1) || '***@' || split_part(p_correo, '@', 2)
  end;
$$;

-- ---------------------------------------------------------------------
-- 4) RPC administrativas. Todas verifican actor y devuelven JSON filtrado.
-- ---------------------------------------------------------------------

-- RF-801 / CP-73: sesión administrativa y capacidades.
create or replace function public.admin_sesion_actual()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.admin_exigir_actor();
  v_nombre text;
  v_correo text;
begin
  select coalesce(nullif(btrim(u.raw_user_meta_data->>'nombre'), ''), 'Cuenta administrativa'),
         public.admin_correo_parcial(u.email)
    into v_nombre, v_correo
    from auth.users u
   where u.id = v_actor;

  return jsonb_build_object(
    'id', v_actor,
    'nombreVisible', v_nombre,
    'correoParcial', v_correo
  );
end;
$$;

-- RF-802 / CP-74–76: listado mínimo de cuentas con búsqueda y paginación.
create or replace function public.admin_listar_cuentas(
  p_busqueda text default null,
  p_pagina integer default 1,
  p_tamano integer default 20,
  p_orden text default 'fechaAlta_desc'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.admin_exigir_actor();
  v_busqueda text := nullif(btrim(coalesce(p_busqueda, '')), '');
  v_pagina integer := greatest(coalesce(p_pagina, 1), 1);
  v_tamano integer := least(greatest(coalesce(p_tamano, 20), 1), 20);
  v_orden text := coalesce(nullif(btrim(p_orden), ''), 'fechaAlta_desc');
  v_total bigint;
  v_items jsonb;
begin
  if v_orden not in ('fechaAlta_desc', 'fechaAlta_asc', 'nombre_asc', 'nombre_desc') then
    raise exception 'VALIDATION_ERROR';
  end if;

  with base as (
    select u.id,
           u.created_at,
           coalesce(nullif(btrim(u.raw_user_meta_data->>'nombre'), ''), 'Cuenta sin nombre') as nombre,
           public.admin_correo_parcial(u.email) as correo_parcial,
           case when a.estado = 'suspended' then 'suspended' else 'active' end as estado_acceso,
           coalesce(a.version, 1) as version
      from auth.users u
      left join public.account_access a on a.user_id = u.id
     where v_busqueda is null
        or u.email ilike '%' || v_busqueda || '%'
        or coalesce(u.raw_user_meta_data->>'nombre', '') ilike '%' || v_busqueda || '%'
  ),
  total as (select count(*) as n from base),
  ordenada as (
    select b.*,
           row_number() over (
             order by
               case when v_orden = 'fechaAlta_asc' then b.created_at end asc nulls last,
               case when v_orden = 'nombre_asc' then lower(b.nombre) end asc nulls last,
               case when v_orden = 'nombre_desc' then lower(b.nombre) end desc nulls last,
               case when v_orden = 'fechaAlta_desc' then b.created_at end desc nulls last,
               b.id asc
           ) as rn
      from base b
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', o.id,
           'nombreVisible', o.nombre,
           'correoParcial', o.correo_parcial,
           'estadoAcceso', o.estado_acceso,
           'fechaAlta', to_char(o.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'version', o.version
         ) order by o.rn), '[]'::jsonb),
         (select n from total)
    into v_items, v_total
    from ordenada o
   where o.rn > (v_pagina - 1) * v_tamano
     and o.rn <= v_pagina * v_tamano;

  return jsonb_build_object(
    'items', v_items,
    'page', v_pagina,
    'pageSize', v_tamano,
    'total', v_total
  );
end;
$$;

-- RF-803 / RN-27 / RN-31 / CP-79–80, CP-89–90:
-- cambio de estado con versión, idempotencia, autosuspensión y último admin.
-- RNF-34: `p_motivo_codigo` es un código cerrado; el texto libre del panel no
-- llega nunca a la base de datos.
create or replace function public.admin_actualizar_estado_cuenta(
  p_objetivo uuid,
  p_estado text,
  p_motivo_codigo text,
  p_version_esperada integer,
  p_accion_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.admin_exigir_actor();
  v_evento public.admin_audit_events%rowtype;
  v_fila public.account_access%rowtype;
  v_estado_anterior text;
  v_resultado jsonb;
  v_solicitud jsonb;
  v_motivo text;
begin
  if p_estado is null or p_estado not in ('active', 'suspended') then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_version_esperada is null or p_version_esperada < 1 then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_motivo_codigo is null
     or p_motivo_codigo not in ('solicitud_usuaria', 'inactividad', 'seguridad',
                                'soporte', 'operacion_tecnica', 'otro') then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_accion_id is null then
    raise exception 'VALIDATION_ERROR';
  end if;

  v_motivo := p_motivo_codigo;

  v_solicitud := jsonb_build_object(
    'objetivo', p_objetivo,
    'estadoSolicitado', p_estado,
    'motivoCodigo', v_motivo,
    'versionEsperada', p_version_esperada
  );

  -- Idempotencia: mismo accion_id y misma solicitud devuelve el resultado
  -- original; accion_id reutilizado con otros datos es conflicto.
  select * into v_evento from public.admin_audit_events where accion_id = p_accion_id;
  if found then
    if v_evento.actor_user_id = v_actor
       and v_evento.tipo_accion = 'cuenta.estado'
       and v_evento.cambios->'solicitud' = v_solicitud then
      return v_evento.cambios->'resultado';
    end if;
    raise exception 'IDEMPOTENCY_CONFLICT';
  end if;

  if not exists (select 1 from auth.users u where u.id = p_objetivo) then
    raise exception 'NOT_FOUND';
  end if;

  -- Serializa cambios de estado de administradores: dos suspensiones
  -- concurrentes no pueden dejar el sistema sin administrador activo.
  perform pg_advisory_xact_lock(hashtext('stylemate.admin.estado'));

  insert into public.account_access (user_id) values (p_objetivo)
  on conflict (user_id) do nothing;

  select * into v_fila from public.account_access where user_id = p_objetivo for update;
  v_estado_anterior := v_fila.estado;

  if v_fila.version <> p_version_esperada then
    raise exception 'VERSION_CONFLICT' using detail = v_fila.version::text;
  end if;

  if p_estado = 'suspended' then
    if p_objetivo = v_actor then
      raise exception 'SELF_SUSPENSION';
    end if;
    if v_estado_anterior = 'active'
       and exists (select 1 from public.admin_memberships m where m.user_id = p_objetivo and m.estado = 'activo')
       and (
         select count(*)
           from public.admin_memberships m
           left join public.account_access a on a.user_id = m.user_id
          where m.estado = 'activo' and coalesce(a.estado, 'active') = 'active'
       ) <= 1 then
      raise exception 'LAST_ADMIN';
    end if;
  end if;

  update public.account_access
     set estado = p_estado,
         version = version + 1,
         updated_at = now(),
         updated_by = v_actor,
         motivo_codigo = v_motivo
   where user_id = p_objetivo
   returning * into v_fila;

  v_resultado := jsonb_build_object(
    'id', v_fila.user_id,
    'estadoAcceso', v_fila.estado,
    'version', v_fila.version,
    'actualizadoEn', to_char(v_fila.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
  );

  insert into public.admin_audit_events
    (accion_id, actor_user_id, tipo_accion, recurso_tipo, recurso_id, motivo_codigo, cambios)
  values
    (p_accion_id, v_actor, 'cuenta.estado', 'cuenta', p_objetivo, v_motivo,
     jsonb_build_object(
       'solicitud', v_solicitud,
       'estadoAnterior', v_estado_anterior,
       'versionResultante', v_fila.version,
       'resultado', v_resultado
     ));

  return v_resultado;
end;
$$;

-- RF-804 / CP-81: listado de catálogos con filtros controlados.
create or replace function public.admin_listar_catalogos(
  p_tipo text,
  p_busqueda text default null,
  p_estado text default null,
  p_pagina integer default 1,
  p_tamano integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.admin_exigir_actor();
  v_busqueda text := nullif(btrim(coalesce(p_busqueda, '')), '');
  v_estado text := nullif(btrim(coalesce(p_estado, '')), '');
  v_pagina integer := greatest(coalesce(p_pagina, 1), 1);
  v_tamano integer := least(greatest(coalesce(p_tamano, 20), 1), 20);
  v_total bigint;
  v_items jsonb;
begin
  if p_tipo is null or p_tipo not in ('categoria', 'estilo', 'ocasion') then
    raise exception 'VALIDATION_ERROR';
  end if;
  if v_estado is not null and v_estado not in ('borrador', 'activo', 'inactivo') then
    raise exception 'VALIDATION_ERROR';
  end if;

  with base as (
    select c.*
      from public.catalog_entries c
     where c.tipo = p_tipo
       and (v_busqueda is null
            or c.etiqueta ilike '%' || v_busqueda || '%'
            or c.clave ilike '%' || v_busqueda || '%')
       and (v_estado is null or c.estado = v_estado)
  ),
  total as (select count(*) as n from base),
  ordenada as (
    select b.*,
           row_number() over (order by b.es_valor_base desc, lower(b.etiqueta) asc, b.id asc) as rn
      from base b
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', o.id,
           'tipo', o.tipo,
           'clave', o.clave,
           'etiqueta', o.etiqueta,
           'estado', o.estado,
           'mapeoSemantico', o.mapeo_semantico,
           'esValorBase', o.es_valor_base,
           'version', o.version,
           'creadoEn', to_char(o.creado_en at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'actualizadoEn', to_char(o.actualizado_en at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
         ) order by o.rn), '[]'::jsonb),
         (select n from total)
    into v_items, v_total
    from ordenada o
   where o.rn > (v_pagina - 1) * v_tamano
     and o.rn <= v_pagina * v_tamano;

  return jsonb_build_object(
    'items', v_items,
    'page', v_pagina,
    'pageSize', v_tamano,
    'total', v_total
  );
end;
$$;

-- RF-805 / RN-28 / CP-82: alta de catálogo. Siempre nace en borrador: solo
-- una activación explícita con mapeo válido lo publica (decisión v1).
create or replace function public.admin_crear_catalogo(
  p_tipo text,
  p_clave text,
  p_etiqueta text,
  p_mapeo_semantico text,
  p_accion_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.admin_exigir_actor();
  v_evento public.admin_audit_events%rowtype;
  v_fila public.catalog_entries%rowtype;
  v_solicitud jsonb;
  v_resultado jsonb;
begin
  if p_tipo is null or p_tipo not in ('categoria', 'estilo', 'ocasion') then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_clave is null or p_clave !~ '^[a-z0-9][a-z0-9_-]{1,39}$' then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_etiqueta is null or char_length(btrim(p_etiqueta)) < 1 or char_length(p_etiqueta) > 80 then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_mapeo_semantico is not null and char_length(p_mapeo_semantico) > 60 then
    raise exception 'VALIDATION_ERROR';
  end if;
  -- RN-28: solo categorías admiten un rol canónico real del motor; estilo y
  -- ocasión no llevan mapeo semántico.
  if nullif(btrim(coalesce(p_mapeo_semantico, '')), '') is not null then
    if p_tipo <> 'categoria' then
      raise exception 'VALIDATION_ERROR';
    end if;
    if btrim(p_mapeo_semantico) not in
       ('superior', 'inferior', 'vestido', 'calzado', 'chaqueta', 'accesorio', 'cartera') then
      raise exception 'VALIDATION_ERROR';
    end if;
  end if;
  if p_accion_id is null then
    raise exception 'VALIDATION_ERROR';
  end if;

  v_solicitud := jsonb_build_object(
    'tipo', p_tipo,
    'clave', p_clave,
    'etiqueta', p_etiqueta,
    'mapeoSemantico', nullif(btrim(coalesce(p_mapeo_semantico, '')), '')
  );

  select * into v_evento from public.admin_audit_events where accion_id = p_accion_id;
  if found then
    if v_evento.actor_user_id = v_actor
       and v_evento.tipo_accion = 'catalogo.crear'
       and v_evento.cambios->'solicitud' = v_solicitud then
      return v_evento.cambios->'resultado';
    end if;
    raise exception 'IDEMPOTENCY_CONFLICT';
  end if;

  begin
    insert into public.catalog_entries (tipo, clave, etiqueta, estado, mapeo_semantico)
    values (p_tipo, p_clave, btrim(p_etiqueta), 'borrador',
            nullif(btrim(coalesce(p_mapeo_semantico, '')), ''))
    returning * into v_fila;
  exception when unique_violation then
    raise exception 'CLAVE_DUPLICADA';
  end;

  v_resultado := jsonb_build_object(
    'id', v_fila.id,
    'tipo', v_fila.tipo,
    'clave', v_fila.clave,
    'etiqueta', v_fila.etiqueta,
    'estado', v_fila.estado,
    'mapeoSemantico', v_fila.mapeo_semantico,
    'esValorBase', v_fila.es_valor_base,
    'version', v_fila.version,
    'creadoEn', to_char(v_fila.creado_en at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'actualizadoEn', to_char(v_fila.actualizado_en at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
  );

  insert into public.admin_audit_events
    (accion_id, actor_user_id, tipo_accion, recurso_tipo, recurso_id, motivo_codigo, cambios)
  values
    (p_accion_id, v_actor, 'catalogo.crear', 'catalogo', v_fila.id, null,
     jsonb_build_object('solicitud', v_solicitud, 'resultado', v_resultado));

  return v_resultado;
end;
$$;

-- RF-806–807 / RN-28 / CP-81, CP-83–84, CP-90: edición y baja lógica.
-- Clave, tipo y es_valor_base son inmutables; un valor base no se desactiva
-- ni cambia de significado; desactivar no borra referencias históricas.
-- RN-28: el mapeo semántico solo se puede corregir mientras el valor está en
-- borrador. Un valor ya publicado (activo o inactivo) no se reinterpreta:
-- se crea un valor nuevo. RNF-34: `p_motivo_codigo` es un código cerrado.
create or replace function public.admin_actualizar_catalogo(
  p_tipo text,
  p_id uuid,
  p_etiqueta text,
  p_mapeo_semantico text,
  p_estado text,
  p_motivo_codigo text,
  p_version_esperada integer,
  p_accion_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.admin_exigir_actor();
  v_evento public.admin_audit_events%rowtype;
  v_fila public.catalog_entries%rowtype;
  v_estado_anterior text;
  v_mapeo_anterior text;
  v_mapeo_nuevo text;
  v_solicitud jsonb;
  v_resultado jsonb;
  v_motivo text;
begin
  if p_tipo is null or p_tipo not in ('categoria', 'estilo', 'ocasion') then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_id is null or p_accion_id is null then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_version_esperada is null or p_version_esperada < 1 then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_estado is not null and p_estado not in ('borrador', 'activo', 'inactivo') then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_etiqueta is not null and (char_length(btrim(p_etiqueta)) < 1 or char_length(p_etiqueta) > 80) then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_mapeo_semantico is not null and char_length(p_mapeo_semantico) > 60 then
    raise exception 'VALIDATION_ERROR';
  end if;
  -- RN-28: solo categorías admiten un rol canónico real del motor; estilo y
  -- ocasión no llevan mapeo semántico.
  if nullif(btrim(coalesce(p_mapeo_semantico, '')), '') is not null then
    if p_tipo <> 'categoria' then
      raise exception 'VALIDATION_ERROR';
    end if;
    if btrim(p_mapeo_semantico) not in
       ('superior', 'inferior', 'vestido', 'calzado', 'chaqueta', 'accesorio', 'cartera') then
      raise exception 'VALIDATION_ERROR';
    end if;
  end if;
  if p_motivo_codigo is not null
     and p_motivo_codigo not in ('solicitud_usuaria', 'inactividad', 'seguridad',
                                 'soporte', 'operacion_tecnica', 'otro') then
    raise exception 'VALIDATION_ERROR';
  end if;

  v_motivo := p_motivo_codigo;

  v_solicitud := jsonb_build_object(
    'tipo', p_tipo,
    'id', p_id,
    'etiqueta', p_etiqueta,
    'mapeoSemantico', p_mapeo_semantico,
    'estado', p_estado,
    'motivoCodigo', v_motivo,
    'versionEsperada', p_version_esperada
  );

  select * into v_evento from public.admin_audit_events where accion_id = p_accion_id;
  if found then
    if v_evento.actor_user_id = v_actor
       and v_evento.tipo_accion = 'catalogo.actualizar'
       and v_evento.cambios->'solicitud' = v_solicitud then
      return v_evento.cambios->'resultado';
    end if;
    raise exception 'IDEMPOTENCY_CONFLICT';
  end if;

  select * into v_fila
    from public.catalog_entries
   where id = p_id and tipo = p_tipo
   for update;
  if not found then
    raise exception 'NOT_FOUND';
  end if;

  if v_fila.version <> p_version_esperada then
    raise exception 'VERSION_CONFLICT' using detail = v_fila.version::text;
  end if;

  v_estado_anterior := v_fila.estado;
  v_mapeo_anterior := v_fila.mapeo_semantico;
  v_mapeo_nuevo := case
    when p_mapeo_semantico is null then v_fila.mapeo_semantico
    else nullif(btrim(p_mapeo_semantico), '')
  end;

  if v_fila.es_valor_base then
    if (p_estado is not null and p_estado <> 'activo')
       or (p_mapeo_semantico is not null and v_mapeo_nuevo is distinct from v_mapeo_anterior) then
      raise exception 'CATALOG_BASE_PROTECTED';
    end if;
  end if;

  -- RN-28: si el valor ya salió de borrador (activo o inactivo) su significado
  -- está publicado y no puede reinterpretarse: se crea un valor nuevo.
  if p_mapeo_semantico is not null
     and v_mapeo_nuevo is distinct from v_mapeo_anterior
     and v_fila.estado <> 'borrador' then
    raise exception 'CATALOG_MAPEO_PROTEGIDO';
  end if;

  if p_estado = 'activo' and v_mapeo_nuevo is null then
    -- Publicar exige mapeo semántico: sin él el valor no tiene significado
    -- aprobado para el motor (RF-805/806).
    raise exception 'VALIDATION_ERROR';
  end if;

  update public.catalog_entries
     set etiqueta = coalesce(btrim(p_etiqueta), etiqueta),
         mapeo_semantico = v_mapeo_nuevo,
         estado = coalesce(p_estado, estado),
         version = version + 1,
         actualizado_en = now()
   where id = p_id
   returning * into v_fila;

  v_resultado := jsonb_build_object(
    'id', v_fila.id,
    'tipo', v_fila.tipo,
    'clave', v_fila.clave,
    'etiqueta', v_fila.etiqueta,
    'estado', v_fila.estado,
    'mapeoSemantico', v_fila.mapeo_semantico,
    'esValorBase', v_fila.es_valor_base,
    'version', v_fila.version,
    'creadoEn', to_char(v_fila.creado_en at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'actualizadoEn', to_char(v_fila.actualizado_en at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
  );

  insert into public.admin_audit_events
    (accion_id, actor_user_id, tipo_accion, recurso_tipo, recurso_id, motivo_codigo, cambios)
  values
    (p_accion_id, v_actor, 'catalogo.actualizar', 'catalogo', v_fila.id, v_motivo,
     jsonb_build_object(
       'solicitud', v_solicitud,
       'estadoAnterior', v_estado_anterior,
       'versionResultante', v_fila.version,
       'resultado', v_resultado
     ));

  return v_resultado;
end;
$$;

-- CT-ADM-01 §9 / RNF-34: bootstrap técnico TRANSACCIONAL. Solo `service_role`
-- puede ejecutarla (revocada para anon/authenticated/public): nunca el panel.
-- La membresía y su auditoría se confirman o revierten JUNTAS. El actor es
-- nulo porque es una operación técnica sin sesión administrativa.
create or replace function public.admin_bootstrap_membresia(
  p_objetivo uuid,
  p_estado text,
  p_accion_id uuid,
  p_motivo_codigo text default 'operacion_tecnica'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_anterior text;
  v_motivo text := coalesce(nullif(btrim(p_motivo_codigo), ''), 'operacion_tecnica');
begin
  if p_objetivo is null or p_accion_id is null then
    raise exception 'VALIDATION_ERROR';
  end if;
  if p_estado is null or p_estado not in ('activo', 'revocado') then
    raise exception 'VALIDATION_ERROR';
  end if;
  if v_motivo not in ('solicitud_usuaria', 'inactividad', 'seguridad',
                      'soporte', 'operacion_tecnica', 'otro') then
    raise exception 'VALIDATION_ERROR';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_objetivo) then
    raise exception 'NOT_FOUND';
  end if;
  if exists (select 1 from public.admin_audit_events e where e.accion_id = p_accion_id) then
    raise exception 'IDEMPOTENCY_CONFLICT';
  end if;

  select m.estado into v_anterior from public.admin_memberships m where m.user_id = p_objetivo;

  -- Bifurcación explícita en lugar de INSERT ... ON CONFLICT: al revocar, la
  -- fila propuesta tendría concedido_en nulo y PostgreSQL valida el NOT NULL
  -- ANTES de resolver el conflicto (ERROR 23502 en integración real).
  if v_anterior is null then
    if p_estado = 'revocado' then
      -- No se inventa una concesión previa que no existe.
      raise exception 'NOT_FOUND';
    end if;
    insert into public.admin_memberships (user_id, estado, concedido_en, revocado_en, motivo_codigo)
    values (p_objetivo, 'activo', now(), null, v_motivo);
  else
    update public.admin_memberships
       set estado = p_estado,
           -- concedido_en se conserva siempre; solo se rellena si faltara.
           concedido_en = coalesce(concedido_en, now()),
           revocado_en = case when p_estado = 'revocado' then now() else null end,
           motivo_codigo = v_motivo
     where user_id = p_objetivo;
  end if;

  insert into public.admin_audit_events
    (accion_id, actor_user_id, tipo_accion, recurso_tipo, recurso_id, motivo_codigo, cambios)
  values
    (p_accion_id, null,
     case when p_estado = 'activo' then 'admin.bootstrap.conceder' else 'admin.bootstrap.revocar' end,
     'administrador', p_objetivo, v_motivo,
     jsonb_build_object('estadoAnterior', v_anterior, 'estadoResultante', p_estado));

  return jsonb_build_object('objetivo', p_objetivo, 'estado', p_estado, 'motivoCodigo', v_motivo);
end;
$$;

-- RF-808–809 / RN-30 / RNF-35 / CP-85–88: agregados operativos sin detalle
-- individual. El umbral de 5 cuentas contribuyentes se aplica en el servicio
-- Node (valor nulo + motivo), no aquí: esta función devuelve valor y número de
-- propietarios distintos por indicador. NUNCA acepta filtros por cuenta.
create or replace function public.admin_resumen_estadisticas(
  p_desde date,
  p_hasta date,
  p_zona text default 'America/Guayaquil'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.admin_exigir_actor();
  v_zona text := coalesce(nullif(btrim(p_zona), ''), 'America/Guayaquil');
  v_registradas bigint;
  v_activas bigint;
  v_suspendidas bigint;
  v_prendas_valor bigint;
  v_prendas_cuentas bigint;
  v_outfits_valor bigint;
  v_outfits_cuentas bigint;
  v_planes_valor bigint;
  v_planes_cuentas bigint;
  v_usos_valor bigint;
  v_usos_cuentas bigint;
begin
  if p_desde is null or p_hasta is null or p_desde > p_hasta or (p_hasta - p_desde) > 365 then
    raise exception 'VALIDATION_ERROR';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = v_zona) then
    raise exception 'VALIDATION_ERROR';
  end if;

  -- Cuentas: total actual, sin umbral (no son hábitos).
  select count(*) into v_registradas from auth.users;

  select count(*) filter (where coalesce(a.estado, 'active') = 'active'),
         count(*) filter (where a.estado = 'suspended')
    into v_activas, v_suspendidas
    from auth.users u
    left join public.account_access a on a.user_id = u.id;

  -- Inventario actual de prendas no archivadas (total actual, con umbral).
  select count(*), count(distinct g.user_id)
    into v_prendas_valor, v_prendas_cuentas
    from public.garments g
   where coalesce(g.activa, true);

  -- Outfits guardados por fecha de creación dentro del rango civil.
  select count(*), count(distinct s.user_id)
    into v_outfits_valor, v_outfits_cuentas
    from public.saved_outfits s
   where (s.created_at at time zone v_zona)::date between p_desde and p_hasta;

  -- Planificaciones vigentes por fecha planificada. Cancelar elimina la fila
  -- en el flujo actual (M6); si se añadiera baja lógica, ajustar aquí.
  select count(*), count(distinct pl.user_id)
    into v_planes_valor, v_planes_cuentas
    from public.outfit_plans pl
   where pl.fecha between p_desde and p_hasta;

  -- Usos confirmados por fecha civil de uso; corregir/deshacer ya actualiza
  -- la misma tabla de eventos (RN-12/RN-32).
  select count(*), count(distinct e.user_id)
    into v_usos_valor, v_usos_cuentas
    from public.outfit_usage_events e
   where e.fecha_uso between p_desde and p_hasta;

  return jsonb_build_object(
    'cuentasRegistradas', v_registradas,
    'cuentasActivas', v_activas,
    'cuentasSuspendidas', v_suspendidas,
    'prendasActivas', jsonb_build_object('valor', v_prendas_valor, 'contribuyentes', v_prendas_cuentas),
    'outfitsGuardados', jsonb_build_object('valor', v_outfits_valor, 'contribuyentes', v_outfits_cuentas),
    'planificacionesVigentes', jsonb_build_object('valor', v_planes_valor, 'contribuyentes', v_planes_cuentas),
    'usosConfirmados', jsonb_build_object('valor', v_usos_valor, 'contribuyentes', v_usos_cuentas)
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 5) Privilegios de funciones: mínimo privilegio.
--    Las funciones de cliente solo las ejecuta `authenticated`; `anon` y
--    `public` quedan revocados. Las auxiliares internas no se exponen.
-- ---------------------------------------------------------------------
revoke all on function public.es_cuenta_activa() from public, anon;
revoke all on function public.es_admin_activo() from public, anon;
revoke all on function public.admin_exigir_actor() from public, anon;
revoke all on function public.admin_correo_parcial(text) from public, anon;

grant execute on function public.es_cuenta_activa() to authenticated;
grant execute on function public.es_admin_activo() to authenticated;

revoke all on function public.admin_sesion_actual() from public, anon;
revoke all on function public.admin_listar_cuentas(text, integer, integer, text) from public, anon;
revoke all on function public.admin_actualizar_estado_cuenta(uuid, text, text, integer, uuid) from public, anon;
revoke all on function public.admin_listar_catalogos(text, text, text, integer, integer) from public, anon;
revoke all on function public.admin_crear_catalogo(text, text, text, text, uuid) from public, anon;
revoke all on function public.admin_actualizar_catalogo(text, uuid, text, text, text, text, integer, uuid) from public, anon;
revoke all on function public.admin_resumen_estadisticas(date, date, text) from public, anon;

grant execute on function public.admin_sesion_actual() to authenticated;
grant execute on function public.admin_listar_cuentas(text, integer, integer, text) to authenticated;
grant execute on function public.admin_actualizar_estado_cuenta(uuid, text, text, integer, uuid) to authenticated;
grant execute on function public.admin_listar_catalogos(text, text, text, integer, integer) to authenticated;
grant execute on function public.admin_crear_catalogo(text, text, text, text, uuid) to authenticated;
grant execute on function public.admin_actualizar_catalogo(text, uuid, text, text, text, text, integer, uuid) to authenticated;
grant execute on function public.admin_resumen_estadisticas(date, date, text) to authenticated;

-- Bootstrap técnico: SOLO `service_role`. Ningún cliente (anon/authenticated)
-- puede conceder o revocar administradoras; no hay endpoint público.
revoke all on function public.admin_bootstrap_membresia(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_bootstrap_membresia(uuid, text, uuid, text) to service_role;

-- =====================================================================
-- LÍMITES CONOCIDOS (NO declarar CP aprobados por este archivo):
-- * No se aplica a Supabase real en TASK-122: CP-73–90 con base de datos
--   real quedan NO EJECUTADOS o PARCIALES según la evidencia Node.
-- * La suspensión en RLS de las tablas existentes y en Storage sigue
--   pendiente: CP-78 NO se declara aprobado.
-- * La migración de catálogos desde las etiquetas text[] del PDF no se
--   resuelve aquí (decisión abierta del contrato §11).
-- * Retención de auditoría y de URLs firmadas: pendientes de decisión.
-- =====================================================================
