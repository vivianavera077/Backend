'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createHistoryService } = require('../src/services/history.service');
const { createStatsService } = require('../src/services/stats.service');
const { crearEstadoStats, crearStatsFakePort, prenda, eventoDirecto } = require('./support/statsFake');
const { outfitGuardado } = require('./support/historyFake');

const USER_A = 'task096-stats-a';
const USER_B = 'task096-stats-b';
const HOY = '2026-12-02';
const DIC1 = '2026-12-01';

function setup() {
  const estado = crearEstadoStats();
  estado.guardados.push(outfitGuardado('outfit-1', USER_A));
  estado.prendas.push(
    prenda('g1', USER_A, { nombre_etiqueta: 'Top', categoria: 'superior', color_dominante: 'azul', estilo: 'casual', ocasiones: ['trabajo'] }),
    prenda('g2', USER_A, { nombre_etiqueta: 'Pantalón', categoria: 'inferior', color_dominante: 'negro', estilo: 'casual', ocasiones: ['trabajo'] }),
    prenda('g3', USER_A, { nombre_etiqueta: 'Tenis', categoria: 'calzado', color_dominante: 'blanco', estilo: 'deportivo', ocasiones: ['salida casual'] }),
    prenda('other-user', USER_B, { nombre_etiqueta: 'Ajena', color_dominante: 'rojo' }),
    prenda('archived', USER_A, { nombre_etiqueta: 'Archivada', activa: false, color_dominante: 'verde' }),
  );
  const port = crearStatsFakePort(estado);
  return { estado, port, history: createHistoryService({ port }), stats: createStatsService({ port, ahora: () => `${HOY}T12:00:00.000Z` }) };
}

const query = { desde: DIC1, hasta: DIC1, hoy: HOY };

test('TASK-096 G sintético: estadísticas reales, vacío honesto, periodo inclusivo y no planificado', async () => {
  const { estado, history, stats } = setup();
  const empty = await stats.obtenerAgregados(USER_A, query);
  assert.equal(empty.estado, 'vacio');
  assert.equal(empty.totales.eventosUso, 0);
  assert.equal(empty.totales.eventos, 0);
  assert.equal(empty.totales.prendasActuales, 3, 'conteos de inventario reales no son falso cero');
  assert.equal(empty.totales.outfitsGuardados, 1);
  assert.equal(empty.totales.planificados, 0);
  assert.deepEqual(empty.periodo, { desde: DIC1, hasta: DIC1, dias: null });
  assert.ok(empty.menosUsadas.some((row) => row.garmentId === 'g1' && row.usos === 0));

  await history.crearPlan(USER_A, { outfitId: 'outfit-1', fecha: '2026-12-03', hoy: HOY });
  const planned = await stats.obtenerAgregados(USER_A, query);
  assert.equal(planned.totales.planificados, 1);
  assert.equal(planned.totales.eventosUso, 0);
  assert.equal(planned.totales.outfitsUsadosDistintos, 0);
  assert.equal(estado.eventos.length, 0);
});

test('TASK-096 G sintético: evento confirmado actualiza, corrección/deshacer recalcula, saved/plan no uso', async () => {
  const { estado, history, stats } = setup();
  await history.crearPlan(USER_A, { outfitId: 'outfit-1', fecha: '2026-12-03', hoy: HOY });
  const usage = { outfitId: 'outfit-1', fechaUso: DIC1, hoy: HOY, solicitudId: 'task096-stats-action' };
  await history.registrarUso(USER_A, usage);
  await history.registrarUso(USER_A, usage);
  assert.equal(estado.eventos.length, 1);

  let result = await stats.obtenerAgregados(USER_A, query);
  assert.equal(result.estado, 'con-datos');
  assert.equal(result.totales.eventosUso, 1);
  assert.equal(result.totales.eventos, 1);
  assert.equal(result.totales.outfitsUsadosDistintos, 1);
  assert.equal(result.totales.rotacionPorcentaje, 100);
  assert.equal(result.totales.sinUsar, 0);
  assert.equal(result.totales.planificados, 1, 'plan separado de uso');
  assert.equal(result.usosPorPrenda.reduce((sum, row) => sum + row.usos, 0), 3, 'un evento incrementa cada prenda pertinente');
  assert.ok(result.coloresUsados.some((row) => row.color === 'azul' && row.prendas === 1));
  assert.ok(result.coloresRegistrados.length >= 3);
  assert.ok(result.ocasiones.some((row) => row.ocasion === 'trabajo' && row.usos === 1));
  assert.equal(result.inventarioIndependienteDelPeriodo, true);

  const eventId = estado.eventos[0].id;
  await history.corregirUso(USER_A, eventId, { fechaUso: '2026-11-30', hoy: HOY });
  result = await stats.obtenerAgregados(USER_A, query);
  assert.equal(result.totales.eventosUso, 0);
  const moved = await stats.obtenerAgregados(USER_A, { desde: '2026-11-30', hasta: '2026-11-30', hoy: HOY });
  assert.equal(moved.totales.eventosUso, 1);

  await history.deshacerUso(USER_A, eventId);
  result = await stats.obtenerAgregados(USER_A, { desde: '2026-11-01', hasta: HOY, hoy: HOY });
  assert.equal(result.totales.eventosUso, 0);
  assert.equal(result.totales.outfitsUsadosDistintos, 0);
  assert.equal(estado.guardados.length, 1, 'deshacer uso no borra guardado');
  assert.equal(estado.eventos.length, 0);
});

test('TASK-096 G sintético: periodos 7/30/90, rango civil, invalidación y aislamiento por usuario', async () => {
  const { estado, port, stats } = setup();
  estado.eventos.push(eventoDirecto('event-b', USER_B, 'outfit-b', DIC1, ['other-user']));
  for (const dias of ['7', '30', '90']) {
    const result = await stats.obtenerAgregados(USER_A, { dias, hoy: HOY });
    assert.equal(result.periodo.dias, Number(dias));
    assert.ok(result.periodo.hasta === HOY);
  }
  await assert.rejects(() => stats.obtenerAgregados(USER_A, { dias: '15', hoy: HOY }), (error) => error.code === 'VALIDATION_ERROR');
  await assert.rejects(() => stats.obtenerAgregados(USER_A, { desde: '2026-12-02', hasta: '2026-12-01', hoy: HOY }), (error) => error.code === 'VALIDATION_ERROR');
  await assert.rejects(() => stats.obtenerAgregados(USER_A, { desde: '2026-02-30', hasta: HOY, hoy: HOY }), (error) => error.code === 'VALIDATION_ERROR');
  await assert.rejects(() => stats.obtenerAgregados(USER_A, { desde: DIC1, hasta: '2026-12-03', hoy: HOY }), (error) => error.code === 'VALIDATION_ERROR');

  const own = await stats.obtenerAgregados(USER_A, query);
  assert.equal(own.totales.eventosUso, 0);
  assert.ok(!own.menosUsadas.some((row) => row.garmentId === 'other-user'));
  const other = await stats.obtenerAgregados(USER_B, { desde: DIC1, hasta: DIC1, hoy: HOY });
  assert.equal(other.totales.eventosUso, 1);
  assert.ok(port.llamadas.some((call) => call.userId === USER_B && call.nombre === 'listUsageEvents'));
  assert.ok(port.llamadas.every((call) => call.userId === USER_A || call.userId === USER_B));
});
