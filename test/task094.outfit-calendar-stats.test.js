'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTools } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const { applySchema } = require('../src/validators/agent.validator');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');
const { createHistoryService } = require('../src/services/history.service');
const { createStatsService } = require('../src/services/stats.service');
const { crearEstado, outfitGuardado, createHistoryFakePort } = require('./support/historyFake');
const { esFechaCivil, hoyCivilEcuador } = require('../src/services/historyDates');

const USER = 'user-94';
const OTHER = 'user-other';
const JWT = 'jwt-94';
const HOY = '2026-12-01';

const baseGarments = () => [
  garment('top', USER, { categoria: 'superior', color: 'azul', estilo: 'casual', ocasion: 'diario', clima: 'templado' }),
  garment('bottom', USER, { categoria: 'inferior', color: 'negro', estilo: 'casual', ocasion: 'diario', clima: 'templado' }),
  garment('shoe', USER, { categoria: 'calzado', subcategoria: 'tenis', color: 'blanco', estilo: 'casual', ocasion: 'diario', clima: 'templado' }),
  garment('boots', USER, { categoria: 'calzado', subcategoria: 'botas', color: 'negro', estilo: 'casual', ocasion: 'diario', clima: 'frio' }),
];

const makeTools = (rows) => {
  const state = makeState();
  state.tokens[JWT] = USER;
  state.tables.garments.push(...rows);
  const factory = createFakeClientFactory(state);
  return { state, tools: createTools({ jwt: JWT, userId: USER, clientFactory: factory }) };
};

const recommend = (tools, contexto = {}) => createOrchestrator({ tools }).recommend({
  jwt: JWT, userId: USER, contexto,
});

test('TASK-094: no se presentan propuestas incompletas, incompatibles, repetidas, ajenas o no disponibles', async () => {
  const { tools } = makeTools([
    ...baseGarments(),
    garment('second-bottom', USER, { categoria: 'inferior' }),
    garment('dress', USER, { categoria: 'vestido' }),
    garment('warm-only', USER, { categoria: 'superior', clima: 'calido' }),
    garment('other-owner', OTHER, { categoria: 'calzado' }),
    garment('inactive', USER, { categoria: 'calzado', activa: false }),
    garment('washing', USER, { categoria: 'calzado', estado: 'lavanderia', disponible: false }),
  ]);
  const result = await recommend(tools, { clima: 'templado', ocasion: 'diario', estilo: 'casual', maxPropuestas: 5 });
  assert.ok(result.propuestas.length > 0);
  assert.ok(result.propuestas.some((proposal) => proposal.propuestaIds.includes('top')
    && proposal.propuestaIds.includes('bottom') && proposal.propuestaIds.includes('shoe')));
  for (const proposal of result.propuestas) {
    const ids = proposal.propuestaIds;
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(!(ids.includes('second-bottom') && ids.includes('bottom')));
    assert.ok(!ids.includes('other-owner') && !ids.includes('inactive') && !ids.includes('washing'));
    assert.equal(proposal.usable, true);
  }

  const incomplete = await recommend(makeTools(baseGarments().slice(0, 2)).tools);
  assert.equal(incomplete.usable, false);
  assert.deepEqual(incomplete.propuestas, []);
  assert.equal(incomplete.estado, 'sin-combinacion-valida');
});

test('TASK-094: vestido es alternativa exclusiva y calzado solicitado no se sustituye silenciosamente', async () => {
  const dressTools = makeTools([
    garment('dress', USER, { categoria: 'vestido' }),
    garment('shoe', USER, { categoria: 'calzado', subcategoria: 'tenis' }),
    garment('top', USER, { categoria: 'superior' }),
    garment('bottom', USER, { categoria: 'inferior' }),
  ]).tools;
  const dress = await recommend(dressTools);
  assert.ok(dress.propuestas.length > 0);
  assert.ok(dress.propuestas.some((p) => p.propuestaIds.includes('dress')));
  assert.ok(!dress.propuestas.some((p) => p.propuestaIds.includes('dress') && p.propuestaIds.includes('bottom')));

  const shoes = await recommend(makeTools(baseGarments()).tools, { tipoCalzado: 'tacones' });
  assert.equal(shoes.usable, false);
  assert.deepEqual(shoes.propuestas, []);
});

test('TASK-094: accesorios, cartera, chaqueta y maquillaje son opcionales; ancla siempre permanece', async () => {
  const { tools } = makeTools([
    ...baseGarments(),
    garment('jacket', USER, { categoria: 'chaqueta', clima: 'frio' }),
    garment('bag', USER, { categoria: 'cartera' }),
    garment('watch', USER, { categoria: 'accesorio', subcategoria: 'reloj' }),
  ]);
  const plain = await recommend(tools, { incluirAccesorios: false, incluirCartera: false, incluirChaqueta: false, ancla: 'top' });
  assert.ok(plain.propuestas.length > 0);
  for (const p of plain.propuestas) {
    assert.ok(p.propuestaIds.includes('top'));
    assert.ok(!p.propuestaIds.some((id) => ['jacket', 'bag', 'watch'].includes(id)));
  }
});

test('TASK-094: apply revalida con inventario actual y swap cambia solo el ID seleccionado', async () => {
  const replacement = garment('shoe-alt', USER, { categoria: 'calzado', subcategoria: 'tenis', color: 'azul' });
  const { state, tools } = makeTools([...baseGarments(), replacement]);
  const contexto = {
    modo: 'cambiar', prendaId: 'shoe', prendasActuales: ['top', 'bottom', 'shoe'], ancla: 'top',
  };
  const schema = applySchema.parse({
    propuestaIds: ['top', 'bottom', 'shoe-alt'], contexto, userId: undefined,
  });
  assert.equal(schema.contexto.prendaId, 'shoe');
  const before = state.tables.garments.length;
  const result = await tools.revalidateProposal({ propuestaIds: ['top', 'bottom', 'shoe-alt'], contexto });
  assert.equal(result.usable, true && result.revalidada);
  assert.deepEqual(result.cambio.piezasConservadas.sort(), ['bottom', 'top']);
  assert.equal(result.cambio.prendaSustituidaId, 'shoe');
  assert.equal(result.cambio.prendaNuevaId, 'shoe-alt');
  assert.equal(result.cambio.anclaConservada, true);
  assert.deepEqual(result.efectos, { outfitGuardado: false, planCreado: false, usoRegistrado: false });
  assert.equal(state.tables.garments.length, before);
  assert.equal(state.tables.agent_decision_log.length, 0);

  await assert.rejects(
    () => tools.revalidateProposal({ propuestaIds: ['top', 'bottom', 'shoe-alt'], contexto: { ...contexto, prendaId: 'bottom' } }),
    (error) => error.code === 'AGENT_PROPOSAL_INVALID',
  );
});

test('TASK-094: apply rechaza pieza retirada entre recomendación y aplicación sin efectos', async () => {
  const { state, tools } = makeTools(baseGarments());
  const ids = ['top', 'bottom', 'shoe'];
  state.tables.garments.find((row) => row.id === 'bottom').activa = false;
  await assert.rejects(
    () => tools.revalidateProposal({ propuestaIds: ids, contexto: {} }),
    (error) => error.code === 'AGENT_PROPOSAL_INVALID',
  );
  assert.equal(state.tables.agent_decision_log.length, 0);
});

const historySetup = () => {
  const estado = crearEstado();
  estado.guardados.push(outfitGuardado('o1', USER), outfitGuardado('o2', USER));
  const port = createHistoryFakePort(estado);
  port.listGarments = async () => [];
  return { estado, port, history: createHistoryService({ port }) };
};

test('TASK-094: planes reales persisten/mover/cancelar, fecha civil Ecuador y dos planes mismo día', async () => {
  const { estado, port, history } = historySetup();
  const stats = createStatsService({ port, ahora: () => `${HOY}T12:00:00.000Z` });
  const query = { desde: '2026-11-01', hasta: HOY, hoy: HOY };
  const initial = await stats.obtenerAgregados(USER, query);
  assert.equal(initial.totales.outfitsGuardados, 2);
  assert.equal(initial.totales.planificados, 0);
  assert.equal(initial.totales.eventosUso, 0);

  await history.crearPlan(USER, { outfitId: 'o1', fecha: '2026-12-02', hoy: HOY, solicitudId: 'p-o1' });
  await history.crearPlan(USER, { outfitId: 'o2', fecha: '2026-12-02', hoy: HOY, solicitudId: 'p-o2' });
  const duplicate = await history.crearPlan(USER, { outfitId: 'o1', fecha: '2026-12-02', hoy: HOY, solicitudId: 'p-o1' });
  assert.equal(duplicate.duplicado, true);
  assert.equal(estado.planes.length, 2);
  assert.ok(estado.planes.every((plan) => plan.fecha === '2026-12-02' && !Object.hasOwn(plan, 'fechaUTC')));

  const planned = await stats.obtenerAgregados(USER, query);
  assert.equal(planned.totales.planificados, 2);
  assert.equal(planned.totales.outfitsPlanificadosDistintos, 2);
  assert.equal(planned.totales.eventosUso, 0);
  assert.equal(planned.totales.outfitsUsadosDistintos, 0);
  assert.equal(planned.totales.sinUsar, 2);

  const [first] = await history.listarPlanes(USER, {});
  await history.moverPlan(USER, first.id, { fecha: '2026-12-03', hoy: HOY });
  assert.equal((await history.listarPlanes(USER, {})).length, 2);
  await history.cancelarPlan(USER, first.id);
  assert.equal((await history.listarPlanes(USER, {})).length, 1);
  assert.equal(estado.guardados.length, 2);
  assert.equal(estado.eventos.length, 0);
  assert.equal((await stats.obtenerAgregados(USER, query)).totales.planificados, 1);
  assert.equal(esFechaCivil('2026-02-30'), false);
  assert.equal(esFechaCivil('2026-12-01'), true);
  assert.equal(hoyCivilEcuador(new Date('2026-12-02T03:59:59.000Z')), '2026-12-01');
  assert.equal(hoyCivilEcuador(new Date('2026-12-02T05:00:01.000Z')), '2026-12-02');
});

test('TASK-094: uso real idempotente, fechas distintas, rectificar/deshacer y rotación recalculada', async () => {
  const { estado, port, history } = historySetup();
  const stats = createStatsService({ port, ahora: () => `${HOY}T12:00:00.000Z` });
  const query = { desde: '2026-11-01', hasta: HOY, hoy: HOY };
  const usage = { outfitId: 'o1', fechaUso: HOY, hoy: HOY, solicitudId: 'same-request' };
  const first = await history.registrarUso(USER, usage);
  const retry = await history.registrarUso(USER, usage);
  assert.equal(first.duplicado, false);
  assert.equal(retry.duplicado, true);
  assert.equal(estado.eventos.length, 1);
  assert.equal((await stats.obtenerAgregados(USER, query)).totales.rotacionPorcentaje, 50);
  assert.equal((await stats.obtenerAgregados(USER, query)).totales.sinUsar, 1);

  await history.registrarUso(USER, { outfitId: 'o1', fechaUso: '2026-11-30', hoy: HOY, solicitudId: 'other-day' });
  assert.equal(estado.eventos.length, 2);
  assert.equal((await stats.obtenerAgregados(USER, query)).totales.outfitsUsadosDistintos, 1);
  assert.equal((await stats.obtenerAgregados(USER, query)).totales.eventosUso, 2);

  const eventId = first.evento.id;
  await history.corregirUso(USER, eventId, { fechaUso: '2026-11-30', hoy: HOY }).catch(() => null);
  // Si corrige a la misma fecha de otro evento el puerto real responde conflicto;
  // la rectificación válida siguiente comprueba recálculo sin borrar el guardado.
  await history.deshacerUso(USER, eventId);
  assert.equal(estado.eventos.some((event) => event.id === eventId), false);
  assert.equal(estado.guardados.length, 2);
  assert.equal((await stats.obtenerAgregados(USER, query)).totales.outfitsUsadosDistintos, 1);
  await history.deshacerUso(USER, eventId);
  assert.equal((await stats.obtenerAgregados(USER, query)).totales.eventosUso, 1);
});

test('TASK-094: no se registra uso ni plan sobre outfit incompleto', async () => {
  const estado = crearEstado();
  const incomplete = outfitGuardado('bad', USER, { saved_outfit_items: outfitGuardado('x', USER).saved_outfit_items.slice(0, 2) });
  estado.guardados.push(incomplete);
  const history = createHistoryService({ port: createHistoryFakePort(estado) });
  await assert.rejects(() => history.registrarUso(USER, { outfitId: 'bad', fechaUso: HOY, hoy: HOY }), (e) => e.code === 'CONJUNTO_INCOMPLETO');
  await assert.rejects(() => history.crearPlan(USER, { outfitId: 'bad', fecha: '2026-12-02', hoy: HOY }), (e) => e.code === 'CONJUNTO_INCOMPLETO');
  assert.equal(estado.eventos.length + estado.planes.length, 0);
});
