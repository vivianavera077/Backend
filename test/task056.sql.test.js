require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/**
 * TASK-056 — comprobación ESTÁTICA del SQL propuesto.
 * Este bloque NO conecta con Supabase, NO ejecuta SQL y NO aplica migraciones:
 * solo verifica que los archivos propuestos contienen las garantías exigidas.
 * La ejecución real sigue pendiente de autorización.
 */

const raiz = path.join(__dirname, '..', 'supabase');
const leer = (...partes) => fs.readFileSync(path.join(raiz, ...partes), 'utf8');

const migracion = leer('migrations', '20261128_task056_historial_m6.sql');
const rollback = leer('migrations', '20261128_task056_historial_m6_rollback.sql');
const respaldo = leer('backup', '20261128_task056_respaldo_pre_migracion.sql');
const prueba = leer('tests', '20261128_task056_prueba_rollback.sql');
const readme = leer('README.md');

test('TASK-056 SQL: migración propuesta con tablas, columna y constraints exigidos', () => {
  for (const fragmento of [
    'create table if not exists public.outfit_usage_events',
    'create table if not exists public.outfit_plans',
    'add column if not exists repeticion_umbral_dias smallint not null default 7',
    'check (repeticion_umbral_dias in (3, 7, 14, 30))',
    'constraint outfit_usage_evento_unico unique (user_id, outfit_id, fecha_uso)',
    'constraint outfit_plan_unico unique (user_id, outfit_id, fecha)',
    'references public.saved_outfits(id) on delete restrict',
    'outfit_usage_evento_solicitud_unico',
    'outfit_plan_solicitud_unico',
    'create index if not exists outfit_usage_evento_usuario_fecha_idx',
    'create index if not exists outfit_plan_usuario_fecha_idx',
  ]) {
    assert.ok(migracion.includes(fragmento), `falta en la migración: ${fragmento}`);
  }
  assert.ok(migracion.includes('metadatos->>\'solicitudId\''), 'idempotencia por solicitudId');
  assert.ok(migracion.includes('firma_prendas') && migracion.includes('garment_ids')
    && migracion.includes('metadatos'), 'instantánea en eventos y planes');
});

test('TASK-056 SQL: RLS por auth.uid() con USING y WITH CHECK, sin atajos peligrosos', () => {
  assert.ok(migracion.includes('enable row level security'));
  assert.equal((migracion.match(/to authenticated/g) || []).length >= 8, true);
  assert.ok(migracion.includes('using ((select auth.uid()) = user_id)'));
  assert.ok(migracion.includes('with check ((select auth.uid()) = user_id)'));
  assert.ok(migracion.includes('for update to authenticated'));
  assert.ok(migracion.includes('revoke all on public.outfit_usage_events from anon'));
  for (const prohibido of ['security definer', 'service_role', 'to anon', 'create view']) {
    assert.equal(migracion.toLowerCase().includes(prohibido), false, `no debe aparecer: ${prohibido}`);
  }
});

test('TASK-056 SQL: reversión y respaldo verificable sin datos reales', () => {
  for (const fragmento of [
    'drop policy if exists', 'drop index if exists',
    'drop table if exists public.outfit_usage_events cascade',
    'drop table if exists public.outfit_plans cascade',
    'drop column if exists repeticion_umbral_dias',
  ]) {
    assert.ok(rollback.includes(fragmento), `falta en la reversión: ${fragmento}`);
  }
  assert.ok(respaldo.includes('count(*)') && respaldo.includes('md5('), 'conteos y huellas');
  assert.ok(respaldo.includes('copy (') && respaldo.includes('<RUTA_LOCAL_AUTORIZADA>'));
  assert.equal(/[\w.+-]+@[\w.-]+\.\w{2,}/.test(respaldo), false, 'sin correos reales en el respaldo');
  assert.ok(readme.includes('NO EJECUTADA'));
});

test('TASK-056 SQL: prueba sintética dentro de BEGIN … ROLLBACK, nunca contra datos reales', () => {
  assert.ok(prueba.trimStart().toLowerCase().startsWith('--'));
  assert.ok(/\bbegin;/.test(prueba));
  assert.ok(/\brollback;/.test(prueba));
  assert.ok(prueba.includes('\\ir ../migrations/'));
  assert.ok(prueba.includes('@example.invalid'), 'solo usuarias sintéticas');
  assert.equal(/\bcommit;/.test(prueba), false, 'la prueba siempre se revierte');
  assert.ok(prueba.includes('foreign_key_violation'), 'verifica FK RESTRICT');
  assert.ok(prueba.includes('unique_violation'), 'verifica UNIQUE');
});
