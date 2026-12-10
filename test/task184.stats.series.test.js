'use strict';

/**
 * TASK-184 — serie diaria (`serieDiaria`) de GET /api/v1/stats.
 *
 * Sin red: usa el puerto simulado de estadísticas (misma única fuente de
 * eventos del M6). Comprueba la longitud del periodo, el orden ascendente,
 * los ceros explícitos, la separación usos/planificados (RN-11), la
 * deduplicación de eventos, la exclusión de fechas fuera del periodo, el
 * límite de 90 puntos y que los campos anteriores no cambian.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createStatsService } = require('../src/services/stats.service');
const { crearEstadoStats, crearStatsFakePort, prenda, eventoDirecto } = require('./support/statsFake');
const { outfitGuardado } = require('./support/historyFake');

const USER_A = 'task184-stats-a';
const HOY = '2026-12-09';

function setup() {
  const estado = crearEstadoStats();
  estado.guardados.push(outfitGuardado('outfit-1', USER_A));
  estado.prendas.push(
    prenda('g1', USER_A, { nombre_etiqueta: 'Top', categoria: 'superior', color_dominante: 'azul' }),
    prenda('g2', USER_A, { nombre_etiqueta: 'Pantalón', categoria: 'inferior', color_dominante: 'negro' }),
  );
  const port = crearStatsFakePort(estado);
  const stats = createStatsService({ port, ahora: () => `${HOY}T12:00:00.000Z` });
  return { estado, port, stats };
}

const plan = (id, fecha, outfitId = 'outfit-1') => ({
  id,
  user_id: USER_A,
  outfit_id: outfitId,
  fecha,
});

const ascender = (serie) => {
  for (let i = 1; i < serie.length; i += 1) {
    assert.ok(serie[i - 1].fecha < serie[i].fecha, `desordenado en ${serie[i - 1].fecha}/${serie[i].fecha}`);
  }
};

test('TASK-184 serieDiaria: presets 7/30/90 con longitud exacta, ascendente y ceros', async () => {
  const { stats } = setup();
  const primeros = { 7: '2026-12-03', 30: '2026-11-10', 90: '2026-09-11' };
  for (const dias of [7, 30, 90]) {
    const result = await stats.obtenerAgregados(USER_A, { dias: String(dias), hoy: HOY });
    assert.equal(result.serieDiaria.length, dias);
    assert.equal(result.serieDiaria[0].fecha, primeros[dias]);
    assert.equal(result.serieDiaria[dias - 1].fecha, HOY);
    assert.ok(result.serieDiaria.every((punto) => punto.usos === 0 && punto.planificados === 0));
    ascender(result.serieDiaria);
  }
});

test('TASK-184 serieDiaria: rango personalizado con longitud exacta y fechas continuas', async () => {
  const { stats } = setup();
  const result = await stats.obtenerAgregados(USER_A, { desde: '2026-11-28', hasta: '2026-12-04', hoy: HOY });
  assert.deepEqual(result.serieDiaria.map((punto) => punto.fecha), [
    '2026-11-28', '2026-11-29', '2026-11-30',
    '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04',
  ]);
});

test('TASK-184 serieDiaria: usos y planificados separados el mismo día; plan no suma a usos (RN-11)', async () => {
  const { estado, stats } = setup();
  estado.eventos.push(eventoDirecto('ev-1', USER_A, 'outfit-1', '2026-12-02', ['g1', 'g2']));
  estado.planes.push(plan('pl-1', '2026-12-02'), plan('pl-2', '2026-12-04'), plan('pl-3', '2026-12-04'));

  const result = await stats.obtenerAgregados(USER_A, { desde: '2026-12-01', hasta: '2026-12-04', hoy: HOY });
  assert.deepEqual(result.serieDiaria, [
    { fecha: '2026-12-01', usos: 0, planificados: 0 },
    { fecha: '2026-12-02', usos: 1, planificados: 1 },
    { fecha: '2026-12-03', usos: 0, planificados: 0 },
    { fecha: '2026-12-04', usos: 0, planificados: 2 },
  ]);
  assert.equal(result.totales.eventosUso, 1, 'los planes no cuentan como eventos de uso');
  assert.equal(result.totales.planificados, 3, 'el total previo de planes se conserva');
});

test('TASK-184 serieDiaria: fechas fuera del periodo se excluyen', async () => {
  const { estado, stats } = setup();
  estado.eventos.push(
    eventoDirecto('ev-antes', USER_A, 'outfit-1', '2026-11-30', ['g1']),
    eventoDirecto('ev-dentro', USER_A, 'outfit-1', '2026-12-02', ['g1']),
  );
  estado.planes.push(plan('pl-dentro', '2026-12-02'), plan('pl-despues', '2026-12-05'));

  const result = await stats.obtenerAgregados(USER_A, { desde: '2026-12-01', hasta: '2026-12-04', hoy: HOY });
  assert.deepEqual(result.serieDiaria.map((punto) => punto.fecha), [
    '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04',
  ]);
  assert.equal(result.serieDiaria.find((punto) => punto.fecha === '2026-12-02').usos, 1);
  assert.equal(result.serieDiaria.find((punto) => punto.fecha === '2026-12-02').planificados, 1);
  assert.equal(result.serieDiaria.reduce((suma, punto) => suma + punto.usos, 0), 1);
  assert.equal(result.serieDiaria.reduce((suma, punto) => suma + punto.planificados, 0), 1);
});

test('TASK-184 serieDiaria: evento repetido cuenta una vez, como eventosDelPeriodo', async () => {
  const { estado, stats } = setup();
  estado.eventos.push(
    eventoDirecto('ev-mismo', USER_A, 'outfit-1', '2026-12-02', ['g1']),
    eventoDirecto('ev-mismo', USER_A, 'outfit-1', '2026-12-02', ['g1']),
  );
  const result = await stats.obtenerAgregados(USER_A, { desde: '2026-12-02', hasta: '2026-12-02', hoy: HOY });
  assert.equal(result.totales.eventosUso, 1);
  assert.deepEqual(result.serieDiaria, [{ fecha: '2026-12-02', usos: 1, planificados: 0 }]);
});

test('TASK-184 serieDiaria: rango personalizado de más de 90 días cubre el periodo completo sin perder días', async () => {
  const { estado, stats } = setup();
  estado.eventos.push(eventoDirecto('ev-viejo', USER_A, 'outfit-1', '2026-01-05', ['g1']));
  const result = await stats.obtenerAgregados(USER_A, { desde: '2026-01-01', hasta: HOY, hoy: HOY });
  // 2026-01-01..2026-12-09 inclusive = 343 días civiles (2026 no es bisiesto).
  assert.equal(result.serieDiaria.length, 343);
  assert.equal(result.serieDiaria[0].fecha, '2026-01-01', 'el primer día es desde');
  assert.equal(result.serieDiaria[342].fecha, HOY, 'el último día es hasta');
  assert.deepEqual(result.periodo, { desde: '2026-01-01', hasta: HOY, dias: null });
  assert.equal(
    result.serieDiaria.find((punto) => punto.fecha === '2026-01-05').usos,
    1,
    'un evento lejano dentro del periodo no se descarta',
  );
  ascender(result.serieDiaria);
});

test('TASK-184 serieDiaria: campos anteriores intactos', async () => {
  const { stats } = setup();
  const result = await stats.obtenerAgregados(USER_A, { dias: '7', hoy: HOY });
  assert.deepEqual(result.periodo, { desde: '2026-12-03', hasta: HOY, dias: 7 });
  assert.equal(result.inventarioIndependienteDelPeriodo, true);
  assert.equal(result.estado, 'vacio');
  assert.equal(result.actualizadoEn, `${HOY}T12:00:00.000Z`);
  for (const campo of [
    'totales', 'usosPorPrenda', 'menosUsadas', 'categorias', 'coloresRegistrados',
    'coloresUsados', 'estilos', 'ocasiones', 'definiciones',
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(result, campo), `falta ${campo}`);
  }
  assert.equal(result.totales.eventosUso, 0);
  assert.equal(result.totales.planificados, 0);
  assert.equal(result.totales.prendasActuales, 2);
  assert.equal(result.definiciones.planificado, 'Plan en outfit_plans; no cuenta como uso ni como evento de rotación.');
});
