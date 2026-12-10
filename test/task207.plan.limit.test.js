'use strict';

/**
 * TASK-207 — el plan no puede fijarse antes del plazo de repetición.
 *
 * Puerto simulado (SIN RED): imita el filtrado por propietario de Supabase.
 * El umbral y los usos son datos sintéticos; nunca se usan cuentas reales.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createHistoryService } = require('../src/services/history.service');
const { crearEstado, outfitGuardado, createHistoryFakePort } = require('./support/historyFake');

const USER_A = 'task207-a';
const USER_B = 'task207-b';
const HOY = '2026-11-21';

const eventoUso = (id, userId, fechaUso, outfitId = 'outfit-1') => ({
  id,
  user_id: userId,
  outfit_id: outfitId,
  fecha_uso: fechaUso,
  firma_prendas: '',
  garment_ids: ['g1', 'g2', 'g3'],
  metadatos: {},
  creado_en: '2026-11-20T10:00:00.000Z',
});

function setup({ umbral, usos = [], usuario = USER_A } = {}) {
  const estado = crearEstado();
  estado.guardados.push(outfitGuardado('outfit-1', usuario));
  if (umbral !== undefined) {
    estado.perfiles.push({ user_id: usuario, repeticion_umbral_dias: umbral });
  }
  usos.forEach((fechaUso, indice) => {
    estado.eventos.push(eventoUso(`ev-${indice + 1}`, usuario, fechaUso));
  });
  const port = createHistoryFakePort(estado);
  return { estado, port, history: createHistoryService({ port }) };
}

const planificar = (history, fecha, extra = {}, userId = USER_A) =>
  history.crearPlan(userId, { outfitId: 'outfit-1', fecha, hoy: HOY, ...extra });

test('TASK-207: plan antes del límite se rechaza con mensaje y fecha mínima', async () => {
  const { estado, history } = setup({ umbral: 7, usos: ['2026-11-20'] });
  await assert.rejects(
    () => planificar(history, '2026-11-26'),
    (error) => {
      assert.equal(error.code, 'PLAN_ANTES_DEL_LIMITE');
      assert.equal(error.status, 409);
      assert.match(error.message, /2026-11-27/);
      // Mensaje para la usuaria: sin IDs internos ni detalles técnicos.
      assert.doesNotMatch(error.message, /outfit-1|ev-1|task207|user_id|SQL/i);
      return true;
    },
  );
  assert.equal(estado.planes.length, 0);
});

test('TASK-207: en el límite exacto o después se acepta', async () => {
  const { estado, history } = setup({ umbral: 7, usos: ['2026-11-20'] });

  const enLimite = await planificar(history, '2026-11-27', { solicitudId: 'limite' });
  assert.equal(enLimite.duplicado, false);
  assert.equal(enLimite.plan.fecha, '2026-11-27');

  const despues = await planificar(history, '2026-11-28', { solicitudId: 'despues' });
  assert.equal(despues.duplicado, false);
  assert.equal(estado.planes.length, 2);
});

test('TASK-207: sin uso previo no se bloquea', async () => {
  const { estado, history } = setup({ umbral: 30 });
  const creado = await planificar(history, '2026-11-22');
  assert.equal(creado.duplicado, false);
  assert.equal(estado.planes.length, 1);
});

test('TASK-207: umbral 3/7/14/30 fija la fecha mínima (límite incluido)', async () => {
  const casos = [
    { umbral: 3, antes: '2026-11-22', minimo: '2026-11-23' },
    { umbral: 7, antes: '2026-11-26', minimo: '2026-11-27' },
    { umbral: 14, antes: '2026-12-03', minimo: '2026-12-04' },
    { umbral: 30, antes: '2026-12-19', minimo: '2026-12-20' },
  ];
  for (const { umbral, antes, minimo } of casos) {
    const { history } = setup({ umbral, usos: ['2026-11-20'] });
    await assert.rejects(
      () => planificar(history, antes, { solicitudId: `antes-${umbral}` }),
      (error) => error.code === 'PLAN_ANTES_DEL_LIMITE' && error.message.includes(minimo),
      `umbral ${umbral}: ${antes} debe rechazarse`,
    );
    const creado = await planificar(history, minimo, { solicitudId: `minimo-${umbral}` });
    assert.equal(creado.plan.fecha, minimo, `umbral ${umbral}: ${minimo} debe aceptarse`);
  }
});

test('TASK-207: un plan no cuenta como uso ni mueve el límite', async () => {
  const { estado, history } = setup({ umbral: 7, usos: ['2026-11-20'] });

  // Plan lejano: si los planes contaran como usos, el último uso sería 2026-12-10.
  await planificar(history, '2026-12-10', { solicitudId: 'plan-lejano' });
  assert.equal(estado.eventos.length, 1, 'crear un plan no crea un evento de uso');
  assert.equal(estado.eventos[0].fecha_uso, '2026-11-20', 'el último uso real no cambia');

  // El límite sigue calculado desde el uso real del 2026-11-20 + 7.
  const enLimite = await planificar(history, '2026-11-27', { solicitudId: 'plan-limite' });
  assert.equal(enLimite.plan.fecha, '2026-11-27');
  await assert.rejects(
    () => planificar(history, '2026-11-26', { solicitudId: 'plan-antes' }),
    (error) => error.code === 'PLAN_ANTES_DEL_LIMITE' && error.message.includes('2026-11-27'),
  );
});

test('TASK-207: la idempotencia de un plan existente se conserva dentro del límite', async () => {
  const { estado, history } = setup({ umbral: 7, usos: ['2026-11-20'] });
  // Plan previo a la regla (ya persistido) en una fecha que ahora sería rechazada.
  estado.planes.push({
    id: 'pl-previo',
    user_id: USER_A,
    outfit_id: 'outfit-1',
    fecha: '2026-11-26',
    firma_prendas: '',
    garment_ids: ['g1', 'g2', 'g3'],
    metadatos: { solicitudId: 'solicitud-previa' },
  });

  const repetido = await planificar(history, '2026-11-26', { solicitudId: 'solicitud-previa' });
  assert.equal(repetido.duplicado, true);
  assert.equal(repetido.plan.id, 'pl-previo');
  assert.equal(estado.planes.length, 1);
});

test('TASK-207: el límite usa solo los usos de la propia usuaria', async () => {
  const estado = crearEstado();
  estado.guardados.push(outfitGuardado('outfit-1', USER_A));
  estado.eventos.push(eventoUso('ev-b', USER_B, '2026-11-20'));
  const history = createHistoryService({ port: createHistoryFakePort(estado) });

  const creado = await planificar(history, '2026-11-22');
  assert.equal(creado.duplicado, false);
});

test('TASK-207: se conserva la validación de fecha futura y de formato', async () => {
  const { history } = setup({ umbral: 7, usos: ['2026-11-20'] });
  await assert.rejects(() => planificar(history, HOY), (error) => error.code === 'FECHA_FUTURA');
  await assert.rejects(
    () => planificar(history, '2026-02-30'),
    (error) => error.code === 'VALIDATION_ERROR',
  );
});
