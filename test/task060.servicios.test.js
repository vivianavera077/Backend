require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createStatsService, resolverPeriodo } = require('../src/services/stats.service');
const { createHistoryService } = require('../src/services/history.service');
const { HistoryServiceError } = require('../src/services/history.errors');
const { diasAntesDe } = require('../src/services/statsDates');
const {
  crearEstadoStats, crearStatsFakePort, prenda, eventoDirecto,
} = require('./support/statsFake');
const { outfitGuardado, item } = require('./support/historyFake');

const USER_A = 'user-a';
const USER_B = 'user-b';
const HOY = '2026-11-28';
const ACTUALIZADO = '2026-11-28T12:34:56.000Z';

const montar = ({
  conGuardados = ['o1'], conPrendas = [], conEventos = [], conPerfiles = [], sinServicioHistorial = false,
} = {}) => {
  const estado = crearEstadoStats();
  for (const id of conGuardados) estado.guardados.push(outfitGuardado(id, USER_A));
  estado.prendas.push(...conPrendas);
  estado.eventos.push(...conEventos);
  estado.perfiles.push(...conPerfiles);
  const port = crearStatsFakePort(estado);
  const servicio = createStatsService({ port, ahora: () => ACTUALIZADO });
  const historial = sinServicioHistorial ? null : createHistoryService({ port });
  return { estado, port, servicio, historial };
};

const periodoAmplio = { desde: '2026-10-01', hasta: HOY, hoy: HOY };
const uso = (extra = {}) => ({ outfitId: 'o1', fechaUso: '2026-11-20', hoy: HOY, ...extra });

const prendasBasicas = () => [
  prenda('g1', USER_A, { nombre: 'Blusa azul', categoria: 'blusa/top', color_dominante: 'azul', color_hex: '#1976D2' }),
  prenda('g2', USER_A, { nombre: 'Pantalón negro', categoria: 'pantalón', color_dominante: 'negro' }),
  prenda('g3', USER_A, { nombre: 'Tenis café', categoria: 'calzado', color_dominante: 'café' }),
];

// ── CP-44 / RF-701-702: usos por prenda deduplicados dentro de cada evento ──

test('TASK-060 / CP-44: tres prendas en un uso y un uso adicional por prenda pertinente', async () => {
  const { servicio, historial } = montar({ conPrendas: prendasBasicas() });
  await historial.registrarUso(USER_A, uso({ garmentIds: ['g1', 'g2', 'g3'], firmaPrendas: 'abc' }));
  await historial.registrarUso(USER_A, uso({
    fechaUso: '2026-11-25', garmentIds: ['g1', 'g2', 'g1'], firmaPrendas: 'abc',
  }));

  const resultado = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(resultado.totales.eventosUso, 2);
  assert.deepEqual(
    resultado.usosPorPrenda.map((fila) => [fila.garmentId, fila.usos]),
    [['g1', 2], ['g2', 2], ['g3', 1]],
  );
  assert.deepEqual(resultado.usosPorPrenda.map((fila) => fila.nombre), [
    'Blusa azul', 'Pantalón negro', 'Tenis café',
  ]);
  // RN-12: la suma de categorías cuadra con usosPorPrenda (una por prenda/evento).
  assert.equal(resultado.categorias.reduce((suma, fila) => suma + fila.usos, 0), 5);
  assert.equal(resultado.totales.prendasActuales, 3);
});

test('TASK-060 / RF-702: un reintento idempotente no duplica el uso por prenda', async () => {
  const { servicio, historial, estado } = montar({ conPrendas: prendasBasicas() });
  const cuerpo = uso({ solicitudId: 's-60-1', garmentIds: ['g1', 'g2'] });
  const primero = await historial.registrarUso(USER_A, cuerpo);
  const repetido = await historial.registrarUso(USER_A, cuerpo);
  assert.equal(primero.duplicado, false);
  assert.equal(repetido.duplicado, true);
  const resultado = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(resultado.totales.eventosUso, 1);
  assert.equal(resultado.usosPorPrenda.find((fila) => fila.garmentId === 'g1').usos, 1);
  assert.equal(estado.eventos.length, 1);
});

// ── CP-45 / RF-703: prendas con cero usos ──

test('TASK-060 / CP-45: prenda nueva y nunca usada aparece con cero usos', async () => {
  const prendas = [
    ...prendasBasicas(),
    prenda('g4', USER_A, { nombre: 'Vestido verde', categoria: 'vestido', color_dominante: 'verde' }),
    prenda('g5', USER_A, { nombre: 'Suéter archivado', categoria: 'abrigo', activa: false }),
  ];
  const { servicio, historial } = montar({ conPrendas: prendas });
  await historial.registrarUso(USER_A, uso({ garmentIds: ['g1'] }));

  const resultado = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  const vestido = resultado.menosUsadas.find((fila) => fila.garmentId === 'g4');
  assert.equal(vestido.usos, 0, 'cero real, no cifra inventada');
  assert.equal(vestido.nombre, 'Vestido verde');
  assert.equal(resultado.menosUsadas.some((fila) => fila.garmentId === 'g5'), false, 'archivada no es actual');
  assert.equal(resultado.totales.prendasActuales, 4);
  assert.deepEqual(resultado.menosUsadas.map((fila) => fila.usos), [0, 0, 0, 1]);
});

// ── CP-46 / RF-704: colores registrados vs colores usados ──

test('TASK-060 / CP-46: series separadas, colores personalizados y estampados incluidos', async () => {
  const prendas = [
    prenda('g1', USER_A, { color_dominante: 'azul', color_hex: '#1976D2' }),
    prenda('g2', USER_A, { color_dominante: 'azul' }),
    prenda('g3', USER_A, { color_dominante: '', color_personalizado: 'mostaza', color_hex: '#E1A100' }),
    prenda('g4', USER_A, { color_dominante: '', categoria: 'falda', patron: 'floral' }),
    prenda('g5', USER_A, { color_dominante: 'rojo', activa: false }),
  ];
  const { servicio, historial } = montar({ conPrendas: prendas });
  await historial.registrarUso(USER_A, uso({ garmentIds: ['g1', 'g1', 'g3', 'g4'] }));
  await historial.registrarUso(USER_A, uso({ fechaUso: '2026-11-25', garmentIds: ['g1', 'g3'] }));

  const resultado = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  const registrados = new Map(resultado.coloresRegistrados.map((fila) => [fila.color, fila.prendas]));
  const usados = new Map(resultado.coloresUsados.map((fila) => [fila.color, fila.prendas]));

  assert.equal(registrados.get('azul'), 2, 'una prenda cuenta una vez por serie');
  assert.equal(registrados.get('mostaza'), 1, 'color personalizado incluido');
  assert.equal(registrados.get('Estampado floral'), 1, 'estampado incluido');
  assert.equal(registrados.get('rojo'), undefined, 'archivada no entra en inventario actual');
  assert.equal(usados.get('azul'), 1, 'g1 usado, g2 no: una sola prenda por color usado');
  assert.equal(usados.get('mostaza'), 1);
  assert.equal(usados.get('Estampado floral'), 1);
  assert.equal(usados.get('rojo'), undefined);
  assert.equal(resultado.coloresRegistrados.find((fila) => fila.color === 'mostaza').hex, '#e1a100');
  assert.notDeepEqual(resultado.coloresRegistrados, resultado.coloresUsados, 'series distintas');
});

// ── CP-47 / RF-705: estilos y ocasiones de eventos confirmados ──

test('TASK-060 / CP-47: ocasiones suman eventos; multi-estilo aporta a cada estilo; planes no cuentan', async () => {
  const estado = crearEstadoStats();
  estado.guardados.push(outfitGuardado('o1', USER_A), outfitGuardado('o2', USER_A));
  estado.prendas.push(...prendasBasicas());
  estado.eventos.push(
    eventoDirecto('e1', USER_A, 'o1', '2026-11-20', ['g1'], {
      ocasion: 'trabajo', estilos: ['casual', 'formal'], criterios: { ocasion: 'trabajo' },
    }),
    eventoDirecto('e2', USER_A, 'o2', '2026-11-25', ['g2'], {
      ocasion: 'cita', estilo: 'casual', criterios: { ocasion: 'cita' },
    }),
  );
  // Plan con ocasión distinta: NUNCA debe aparecer en las series.
  estado.planes.push({
    id: 'pl-1', user_id: USER_A, outfit_id: 'o2', fecha: '2026-12-01',
    metadatos: { ocasion: 'fiesta', estilo: 'deportivo' },
  });
  const port = crearStatsFakePort(estado);
  const servicio = createStatsService({ port, ahora: () => ACTUALIZADO });

  const resultado = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(resultado.totales.eventosUso, 2);
  assert.deepEqual(resultado.ocasiones, [
    { ocasion: 'cita', usos: 1 }, { ocasion: 'trabajo', usos: 1 },
  ]);
  assert.equal(resultado.ocasiones.reduce((s, f) => s + f.usos, 0), resultado.totales.eventosUso);
  assert.deepEqual(resultado.estilos, [
    { estilo: 'casual', usos: 2 }, { estilo: 'formal', usos: 1 },
  ]);
  assert.equal(resultado.estilos.reduce((s, f) => s + f.usos, 0), 3,
    'multi-estilo suma más que los eventos, según la regla documentada');
  assert.equal(resultado.ocasiones.some((f) => f.ocasion === 'fiesta'), false);
  assert.equal(resultado.estilos.some((f) => f.estilo === 'deportivo'), false);
});

// ── CP-48 / RF-706: cuenta nueva, estado vacío sin cifras engañosas ──

test('TASK-060 / CP-48: cuenta nueva devuelve series vacías y estado vacío', async () => {
  const { servicio } = montar({ conGuardados: [], sinServicioHistorial: true });
  const resultado = await servicio.obtenerAgregados(USER_B, periodoAmplio);
  assert.deepEqual(resultado.totales, {
    prendasActuales: 0, outfitsGuardados: 0, outfitsGuardadosRelevantes: 0,
    planificados: 0, outfitsPlanificadosDistintos: 0, sinUsar: 0,
    outfitsUsadosDistintos: 0, eventosUso: 0, eventos: 0, rotacionPorcentaje: 0,
  });
  for (const serie of ['usosPorPrenda', 'menosUsadas', 'categorias', 'coloresRegistrados', 'coloresUsados', 'estilos', 'ocasiones']) {
    assert.deepEqual(resultado[serie], [], `${serie} vacía`);
  }
  assert.equal(resultado.estado, 'vacio');
  assert.equal(resultado.inventarioIndependienteDelPeriodo, true);
  assert.equal(resultado.actualizadoEn, ACTUALIZADO);
});

// ── CP-49 / RF-707, RF-709: periodos, inventario fijo y recálculo ──

test('TASK-060 / CP-49: presets 7/30/90 y rango civil inclusivo; inventario no cambia', async () => {
  const { servicio } = montar({
    conPrendas: prendasBasicas(),
    conEventos: [
      eventoDirecto('e1', USER_A, 'o1', '2026-11-01', ['g1']),
      eventoDirecto('e2', USER_A, 'o1', '2026-11-20', ['g2']),
      eventoDirecto('e3', USER_A, 'o1', '2026-11-27', ['g3']),
    ],
  });
  const siete = await servicio.obtenerAgregados(USER_A, { dias: '7', hoy: HOY });
  assert.deepEqual(siete.periodo, { desde: '2026-11-22', hasta: HOY, dias: 7 });
  assert.equal(siete.totales.eventosUso, 1, 'extremo hasta inclusivo');

  const treinta = await servicio.obtenerAgregados(USER_A, { dias: '30', hoy: HOY });
  assert.equal(treinta.totales.eventosUso, 3);
  assert.equal(treinta.periodo.desde, '2026-10-30');

  const noventa = await servicio.obtenerAgregados(USER_A, { dias: '90', hoy: HOY });
  assert.equal(noventa.totales.eventosUso, 3);

  const rango = await servicio.obtenerAgregados(USER_A, {
    desde: '2026-11-20', hasta: '2026-11-27', hoy: HOY,
  });
  assert.equal(rango.totales.eventosUso, 2, 'ambos extremos inclusive');
  assert.deepEqual(rango.periodo, { desde: '2026-11-20', hasta: '2026-11-27', dias: null });

  for (const resultado of [siete, treinta, noventa, rango]) {
    assert.equal(resultado.totales.prendasActuales, 3, 'inventario independiente del periodo');
    assert.equal(resultado.totales.outfitsGuardados, 1);
    assert.equal(resultado.estado, 'con-datos');
  }
  assert.equal(diasAntesDe(HOY, 6), '2026-11-22');
});

test('TASK-060 / RF-707: validación estricta de periodos (sin UTC, sin fechas imposibles)', async () => {
  assert.equal(resolverPeriodo({ desde: '2026-11-20', hasta: '2026-11-27', hoy: HOY }, HOY).desde, '2026-11-20');
  assert.throws(
    () => resolverPeriodo({ desde: '2026-11-27', hasta: '2026-11-20', hoy: HOY }, HOY),
    (e) => e instanceof HistoryServiceError && e.code === 'VALIDATION_ERROR' && e.path === 'desde',
  );
  assert.throws(
    () => resolverPeriodo({ desde: '2026-11-20', hasta: '2026-11-29', hoy: HOY }, HOY),
    (e) => e.code === 'VALIDATION_ERROR' && e.path === 'hasta',
  );
  assert.throws(
    () => resolverPeriodo({ desde: '2026-11-20', hoy: HOY }, HOY),
    (e) => e.code === 'VALIDATION_ERROR' && e.path === 'hasta',
  );
  assert.throws(
    () => resolverPeriodo({ desde: '2026-02-30', hasta: HOY, hoy: HOY }, HOY),
    (e) => e.code === 'VALIDATION_ERROR' && e.path === 'desde',
  );
  assert.throws(
    () => resolverPeriodo({ dias: '15', hoy: HOY }, HOY),
    (e) => e.code === 'VALIDATION_ERROR' && e.path === 'dias',
  );
  assert.throws(
    () => resolverPeriodo({ dias: '7', desde: '2026-11-01', hasta: HOY, hoy: HOY }, HOY),
    (e) => e.code === 'VALIDATION_ERROR' && e.path === 'dias',
  );
});

test('TASK-060 / RF-709: el recálculo refleja rectificación y deshacer sin borrar el guardado', async () => {
  const { servicio, historial, estado } = montar({ conPrendas: prendasBasicas() });
  const registrado = await historial.registrarUso(USER_A, uso({ fechaUso: '2026-11-20' }));
  const antes = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(antes.totales.eventosUso, 1);

  await historial.corregirUso(USER_A, registrado.evento.id, { fechaUso: '2026-09-30', hoy: HOY });
  const fuera = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(fuera.totales.eventosUso, 0, 'la rectificación se refleja al recalcular');
  assert.equal(fuera.estado, 'vacio');

  await historial.deshacerUso(USER_A, registrado.evento.id);
  const sinUsos = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(sinUsos.totales.eventosUso, 0);
  assert.equal(estado.guardados.length, 1, 'deshacer no borra el outfit guardado');
});

// ── Rotación (fórmula documentada) ──

test('TASK-060 / RF-706: rotación = usados distintos / guardados × 100; 0 sin guardados', async () => {
  const { servicio } = montar({
    conGuardados: ['o1', 'o2', 'o3'],
    conEventos: [
      eventoDirecto('e1', USER_A, 'o1', '2026-11-20', []),
      eventoDirecto('e2', USER_A, 'o1', '2026-11-25', []),
      eventoDirecto('e3', USER_A, 'o2', '2026-11-26', []),
    ],
  });
  const resultado = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(resultado.totales.outfitsUsadosDistintos, 2, 'distintos no cuenta dos días del mismo outfit');
  assert.equal(resultado.totales.eventosUso, 3);
  assert.equal(resultado.totales.rotacionPorcentaje, 66.67);

  const sinGuardados = montar({
    conGuardados: [],
    conEventos: [eventoDirecto('e1', USER_A, 'o1', '2026-11-20', [])],
    sinServicioHistorial: true,
  });
  const cero = await sinGuardados.servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(cero.totales.rotacionPorcentaje, 0, 'sin guardados la rotación es 0, no NaN');

  const excedido = montar({
    conGuardados: ['o1', 'o2', 'o3'],
    conEventos: [
      eventoDirecto('e1', USER_A, 'o1', '2026-11-20', []),
      eventoDirecto('e2', USER_A, 'o2', '2026-11-21', []),
      eventoDirecto('e3', USER_A, 'o3', '2026-11-22', []),
    ],
    sinServicioHistorial: true,
  });
  const honesto = await excedido.servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(honesto.totales.rotacionPorcentaje, 100, 'sólo outfits guardados relevantes; sin recorte artificial ni eventos inventados');
});

// ── Reconstrucción desde eventos y puertos inyectables ──

test('TASK-060 / RF-702: los agregados se reconstruyen desde los eventos, nunca se guardan', async () => {
  const { servicio, estado } = montar({ conPrendas: prendasBasicas() });
  const sinDatos = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(sinDatos.totales.eventosUso, 0);

  estado.eventos.push(eventoDirecto('e-directo', USER_A, 'o1', '2026-11-24', ['g1', 'g2']));
  const conDatos = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(conDatos.totales.eventosUso, 1);
  assert.deepEqual(conDatos.usosPorPrenda.map((f) => f.usos), [1, 1]);
  assert.equal(conDatos.totales.outfitsUsadosDistintos, 1);
});

test('TASK-060: los cinco puertos se consultan solo con el userId del JWT', async () => {
  const { servicio, port } = montar({ conPrendas: prendasBasicas() });
  port.llamadas.length = 0;
  await servicio.obtenerAgregados(USER_A, periodoAmplio);
  const nombres = port.llamadas.map((llamada) => llamada.nombre).sort();
  assert.deepEqual(nombres, [
    'getProfile', 'listGarments', 'listPlans', 'listSavedOutfits', 'listUsageEvents',
  ]);
  assert.ok(port.llamadas.every((llamada) => llamada.userId === USER_A));
  assert.ok(port.llamadas.every((llamada) => !/user-b/.test(llamada.userId)));
});

// ── RF-711 A/B ──

test('TASK-060 / CP-50 / RF-711: A/B con dos JWT, cuenta nueva ve solo sus filas', async () => {
  const estado = crearEstadoStats();
  estado.guardados.push(outfitGuardado('o-a', USER_A));
  estado.prendas.push(
    prenda('g-a', USER_A, { nombre: 'Prenda de A', color_dominante: 'morado' }),
    prenda('g-b', USER_B, { nombre: 'Prenda de B', color_dominante: 'rojo' }),
  );
  estado.eventos.push(
    eventoDirecto('e-a', USER_A, 'o-a', '2026-11-20', ['g-a'], { ocasion: 'cita', estilo: 'formal' }),
    eventoDirecto('e-b', USER_B, 'o-b', '2026-11-21', ['g-b'], { ocasion: 'fiesta', estilo: 'deportivo' }),
  );
  const servicio = createStatsService({
    port: crearStatsFakePort(estado), ahora: () => ACTUALIZADO,
  });

  const deA = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(deA.totales.prendasActuales, 1);
  assert.equal(deA.totales.eventosUso, 1);
  assert.deepEqual(deA.usosPorPrenda.map((f) => f.garmentId), ['g-a']);
  assert.deepEqual(deA.ocasiones, [{ ocasion: 'cita', usos: 1 }]);
  assert.deepEqual(deA.coloresUsados.map((f) => f.color), ['morado']);

  const deB = await servicio.obtenerAgregados(USER_B, periodoAmplio);
  assert.equal(deB.totales.prendasActuales, 1);
  assert.equal(deB.totales.eventosUso, 1);
  assert.deepEqual(deB.usosPorPrenda.map((f) => f.garmentId), ['g-b']);

  const nueva = await servicio.obtenerAgregados('user-c', periodoAmplio);
  assert.equal(nueva.estado, 'vacio');
  assert.equal(nueva.totales.eventosUso, 0);
  assert.deepEqual(nueva.coloresUsados, []);
  assert.deepEqual(nueva.usosPorPrenda, []);
});

test('TASK-060 / regresión M6 y M5: planes no generan cifras y el maquillaje histórico intacto', async () => {
  const estado = crearEstadoStats();
  const guardado = outfitGuardado('o1', USER_A);
  estado.guardados.push(guardado);
  estado.prendas.push(...prendasBasicas());
  const port = crearStatsFakePort(estado);
  const servicio = createStatsService({ port, ahora: () => ACTUALIZADO });
  const historial = createHistoryService({ port });

  await historial.crearPlan(USER_A, { outfitId: 'o1', fecha: '2026-12-01', hoy: HOY });
  const soloPlan = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(soloPlan.totales.eventosUso, 0, 'planificar no es usar (RN-11/CA-G06)');
  assert.equal(soloPlan.totales.outfitsUsadosDistintos, 0);
  assert.deepEqual(soloPlan.ocasiones, []);

  await historial.registrarUso(USER_A, uso({ garmentIds: ['g1'] }));
  const conUso = await servicio.obtenerAgregados(USER_A, periodoAmplio);
  assert.equal(conUso.totales.eventosUso, 1);
  assert.equal(guardado.sugerencias.maquillaje.look, 'natural', 'M7 no reescribe la instantánea de M5');
  assert.equal(estado.planes.length, 1, 'el uso no cancela el plan');

  const serializado = JSON.stringify(conUso);
  for (const prohibido of ['foto', 'foto_url', 'storage_path', 'rostro', 'tono_piel', 'biometria', 'Bearer']) {
    assert.equal(serializado.toLowerCase().includes(prohibido), false, `sin ${prohibido}`);
  }
});
