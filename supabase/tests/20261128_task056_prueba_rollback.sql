-- =====================================================================
-- TASK-056 — PRUEBA DE MIGRACIÓN DENTRO DE TRANSACCIÓN REVERTIDA.
-- ESTADO: PROPUESTA, NO EJECUTADA CONTRA SUPABASE REAL.
-- Uso previsto: psql local / entorno efímero autorizado. Todo lo que se
-- crea aquí desaparece con ROLLBACK; no hay datos de usuarias ni secretos.
-- `\ir` es un meta-comando de psql: requiere ejecutar este archivo con psql.
-- =====================================================================

\set ON_ERROR_STOP on
begin;

\ir ../migrations/20261128_task056_historial_m6.sql

-- Datos SINTÉTICOS: usuaria A y B, un guardado de A, un evento, un plan.
-- Ningún correo, foto, JWT ni dato real.
do $$
declare
  uid_a uuid := '00000000-0000-0000-0000-00000000000a';
  uid_b uuid := '00000000-0000-0000-0000-00000000000b';
  outfit_a uuid;
  evento_a uuid;
  plan_a uuid;
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000001', uid_a, 'authenticated', 'authenticated',
          'sintetica-a@example.invalid', '', now(), now()),
         ('00000000-0000-0000-0000-000000000001', uid_b, 'authenticated', 'authenticated',
          'sintetica-b@example.invalid', '', now(), now());

  insert into public.profiles (id) values (uid_a), (uid_b);
  insert into public.saved_outfits (user_id, criterios, sugerencias)
  values (uid_a, '{"ocasion":"trabajo","clima":"calido"}'::jsonb,
          '{"maquillaje":{"look":"natural"}}'::jsonb)
  returning id into outfit_a;

  insert into public.outfit_usage_events (user_id, outfit_id, fecha_uso, firma_prendas, garment_ids, metadatos)
  values (uid_a, outfit_a, date '2026-11-20', 'superior:g1:0|inferior:g2:0',
          array['g1','g2'], '{"solicitudId":"s-1","sugerencias":{"maquillaje":{"look":"natural"}}}'::jsonb)
  returning id into evento_a;

  insert into public.outfit_plans (user_id, outfit_id, fecha, firma_prendas, metadatos)
  values (uid_a, outfit_a, date '2026-12-01', 'superior:g1:0|inferior:g2:0', '{}'::jsonb)
  returning id into plan_a;

  -- 1) Default del umbral y rango CHECK.
  if (select repeticion_umbral_dias from public.profiles where id = uid_a) <> 7 then
    raise exception 'TASK-056: default de umbral incorrecto';
  end if;
  update public.profiles set repeticion_umbral_dias = 14 where id = uid_a;
  begin
    update public.profiles set repeticion_umbral_dias = 9 where id = uid_a;
    raise exception 'TASK-056: CHECK de umbral no rechazó 9';
  exception when check_violation then null;
  end;

  -- 2) Un uso por día: repetir la misma clave debe fallar.
  begin
    insert into public.outfit_usage_events (user_id, outfit_id, fecha_uso)
    values (uid_a, outfit_a, date '2026-11-20');
    raise exception 'TASK-056: UNIQUE (user_id, outfit_id, fecha_uso) no actuó';
  exception when unique_violation then null;
  end;

  -- 3) Fechas distintas SÍ se permiten (RF-604).
  insert into public.outfit_usage_events (user_id, outfit_id, fecha_uso)
  values (uid_a, outfit_a, date '2026-11-21');

  -- 4) solicitudId repetido también se rechaza (doble toque con otra fecha).
  begin
    insert into public.outfit_usage_events (user_id, outfit_id, fecha_uso, metadatos)
    values (uid_a, outfit_a, date '2026-11-22', '{"solicitudId":"s-1"}'::jsonb);
    raise exception 'TASK-056: UNIQUE parcial de solicitudId no actuó';
  exception when unique_violation then null;
  end;

  -- 5) FK RESTRICT: no se puede borrar el guardado referenciado.
  begin
    delete from public.saved_outfits where id = outfit_a;
    raise exception 'TASK-056: FK RESTRICT no protegió la trazabilidad';
  exception when foreign_key_violation then null;
  end;

  -- 6) Planes: única fecha por outfit y FDR (no cuentan como uso).
  begin
    insert into public.outfit_plans (user_id, outfit_id, fecha)
    values (uid_a, outfit_a, date '2026-12-01');
    raise exception 'TASK-056: UNIQUE de plan no actuó';
  exception when unique_violation then null;
  end;
  if (select count(*) from public.outfit_usage_events) <> 2 then
    raise exception 'TASK-056: los planes generaron usos';
  end if;

  raise notice 'TASK-056: comprobaciones de migración superadas (se revertirán)';
end $$;

-- La reversión se comprueba con el archivo de rollback dentro de la misma
-- transacción, si el entorno local lo permite:
-- \ir ../migrations/20261128_task056_historial_m6_rollback.sql

rollback;

-- Después del ROLLBACK: 0 tablas nuevas, 0 filas sintéticas y el esquema
-- original intacto. NO se ejecuta contra Supabase real sin autorización.
