-- =====================================================================
-- TASK-122 — PRUEBA DE LA MIGRACIÓN ADMINISTRATIVA DENTRO DE TRANSACCIÓN.
-- ESTADO: PROPUESTA, NO EJECUTADA CONTRA SUPABASE REAL.
-- Uso previsto: psql local / entorno efímero autorizado con la extensión
-- pgcrypto disponible. Todo se revierte con ROLLBACK; solo datos sintéticos.
-- `\ir` es un meta-comando de psql: ejecutar este archivo con psql.
-- =====================================================================

\set ON_ERROR_STOP on
begin;

\ir ../migrations/20261206_task122_admin_web.sql

-- Datos SINTÉTICOS: dos administradoras, una usuaria normal y una suspendida.
-- Ningún correo real, foto, JWT ni dato de persona.
do $$
declare
  uid_admin_a uuid := '00000000-0000-0000-0000-00000000a001';
  uid_admin_b uuid := '00000000-0000-0000-0000-00000000a002';
  uid_normal uuid := '00000000-0000-0000-0000-00000000a003';
  uid_suspendida uuid := '00000000-0000-0000-0000-00000000a004';
  uid_admin_c uuid := '00000000-0000-0000-0000-00000000a005';
  uid_bootstrap uuid := '00000000-0000-0000-0000-00000000a006';
  accion_1 uuid := '00000000-0000-0000-0000-00000000b001';
  accion_2 uuid := '00000000-0000-0000-0000-00000000b002';
  accion_3 uuid := '00000000-0000-0000-0000-00000000b003';
  accion_4 uuid := '00000000-0000-0000-0000-00000000b004';
  catalogo_base uuid;
  catalogo_nuevo uuid;
  resultado jsonb;
  resultado_repetido jsonb;
  resumen jsonb;
  outfit_a uuid;
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at, raw_user_meta_data)
  values
    ('00000000-0000-0000-0000-000000000001', uid_admin_a, 'authenticated', 'authenticated',
     'admin-a@example.invalid', '', now(), now(), '{"nombre":"Admin A"}'::jsonb),
    ('00000000-0000-0000-0000-000000000001', uid_admin_b, 'authenticated', 'authenticated',
     'admin-b@example.invalid', '', now(), now(), '{"nombre":"Admin B"}'::jsonb),
    ('00000000-0000-0000-0000-000000000001', uid_normal, 'authenticated', 'authenticated',
     'normal@example.invalid', '', now(), now(), '{"nombre":"Normal"}'::jsonb),
    ('00000000-0000-0000-0000-000000000001', uid_suspendida, 'authenticated', 'authenticated',
     'x@example.invalid', '', now(), now(), '{}'::jsonb),
    ('00000000-0000-0000-0000-000000000001', uid_admin_c, 'authenticated', 'authenticated',
     'admin-c@example.invalid', '', now(), now(), '{}'::jsonb),
    ('00000000-0000-0000-0000-000000000001', uid_bootstrap, 'authenticated', 'authenticated',
     'bootstrap@example.invalid', '', now(), now(), '{}'::jsonb);

  insert into public.admin_memberships (user_id, estado)
  values (uid_admin_a, 'activo'), (uid_admin_b, 'activo'), (uid_admin_c, 'activo');

  insert into public.account_access (user_id, estado)
  values (uid_suspendida, 'suspended');

  -- 1) Sin membresía: acceso denegado (CP-75).
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', uid_normal, 'role', 'authenticated')::text, true);
  begin
    perform public.admin_sesion_actual();
    raise exception 'TASK-122: una usuaria normal accedió al panel';
  exception when others then
    if sqlerrm <> 'ADMIN_ACCESS_DENIED' then raise; end if;
  end;

  -- 2) Cuenta suspendida: bloqueada aunque tenga membresía (CP-78 en API).
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', uid_suspendida, 'role', 'authenticated')::text, true);
  begin
    perform public.admin_sesion_actual();
    raise exception 'TASK-122: una cuenta suspendida accedió';
  exception when others then
    if sqlerrm <> 'ACCOUNT_SUSPENDED' then raise; end if;
  end;

  -- 3) Sesión de administradora activa: correo parcial, nunca completo.
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', uid_admin_a, 'role', 'authenticated')::text, true);
  resultado := public.admin_sesion_actual();
  if resultado->>'correoParcial' <> 'a***@example.invalid' then
    raise exception 'TASK-122: correo parcial incorrecto: %', resultado->>'correoParcial';
  end if;
  if resultado->>'correoParcial' like '%admin-a%' then
    raise exception 'TASK-122: se filtró el correo completo';
  end if;

  -- 4) Listado: sin correo completo y con versión por cuenta.
  resultado := public.admin_listar_cuentas(null, 1, 20, 'fechaAlta_desc');
  if (resultado->>'total')::int < 5 then
    raise exception 'TASK-122: total de cuentas inesperado';
  end if;
  if resultado::text like '%normal@example.invalid%' then
    raise exception 'TASK-122: el listado filtró un correo completo';
  end if;

  -- 5) Autosuspensión bloqueada (CP-80).
  begin
    perform public.admin_actualizar_estado_cuenta(uid_admin_a, 'suspended', 'soporte', 1, accion_1);
    raise exception 'TASK-122: la autosuspensión no se bloqueó';
  exception when others then
    if sqlerrm <> 'SELF_SUSPENSION' then raise; end if;
  end;

  -- 6) Versión obsoleta: conflicto sin escribir (CP-90).
  begin
    perform public.admin_actualizar_estado_cuenta(uid_normal, 'suspended', 'soporte', 99, accion_1);
    raise exception 'TASK-122: la versión obsoleta no produjo conflicto';
  exception when others then
    if sqlerrm <> 'VERSION_CONFLICT' then raise; end if;
  end;

  -- 7) Suspensión válida + idempotencia: repetir no duplica auditoría.
  resultado := public.admin_actualizar_estado_cuenta(uid_normal, 'suspended', 'soporte', 1, accion_1);
  if resultado->>'estadoAcceso' <> 'suspended' or (resultado->>'version')::int <> 2 then
    raise exception 'TASK-122: resultado de suspensión inesperado: %', resultado;
  end if;
  resultado_repetido := public.admin_actualizar_estado_cuenta(uid_normal, 'suspended', 'soporte', 1, accion_1);
  if resultado_repetido <> resultado then
    raise exception 'TASK-122: el reintento idempotente devolvió otro resultado';
  end if;
  if (select count(*) from public.admin_audit_events where accion_id = accion_1) <> 1 then
    raise exception 'TASK-122: la auditoría se duplicó';
  end if;

  -- 8) Mismo accion_id con datos distintos: conflicto.
  begin
    perform public.admin_actualizar_estado_cuenta(uid_normal, 'active', 'soporte', 2, accion_1);
    raise exception 'TASK-122: se reutilizó accion_id con otros datos';
  exception when others then
    if sqlerrm <> 'IDEMPOTENCY_CONFLICT' then raise; end if;
  end;

  -- 9) Reactivar conserva la versión incremental y no toca datos (CP-79 API).
  resultado := public.admin_actualizar_estado_cuenta(uid_normal, 'active', 'soporte', 2, accion_2);
  if resultado->>'estadoAcceso' <> 'active' or (resultado->>'version')::int <> 3 then
    raise exception 'TASK-122: reactivación inesperada: %', resultado;
  end if;

  -- 10) Último administrador: con A, B y C activos se suspende a B y C;
  --     suspender a A debe fallar.
  perform public.admin_actualizar_estado_cuenta(uid_admin_b, 'suspended', 'soporte', 1, accion_3);
  perform public.admin_actualizar_estado_cuenta(uid_admin_c, 'suspended', 'soporte', 1, accion_4);
  begin
    perform public.admin_actualizar_estado_cuenta(uid_admin_a, 'suspended', 'soporte', 1,
      '00000000-0000-0000-0000-00000000b005');
    raise exception 'TASK-122: se suspendió al último administrador';
  exception when others then
    if sqlerrm <> 'LAST_ADMIN' then raise; end if;
  end;

  -- 11) Catálogos: alta en borrador, clave duplicada y base protegida.
  resultado := public.admin_crear_catalogo('categoria', 'prueba-x', 'Prueba X', 'superior',
    '00000000-0000-0000-0000-00000000c001');
  catalogo_nuevo := (resultado->>'id')::uuid;
  if resultado->>'estado' <> 'borrador' then
    raise exception 'TASK-122: el alta no nació en borrador';
  end if;
  begin
    perform public.admin_crear_catalogo('categoria', 'prueba-x', 'Otra', null,
      '00000000-0000-0000-0000-00000000c002');
    raise exception 'TASK-122: se permitió una clave duplicada';
  exception when others then
    if sqlerrm <> 'CLAVE_DUPLICADA' then raise; end if;
  end;

  insert into public.catalog_entries (tipo, clave, etiqueta, estado, mapeo_semantico, es_valor_base)
  values ('categoria', 'blusa-base', 'Blusa', 'activo', 'superior', true)
  returning id into catalogo_base;

  begin
    perform public.admin_actualizar_catalogo('categoria', catalogo_base, null, null, 'inactivo',
      'soporte', 1, '00000000-0000-0000-0000-00000000c003');
    raise exception 'TASK-122: se desactivó un valor base';
  exception when others then
    if sqlerrm <> 'CATALOG_BASE_PROTECTED' then raise; end if;
  end;

  -- 12) Edición de un valor adicional: versión e idempotencia.
  resultado := public.admin_actualizar_catalogo('categoria', catalogo_nuevo, 'Prueba X2', 'superior',
    'activo', 'soporte', 1, '00000000-0000-0000-0000-00000000c004');
  if resultado->>'estado' <> 'activo' or (resultado->>'version')::int <> 2 then
    raise exception 'TASK-122: edición de catálogo inesperada: %', resultado;
  end if;
  resultado_repetido := public.admin_actualizar_catalogo('categoria', catalogo_nuevo, 'Prueba X2', 'superior',
    'activo', 'soporte', 1, '00000000-0000-0000-0000-00000000c004');
  if resultado_repetido <> resultado then
    raise exception 'TASK-122: reintento de catálogo no idempotente';
  end if;

  -- 13) Agregados: guardar no es usar; el rango filtra por fecha civil.
  insert into public.saved_outfits (user_id, criterios, sugerencias)
  values (uid_normal, '{}'::jsonb, '{}'::jsonb)
  returning id into outfit_a;

  insert into public.outfit_usage_events (user_id, outfit_id, fecha_uso, firma_prendas, garment_ids, metadatos)
  values (uid_normal, outfit_a, date '2026-12-01', 'superior:g1:0', array['g1'], '{}'::jsonb);

  insert into public.outfit_plans (user_id, outfit_id, fecha, firma_prendas, metadatos)
  values (uid_normal, outfit_a, date '2026-12-02', 'superior:g1:0', '{}'::jsonb);

  resumen := public.admin_resumen_estadisticas(date '2026-12-01', date '2026-12-01', 'America/Guayaquil');
  if (resumen->'usosConfirmados'->>'valor')::int <> 1 then
    raise exception 'TASK-122: usos del rango incorrectos: %', resumen;
  end if;
  if (resumen->'planificacionesVigentes'->>'valor')::int <> 0 then
    raise exception 'TASK-122: un plan contó como uso';
  end if;
  if (resumen->'outfitsGuardados'->>'valor')::int <> 1 then
    raise exception 'TASK-122: outfits guardados del rango incorrectos';
  end if;
  begin
    perform public.admin_resumen_estadisticas(date '2026-01-01', date '2027-01-02', 'America/Guayaquil');
    raise exception 'TASK-122: se aceptó un rango mayor de 366 días';
  exception when others then
    if sqlerrm <> 'VALIDATION_ERROR' then raise; end if;
  end;

  -- 14) RNF-34: el motivo es un código cerrado; un código inválido se rechaza
  --     y el texto libre con correo nunca se almacena.
  begin
    perform public.admin_actualizar_estado_cuenta(uid_normal, 'suspended',
      'contacto ana@example.invalid', 3, '00000000-0000-0000-0000-0000000000e001');
    raise exception 'TASK-122: se aceptó un motivo de texto libre';
  exception when others then
    if sqlerrm <> 'VALIDATION_ERROR' then raise; end if;
  end;
  if exists (select 1 from public.admin_audit_events where motivo_codigo like '%@%') then
    raise exception 'TASK-122: la auditoría guardó un correo';
  end if;

  -- 15) Idempotencia incluye el código de motivo: mismo accion_id con otro
  --     motivo normalizado es conflicto (CP-90).
  begin
    perform public.admin_actualizar_estado_cuenta(uid_normal, 'suspended',
      'seguridad', 1, accion_1);
    raise exception 'TASK-122: se ignoró el motivo distinto en accion_id repetido';
  exception when others then
    if sqlerrm <> 'IDEMPOTENCY_CONFLICT' then raise; end if;
  end;

  -- 16) RN-28: un valor ya publicado no se reinterpreta; en borrador sí.
  begin
    perform public.admin_actualizar_catalogo('categoria', catalogo_nuevo, null, 'inferior',
      null, 'soporte', 2, '00000000-0000-0000-0000-0000000000e002');
    raise exception 'TASK-122: se reinterpretó un catálogo publicado';
  exception when others then
    if sqlerrm <> 'CATALOG_MAPEO_PROTEGIDO' then raise; end if;
  end;
  resultado := public.admin_crear_catalogo('categoria', 'borrador-mapa', 'Borrador',
    'superior', '00000000-0000-0000-0000-0000000000e003');
  resultado := public.admin_actualizar_catalogo('categoria', (resultado->>'id')::uuid, null,
    'inferior', null, 'soporte', 1, '00000000-0000-0000-0000-0000000000e004');
  if resultado->>'mapeoSemantico' <> 'inferior' then
    raise exception 'TASK-122: no se pudo corregir el mapeo en borrador';
  end if;

  -- 17) Bootstrap técnico transaccional (solo service_role): concede y audita.
  resultado := public.admin_bootstrap_membresia(uid_bootstrap, 'activo',
    '00000000-0000-0000-0000-0000000000f001', 'operacion_tecnica');
  if (select estado from public.admin_memberships where user_id = uid_bootstrap) <> 'activo' then
    raise exception 'TASK-122: el bootstrap no concedió la membresía';
  end if;
  if (select count(*) from public.admin_audit_events where accion_id = '00000000-0000-0000-0000-0000000000f001') <> 1 then
    raise exception 'TASK-122: el bootstrap no auditó';
  end if;

  -- 18) Si la auditoría falla, la membresía se revierte con ella (RNF-34).
  create or replace function public.test122_fallo_auditoria() returns trigger
  language plpgsql as $temp$
  begin
    raise exception 'fallo de auditoría sintético';
  end;
  $temp$;
  create trigger test122_fallo_auditoria before insert on public.admin_audit_events
    for each row execute function public.test122_fallo_auditoria();
  begin
    perform public.admin_bootstrap_membresia(uid_bootstrap, 'revocado',
      '00000000-0000-0000-0000-0000000000f002', 'seguridad');
    raise exception 'TASK-122: el bootstrap no falló';
  exception when others then
    if sqlerrm not like '%fallo de auditoría sintético%' then raise; end if;
  end;
  drop trigger test122_fallo_auditoria on public.admin_audit_events;
  drop function public.test122_fallo_auditoria();
  if (select estado from public.admin_memberships where user_id = uid_bootstrap) <> 'activo' then
    raise exception 'TASK-122: la membresía no se revirtió al fallar la auditoría';
  end if;

  -- 18-bis) Revocación real de una membresía existente: conserva concedido_en,
  --         cambia el estado y audita (caso del ERROR 23502 en integración).
  declare
    v_concedido timestamptz;
  begin
    select concedido_en into v_concedido from public.admin_memberships where user_id = uid_bootstrap;
    resultado := public.admin_bootstrap_membresia(uid_bootstrap, 'revocado',
      '00000000-0000-0000-0000-0000000000f003', 'seguridad');
    if (select estado from public.admin_memberships where user_id = uid_bootstrap) <> 'revocado' then
      raise exception 'TASK-122: la revocación no cambió el estado';
    end if;
    if (select concedido_en from public.admin_memberships where user_id = uid_bootstrap) is distinct from v_concedido then
      raise exception 'TASK-122: la revocación alteró concedido_en';
    end if;
    if (select revocado_en from public.admin_memberships where user_id = uid_bootstrap) is null then
      raise exception 'TASK-122: la revocación no registró revocado_en';
    end if;
    if (select count(*) from public.admin_audit_events where accion_id = '00000000-0000-0000-0000-0000000000f003') <> 1 then
      raise exception 'TASK-122: la revocación no auditó';
    end if;
  end;

  -- 19) RN-28: el mapeo semántico solo admite roles canónicos de categoría;
  --     estilo y ocasión no llevan mapeo.
  begin
    perform public.admin_crear_catalogo('categoria', 'mapa-malo', 'Mapa malo', 'inventado',
      '00000000-0000-0000-0000-0000000000a901');
    raise exception 'TASK-122: se aceptó un mapeo no canónico';
  exception when others then
    if sqlerrm <> 'VALIDATION_ERROR' then raise; end if;
  end;
  begin
    perform public.admin_crear_catalogo('estilo', 'mapa-estilo', 'Mapa estilo', 'superior',
      '00000000-0000-0000-0000-0000000000a902');
    raise exception 'TASK-122: se aceptó mapeo en estilo';
  exception when others then
    if sqlerrm <> 'VALIDATION_ERROR' then raise; end if;
  end;
  begin
    perform public.admin_crear_catalogo('ocasion', 'mapa-ocasion', 'Mapa ocasión', 'vestido',
      '00000000-0000-0000-0000-0000000000a903');
    raise exception 'TASK-122: se aceptó mapeo en ocasión';
  exception when others then
    if sqlerrm <> 'VALIDATION_ERROR' then raise; end if;
  end;
  resultado := public.admin_crear_catalogo('categoria', 'mapa-ok', 'Mapa ok', 'cartera',
    '00000000-0000-0000-0000-0000000000a904');
  if resultado->>'mapeoSemantico' <> 'cartera' then
    raise exception 'TASK-122: no se aceptó un rol canónico real';
  end if;
  begin
    perform public.admin_actualizar_catalogo('categoria', (resultado->>'id')::uuid, null, 'inventado',
      null, 'soporte', 1, '00000000-0000-0000-0000-0000000000a905');
    raise exception 'TASK-122: se aceptó mapeo inválido en edición';
  exception when others then
    if sqlerrm <> 'VALIDATION_ERROR' then raise; end if;
  end;

  -- 20) Privilegios mínimos de cliente. RLS sigue siendo la segunda capa.
  if has_table_privilege('authenticated', 'public.account_access', 'SELECT') is not true
     or has_table_privilege('authenticated', 'public.admin_memberships', 'SELECT') is not true
     or has_table_privilege('authenticated', 'public.catalog_entries', 'SELECT') is not true then
    raise exception 'TASK-122: falta la lectura mínima de authenticated';
  end if;
  if has_table_privilege('authenticated', 'public.account_access', 'INSERT')
     or has_table_privilege('authenticated', 'public.account_access', 'UPDATE')
     or has_table_privilege('authenticated', 'public.account_access', 'DELETE')
     or has_table_privilege('authenticated', 'public.catalog_entries', 'INSERT')
     or has_table_privilege('authenticated', 'public.admin_memberships', 'UPDATE') then
    raise exception 'TASK-122: authenticated conserva escritura administrativa';
  end if;
  if has_table_privilege('authenticated', 'public.admin_audit_events', 'SELECT')
     or has_table_privilege('authenticated', 'public.admin_audit_events', 'INSERT') then
    raise exception 'TASK-122: authenticated accede a la auditoría';
  end if;
  if has_table_privilege('anon', 'public.account_access', 'SELECT')
     or has_table_privilege('anon', 'public.catalog_entries', 'SELECT')
     or has_table_privilege('anon', 'public.admin_audit_events', 'SELECT') then
    raise exception 'TASK-122: anon conserva privilegios';
  end if;

  raise notice 'TASK-122: comprobaciones de migración superadas (se revertirán)';
end $$;

-- La reversión puede comprobarse en un entorno local descomentando:
-- \ir ../migrations/20261206_task122_admin_web_rollback.sql

rollback;

-- Después del ROLLBACK: 0 tablas/funciones TASK-122, 0 filas sintéticas y el
-- esquema original intacto. NO se ejecuta contra Supabase real sin
-- autorización específica y aprobación académica registrada.
