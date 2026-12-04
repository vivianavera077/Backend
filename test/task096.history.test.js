'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createHistoryService } = require('../src/services/history.service');
const { createHistoryPort } = require('../src/services/history.port.supabase');
const { crearEstado, outfitGuardado, createHistoryFakePort, item } = require('./support/historyFake');
const { esFechaCivil, hoyCivilEcuador, ordinalCivil } = require('../src/services/historyDates');

const USER_A = 'task096-history-a';
const USER_B = 'task096-history-b';
const HOY = '2026-12-02';

function setup() {
  const estado = crearEstado();
  estado.guardados.push(outfitGuardado('outfit-1', USER_A));
  const port = createHistoryFakePort(estado);
  return { estado, port, history: createHistoryService({ port }) };
}

test('TASK-096 C/D sintético: historial propio, detalle definido e IDs de prenda preservados', async () => {
  const { history } = setup();
  const list = await history.listarOutfits(USER_A);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'outfit-1');
  assert.equal(list[0].estado, 'guardado');
  assert.ok(Array.isArray(list[0].eventos));
  assert.ok(Array.isArray(list[0].miniaturaIds));
  assert.equal((await history.listarOutfits(USER_B)).length, 0);

  const detail = await history.detalleOutfit(USER_A, 'outfit-1');
  assert.equal(detail.id, 'outfit-1');
  assert.ok(detail.ocasion && detail.clima && detail.estilo);
  assert.ok(Array.isArray(detail.items) && detail.items.length > 0);
  assert.ok(detail.items.every((entry) => entry.garmentId && entry.rol && typeof entry.posicion === 'number'));
  assert.ok(Array.isArray(detail.planes) && Array.isArray(detail.usos) && Array.isArray(detail.eventos));
  await assert.rejects(() => history.detalleOutfit(USER_B, 'outfit-1'), (error) => error.code === 'NO_ENCONTRADO' && error.status === 404);
});

test('TASK-096 C sintético: snapshot histórico no depende de prenda ni outfit actual', async () => {
  const estado = crearEstado();
  estado.eventos.push({
    id: 'historical-event',
    user_id: USER_A,
    outfit_id: 'removed-outfit',
    fecha_uso: '2026-11-20',
    firma_prendas: 'superior:g1:0|inferior:g2:0|calzado:g3:0',
    garment_ids: ['g1', 'g2', 'g3'],
    metadatos: {
      items: [item('g1', 'superior'), item('g2', 'inferior'), item('g3', 'calzado')],
      criterios: { ocasion: 'trabajo', clima: 'calido', estilo: 'casual' },
      sugerencias: { maquillaje: { look: { id: 'natural' } } },
    },
    creado_en: '2026-11-20T12:00:00.000Z',
  });
  const history = createHistoryService({ port: createHistoryFakePort(estado) });
  const detail = await history.detalleOutfit(USER_A, 'removed-outfit');
  assert.equal(detail.id, 'removed-outfit');
  assert.equal(detail.items.length, 3);
  assert.equal(detail.usos[0], '2026-11-20');
  assert.equal(detail.eventos[0].creadoEn, '2026-11-20T12:00:00.000Z');
  assert.deepEqual(detail.sugerencias.maquillaje, { look: { id: 'natural' } });
});

test('TASK-096 D sintético: 1 diciembre 2026 Ecuador, recuperación, rango y sin cambiar fecha', async () => {
  const { estado, history } = setup();
  estado.planes.push({
    id: 'plan-december-first',
    user_id: USER_A,
    outfit_id: 'outfit-1',
    fecha: '2026-12-01',
    firma_prendas: 'real-signature',
    garment_ids: ['g1', 'g2', 'g3'],
    metadatos: {},
    creado_en: '2026-11-30T12:00:00.000Z',
    actualizado_en: '2026-11-30T12:00:00.000Z',
  });

  const range = await history.listarPlanes(USER_A, { desde: '2026-12-01', hasta: '2026-12-01' });
  assert.equal(range.length, 1);
  assert.equal(range[0].id, 'plan-december-first');
  assert.equal(range[0].fecha, '2026-12-01');
  const planned = await history.listarOutfits(USER_A);
  assert.ok(planned[0].planes.includes('2026-12-01'));
  assert.equal(planned[0].planesDetalle[0].fecha, '2026-12-01');
  assert.equal(estado.eventos.length, 0, 'planificado no uso');
  assert.equal(estado.planes.length, 1);

  assert.equal(esFechaCivil('2026-12-01'), true);
  assert.equal(esFechaCivil('2026-02-30'), false);
  assert.equal(ordinalCivil('2026-12-02') - ordinalCivil('2026-12-01'), 1);
  assert.equal(hoyCivilEcuador(new Date('2026-12-02T03:59:59.000Z')), '2026-12-01');
  assert.equal(hoyCivilEcuador(new Date('2026-12-02T05:00:00.000Z')), '2026-12-02');
  assert.equal((await history.listarPlanes(USER_B, { desde: '2026-12-01', hasta: '2026-12-01' })).length, 0);
});

test('TASK-096 D sintético: plan futuro persistente, mover/cancelar sin borrar guardado ni uso', async () => {
  const { estado, history } = setup();
  const created = await history.crearPlan(USER_A, {
    outfitId: 'outfit-1', fecha: '2026-12-03', hoy: HOY, solicitudId: 'task096-plan',
  });
  assert.equal(created.duplicado, false);
  assert.equal(created.plan.fecha, '2026-12-03');
  assert.equal(estado.planes.length, 1);
  assert.equal(estado.eventos.length, 0);

  const duplicate = await history.crearPlan(USER_A, {
    outfitId: 'outfit-1', fecha: '2026-12-03', hoy: HOY, solicitudId: 'task096-plan',
  });
  assert.equal(duplicate.duplicado, true);
  assert.equal(estado.planes.length, 1);

  const moved = await history.moverPlan(USER_A, created.plan.id, { fecha: '2026-12-04', hoy: HOY });
  assert.equal(moved.plan.fecha, '2026-12-04');
  assert.equal((await history.listarPlanes(USER_A, { desde: '2026-12-04', hasta: '2026-12-04' })).length, 1);

  await history.cancelarPlan(USER_A, created.plan.id);
  assert.equal(estado.planes.length, 0);
  assert.equal(estado.guardados.length, 1);
  assert.equal(estado.eventos.length, 0);
  await assert.rejects(
    () => history.crearPlan(USER_A, { outfitId: 'outfit-1', fecha: '2026-12-01', hoy: HOY }),
    (error) => error.code === 'FECHA_FUTURA',
    'un plan nuevo no puede retrodatarse; recuperar un plan existente sí es válido',
  );
});

test('TASK-096 E sintético: uso real idempotente, no uso duplicado, corrección y deshacer', async () => {
  const { estado, history } = setup();
  const usage = { outfitId: 'outfit-1', fechaUso: '2026-12-01', hoy: HOY, solicitudId: 'task096-action-id' };
  const [first, retry] = await Promise.all([history.registrarUso(USER_A, usage), history.registrarUso(USER_A, usage)]);
  assert.equal(Number(first.duplicado) + Number(retry.duplicado), 1);
  assert.equal(estado.eventos.length, 1);
  assert.equal(estado.planes.length, 0, 'uso no crea plan');
  assert.equal(estado.guardados.length, 1, 'uso no crea guardado');
  assert.equal(estado.eventos[0].metadatos.solicitudId, 'task096-action-id');
  assert.equal(estado.eventos[0].fecha_uso, '2026-12-01');

  const eventId = estado.eventos[0].id;
  const corrected = await history.corregirUso(USER_A, eventId, { fechaUso: '2026-11-30', hoy: HOY });
  assert.equal(corrected.evento.fechaUso, '2026-11-30');
  assert.equal(estado.eventos.length, 1);
  await history.deshacerUso(USER_A, eventId);
  assert.equal(estado.eventos.length, 0);
  assert.equal(estado.guardados.length, 1);
});

test('TASK-096 D/E sintético: outfit incompleto no permite uso ni plan y fechas civiles no UTC shift', async () => {
  const estado = crearEstado();
  estado.guardados.push(outfitGuardado('incomplete', USER_A, { saved_outfit_items: outfitGuardado('x', USER_A).saved_outfit_items.slice(0, 2) }));
  const history = createHistoryService({ port: createHistoryFakePort(estado) });
  await assert.rejects(() => history.registrarUso(USER_A, { outfitId: 'incomplete', fechaUso: '2026-12-01', hoy: HOY }), (error) => error.code === 'CONJUNTO_INCOMPLETO');
  await assert.rejects(() => history.crearPlan(USER_A, { outfitId: 'incomplete', fecha: '2026-12-03', hoy: HOY }), (error) => error.code === 'CONJUNTO_INCOMPLETO');
  await assert.rejects(() => history.registrarUso(USER_A, { outfitId: 'incomplete', fechaUso: '2026-12-03', hoy: HOY }), (error) => error.code === 'FECHA_FUTURA');
  assert.equal(estado.eventos.length + estado.planes.length, 0);
});

test('TASK-096 D real adapter sintético: cliente con JWT, owner explícito y nombres reales de tablas', async () => {
  const calls = [];
  const client = {
    from(table) {
      calls.push(table);
      throw new Error('stop before query');
    },
  };
  const port = createHistoryPort({ jwt: 'synthetic', userId: USER_A, clientFactory: () => client });
  await assert.rejects(async () => { await port.listUsageEvents(USER_A); });
  assert.ok(calls.includes('outfit_usage_events'));
});
