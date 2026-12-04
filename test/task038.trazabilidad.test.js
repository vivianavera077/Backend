'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTools } = require('../src/agent/tools');
const {
  createOrchestrator,
  buildCriterios,
  decisionIdFor,
} = require('../src/agent/orchestrator');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');

const USER = 'user-038';
const JWT = 'jwt-038';

const estadoBase = () => {
  const state = makeState();
  state.tokens[JWT] = USER;
  state.tables.garments.push(
    garment('u1', USER, { categoria: 'superior', nombre_etiqueta: 'Camisa', color: 'azul', clima: 'templado', ocasion: 'diario' }),
    garment('u2', USER, { categoria: 'inferior', nombre_etiqueta: 'Pantalón', color: 'negro', clima: 'templado', ocasion: 'diario' }),
    garment('u3', USER, { categoria: 'calzado', nombre_etiqueta: 'Zapatos', color: 'marrón', clima: 'templado', ocasion: 'diario' }),
  );
  const factory = createFakeClientFactory(state);
  const herramientas = createTools({ jwt: JWT, userId: USER, clientFactory: factory });
  const orchestrador = createOrchestrator({ tools: herramientas });
  return { state, factory, herramientas, orchestrador };
};

const recomendar = (orchestrador, contexto) =>
  orchestrador.recommend({ jwt: JWT, userId: USER, contexto });

// ---------------------------------------------------------------------------
// TASK-038 (obs. 22) — trazabilidad informativa, sin backfill ni datos sensibles
// ---------------------------------------------------------------------------

test('TASK-038 obs.22: la bitácora de una decisión nueva incluye prendasActuales y maxPropuestas', async () => {
  const { state, orchestrador } = estadoBase();
  const contexto = {
    ocasion: 'diario',
    clima: 'templado',
    prendasActuales: ['u2', 'u1'],
    maxPropuestas: 4,
  };
  const resultado = await recomendar(orchestrador, contexto);

  assert.ok(resultado.propuestas.length > 0, 'existe una decisión real que trazar');
  assert.equal(state.tables.agent_decision_log.length, 1);
  const fila = state.tables.agent_decision_log[0];

  assert.equal(fila.criterios.prendasActuales, 'u2,u1', 'IDs reales como texto acotado');
  assert.equal(fila.criterios.maxPropuestas, '4', 'tope como texto numérico');
  // Retrocompatibilidad: los campos ya trazados no se pierden.
  assert.equal(fila.criterios.ocasion, 'diario');
  assert.equal(fila.criterios.clima, 'templado');
  assert.equal(fila.criterios.modo, 'completo');
  assert.equal(fila.decision_id, resultado.trazabilidad.decisionId);

  const texto = JSON.stringify(fila).toLowerCase();
  for (const dato of ['foto', 'photo', 'image', 'url', 'coorden', 'latitude', 'longitude', 'jwt', 'token', 'contraseña']) {
    assert.equal(texto.includes(dato), false, `la bitácora no debe contener ${dato}`);
  }
});

test('TASK-038 obs.22: cliente sin los campos degrada a vacío/\'0\' sin romper', async () => {
  const { state, herramientas } = estadoBase();

  // Cliente anterior: omite ambos campos al llamar directamente la bitácora.
  const sinCampos = await herramientas.logDecision({
    decisionId: 'dec-sin-campos',
    criterios: { ocasion: 'diario' },
    propuestaIds: ['u1'],
  });
  assert.equal(sinCampos.registrada, true);
  assert.equal(state.tables.agent_decision_log.length, 1);
  const anterior = state.tables.agent_decision_log[0].criterios;
  assert.equal(anterior.ocasion, 'diario', 'los campos existentes se conservan');
  assert.equal(anterior.maxPropuestas, '0', '0 nunca es un tope válido: marca ausencia');
  assert.equal(Object.prototype.hasOwnProperty.call(anterior, 'prendasActuales'), false, 'vacío = campo omitido');

  // Llamador que entrega los tipos crudos (array y número): también normaliza.
  await herramientas.logDecision({
    decisionId: 'dec-crudos',
    criterios: { prendasActuales: ['g7', 'g8'], maxPropuestas: 2 },
    propuestaIds: ['u2'],
  });
  const crudos = state.tables.agent_decision_log[1].criterios;
  assert.equal(crudos.prendasActuales, 'g7,g8');
  assert.equal(crudos.maxPropuestas, '2');

  // Entrada inválida: degrada sin lanzar ni persistir datos de riesgo.
  await herramientas.logDecision({
    decisionId: 'dec-invalido',
    criterios: { prendasActuales: '   ', maxPropuestas: 'abc' },
    propuestaIds: ['u3'],
  });
  const invalido = state.tables.agent_decision_log[2].criterios;
  assert.equal(invalido.maxPropuestas, '0');
  assert.equal(Object.prototype.hasOwnProperty.call(invalido, 'prendasActuales'), false);
});

test('TASK-038 obs.22: decisionIdFor sigue estable y la instrumentación no lo altera', async () => {
  const { state, orchestrador } = estadoBase();
  const contexto = {
    ocasion: 'diario',
    prendasActuales: ['u1', 'u2'],
    maxPropuestas: 2,
  };
  const resultado = await recomendar(orchestrador, contexto);
  const criterios = buildCriterios(contexto);
  const idsLog = [...new Set(resultado.propuestas.flatMap((p) => p.propuestaIds))];

  // El ID persistido sigue calculándose con los criterios completos del v1.
  const esperado = decisionIdFor(USER, criterios, idsLog);
  assert.equal(esperado, resultado.trazabilidad.decisionId);
  assert.equal(esperado, decisionIdFor(USER, criterios, idsLog), 'idempotente');
  assert.equal(
    state.tables.agent_decision_log[0].decision_id,
    esperado,
    'añadir campos a la bitácora no cambia el ID',
  );

  // Los dos campos nuevos siguen distinguiendo decisiones como antes.
  assert.notEqual(
    decisionIdFor(USER, { ...criterios, prendasActuales: ['u2', 'u1'] }, idsLog),
    esperado,
  );
  assert.notEqual(
    decisionIdFor(USER, { ...criterios, maxPropuestas: 3 }, idsLog),
    esperado,
  );
});

test('TASK-038 obs.22: sin backfill; filas anteriores intactas y texto acotado', async () => {
  const { state, orchestrador } = estadoBase();
  const filaAnterior = {
    id: 'row-old',
    created_at: '2026-01-01T00:00:00.000Z',
    user_id: USER,
    decision_id: 'dec-old',
    criterios: { ocasion: 'diario', modo: 'completo' },
    propuesta_ids: ['u1'],
  };
  state.tables.agent_decision_log.push(filaAnterior);
  const copia = JSON.parse(JSON.stringify(filaAnterior));

  const largos = Array.from({ length: 12 }, (_, indice) => `prenda-${String(indice).padStart(2, '0')}-${'x'.repeat(40)}`);
  await recomendar(orchestrador, { prendasActuales: largos, maxPropuestas: 5 });

  assert.equal(state.tables.agent_decision_log.length, 2);
  assert.deepEqual(state.tables.agent_decision_log[0], copia, 'ninguna fila anterior se reescribe');

  const nueva = state.tables.agent_decision_log[1].criterios;
  assert.ok(nueva.prendasActuales.length > 0);
  assert.ok(nueva.prendasActuales.length <= 80, 'mismo patrón acotado que shortId');
  assert.equal(nueva.maxPropuestas, '5');
});
