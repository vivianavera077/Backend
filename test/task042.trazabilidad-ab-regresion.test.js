'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { recommendSchema } = require('../src/validators/agent.validator');
const { createTools, LOG_CRITERIO_FIELDS } = require('../src/agent/tools');
const {
  createOrchestrator,
  buildCriterios,
  decisionIdFor,
  criteriosParaLog,
  REGLA_VERSION,
  REGLA_VERSION_V2,
  V2_FIELDS,
} = require('../src/agent/orchestrator');
const model = require('../src/agent/preferences.model');
const { createAgentController } = require('../src/controllers/agent.controller');
const { createAgentRoutes } = require('../src/routes/agent.routes');
const errorHandler = require('../src/middlewares/errorHandler');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');
const { startTestServer, requestJson } = require('./support/server');

const USER_A = 'user-t042-a';
const USER_B = 'user-t042-b';
const JWT_A = 'jwt-t042-a';
const JWT_B = 'jwt-t042-b';

const principal = (id, userId, extra = {}) => garment(id, userId, {
  categoria: 'superior',
  nombre_etiqueta: `Prenda ${id}`,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'templado',
  activa: true,
  ...extra,
});

const accesorio = (id, userId, extra = {}) => garment(id, userId, {
  categoria: 'accesorios',
  subcategoria: 'collar',
  nombre_etiqueta: `Accesorio ${id}`,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'templado',
  activa: true,
  ...extra,
});

const estado = () => {
  const state = makeState();
  state.tokens[JWT_A] = USER_A;
  state.tokens[JWT_B] = USER_B;
  state.tables.garments.push(
    principal('p1', USER_A, { categoria: 'superior' }),
    principal('p2', USER_A, { categoria: 'inferior' }),
    principal('p3', USER_A, { categoria: 'calzado' }),
    accesorio('acc-propia', USER_A),
    garment('b1', USER_B, { categoria: 'superior', activa: true, disponible: true, color: 'rojo' }),
    garment('b2', USER_B, { categoria: 'inferior', activa: true, disponible: true, color: 'rojo', estilo: 'casual' }),
    garment('b3', USER_B, { categoria: 'calzado', activa: true, disponible: true, color: 'rojo', estilo: 'casual' }),
    accesorio('b-acc', USER_B),
  );
  const factory = createFakeClientFactory(state);
  return { state, factory };
};

const recomendar = (factory, contexto, jwt = JWT_A, userId = USER_A) => createOrchestrator({
  tools: createTools({ jwt, userId, clientFactory: factory }),
}).recommend({ jwt, userId, contexto });

const idsDe = (resultado) => [...new Set(resultado.propuestas.flatMap((p) => p.propuestaIds))];

// ---------------------------------------------------------------------------
// Trazabilidad y versión de reglas
// ---------------------------------------------------------------------------

test('TASK-042 trazabilidad: la versión 2 se registra solo con valores nuevos', async () => {
  const { state, factory } = estado();

  const v1 = await recomendar(factory, { ocasion: 'diario' });
  assert.equal(v1.trazabilidad.v2Activo, false);
  assert.equal(v1.trazabilidad.reglasVersion, REGLA_VERSION);
  assert.equal(state.tables.agent_decision_log[0].reglas_version, REGLA_VERSION);

  const v2 = await recomendar(factory, { ocasion: 'diario', maxAccesorios: 2 });
  assert.equal(v2.trazabilidad.v2Activo, true);
  assert.equal(v2.trazabilidad.reglasVersion, REGLA_VERSION_V2);
  assert.equal(state.tables.agent_decision_log[1].reglas_version, REGLA_VERSION_V2);

  const defaults = await recomendar(factory, {
    estilos: [], ocasiones: [], incluirChaqueta: null, maxAccesorios: 1, patron: null,
  });
  assert.equal(defaults.trazabilidad.v2Activo, false, 'defaults explícitos siguen siendo v1');
});

test('TASK-042 trazabilidad: decisionIdFor distingue cada campo nuevo y es estable', () => {
  const ids = ['p1', 'p2', 'p3'];
  const base = decisionIdFor(USER_A, buildCriterios({}), ids);
  assert.equal(base, decisionIdFor(USER_A, buildCriterios({}), ids), 'idempotente');
  const variantes = [
    { estilos: ['casual'] },
    { ocasiones: ['diario'] },
    { incluirChaqueta: true },
    { incluirChaqueta: false },
    { maxAccesorios: 2 },
    { patron: 'rayas' },
  ];
  for (const variante of variantes) {
    const distinto = decisionIdFor(USER_A, buildCriterios(variante), ids);
    assert.notEqual(distinto, base, JSON.stringify(variante));
  }
  assert.notEqual(base, decisionIdFor(USER_B, buildCriterios({}), ids), 'aislamiento por dueño');
});

test('TASK-042 trazabilidad: criteriosParaLog y LOG_CRITERIO_FIELDS serializan los campos v2', async () => {
  const criterios = buildCriterios({
    estilos: ['casual', 'formal'], ocasiones: ['diario'],
    incluirChaqueta: false, maxAccesorios: 3, patron: 'rayas',
  });
  const log = criteriosParaLog(criterios);
  assert.equal(log.estilos, 'casual,formal');
  assert.equal(log.ocasiones, 'diario');
  assert.equal(log.incluirChaqueta, 'false');
  assert.equal(log.maxAccesorios, '3');
  assert.equal(log.patron, 'rayas');
  for (const campo of V2_FIELDS) {
    assert.ok(LOG_CRITERIO_FIELDS.includes(campo), `falta ${campo} en la lista de persistencia`);
  }
  const logV1 = criteriosParaLog(buildCriterios({}));
  for (const campo of V2_FIELDS) {
    assert.equal(Object.prototype.hasOwnProperty.call(logV1, campo), false, campo);
  }

  const { state, factory } = estado();
  await recomendar(factory, {
    incluirAccesorios: true, maxAccesorios: 2, estilos: ['casual'],
    ocasiones: ['diario'], incluirChaqueta: false, patron: 'rayas',
  });
  const fila = state.tables.agent_decision_log[0];
  assert.equal(fila.criterios.estilos, 'casual');
  assert.equal(fila.criterios.ocasiones, 'diario');
  assert.equal(fila.criterios.incluirChaqueta, 'false');
  assert.equal(fila.criterios.maxAccesorios, '2');
  assert.equal(fila.criterios.patron, 'rayas');
  const texto = JSON.stringify(fila).toLowerCase();
  for (const dato of ['foto', 'photo', 'jwt', 'token', 'contraseña', 'latitude', 'longitude']) {
    assert.equal(texto.includes(dato), false, `la bitácora no debe contener ${dato}`);
  }
});

// ---------------------------------------------------------------------------
// A/B por JWT y regresión RF-401..407 con campos v2 activos
// ---------------------------------------------------------------------------

test('TASK-042 A/B por JWT: cada cuenta ve solo su inventario con contexto v2', async () => {
  const { state, factory } = estado();
  const controller = createAgentController({
    configured: () => true,
    toolsForRequest: ({ jwt, userId }) => createTools({ jwt, userId, clientFactory: factory }),
  });
  const authenticate = (req, res, next) => {
    const userId = req.headers['x-test-user'];
    if (!userId) return res.status(401).json({ error: { code: 'TOKEN_MISSING', message: 'sin token' } });
    req.userId = userId;
    return next();
  };
  const probe = express();
  probe.use(express.json());
  probe.use('/api/v1/agent', createAgentRoutes(controller, { authenticate }));
  probe.use(errorHandler);
  const server = await startTestServer(probe);
  try {
    const body = { contexto: { incluirAccesorios: true, maxAccesorios: 2, estilos: ['casual'] } };
    const comoA = await requestJson(server.baseUrl, '/api/v1/agent/recommend', {
      body,
      headers: { authorization: `Bearer ${JWT_A}`, 'x-test-user': USER_A },
    });
    assert.equal(comoA.status, 200);
    const idsA = idsDe({ propuestas: comoA.body.data.propuestas });
    assert.ok(idsA.includes('acc-propia'));
    assert.equal(idsA.includes('b-acc'), false);

    const comoB = await requestJson(server.baseUrl, '/api/v1/agent/recommend', {
      body,
      headers: { authorization: `Bearer ${JWT_B}`, 'x-test-user': USER_B },
    });
    assert.equal(comoB.status, 200);
    const idsB = idsDe({ propuestas: comoB.body.data.propuestas });
    assert.equal(idsB.includes('acc-propia'), false);
    assert.ok(idsB.includes('b-acc'), 'B ve su propia prenda con el mismo contexto v2');
    assert.equal(state.tables.garments.find((g) => g.id === 'acc-propia').user_id, USER_A);
  } finally {
    await server.close();
  }
});

test('TASK-042 ownerForbidden: identidad del cuerpo sigue rechazada con campos v2', () => {
  for (const campo of ['userId', 'user_id']) {
    assert.equal(recommendSchema.safeParse({
      contexto: { maxAccesorios: 3, incluirChaqueta: true }, [campo]: USER_B,
    }).success, false, campo);
  }
});

test('TASK-042 regresión RF-401..407: inventario real, reglas duras, topes y edición de color', async () => {
  const { state, factory } = estado();
  state.tables.garments.push(
    accesorio('acc-inactiva', USER_A, { subcategoria: 'pulsera', activa: false }),
    accessoryLavanderia(),
    accesorio('acc-rojo', USER_A, { subcategoria: 'reloj', color: 'rojo' }),
    garment('car-1', USER_A, {
      categoria: 'carteras', subcategoria: 'crossbody', nombre_etiqueta: 'Cartera 1',
      color: 'azul', estilo: 'casual', ocasion: 'diario', clima: 'templado',
      activa: true, disponible: true,
    }),
  );
  const contexto = {
    incluirAccesorios: true, incluirCartera: true, maxAccesorios: 3,
    color: 'azul', estilos: ['casual'], ocasiones: ['diario'], clima: 'templado',
  };
  const resultado = await recomendar(factory, contexto);
  const ids = idsDe(resultado);
  assert.ok(resultado.propuestas.length > 0);
  assert.ok(ids.includes('acc-propia'));
  for (const prohibido of ['acc-inactiva', 'acc-lavanderia', 'acc-rojo', 'b-acc']) {
    assert.equal(ids.includes(prohibido), false, `RF-401/402: ${prohibido} no es elegible`);
  }
  for (const propuesta of resultado.propuestas) {
    assert.equal(propuesta.propuestaIds.filter((id) => id.startsWith('car-')).length, 1);
    assert.equal(new Set(propuesta.propuestaIds).size, propuesta.propuestaIds.length);
  }

  const sinComplementos = await recomendar(factory, {
    ...contexto, incluirAccesorios: false, incluirCartera: false,
  });
  assert.equal(idsDe(sinComplementos).some((id) => id.startsWith('acc-') || id.startsWith('car-')), false);

  // RF-407: editar el color dominante de una ficha existente cambia la próxima
  // recomendación sin duplicar la ficha ni crear reglas nuevas.
  const ficha = state.tables.garments.find((g) => g.id === 'acc-propia');
  ficha.color = 'gris';
  ficha.color_dominante = 'rojo';
  const despues = await recomendar(factory, contexto);
  assert.equal(idsDe(despues).includes('acc-propia'), false);
  assert.equal(state.tables.garments.filter((g) => g.id === 'acc-propia').length, 1);
});

function accessoryLavanderia() {
  return accesorio('acc-lavanderia', USER_A, {
    subcategoria: 'gafas', disponible: false, estado: 'lavandería',
  });
}

test('TASK-042 feedback y deshacer siguen reversibles sin canales de aprendizaje nuevos', () => {
  const inicial = model.initialWeights();
  const una = model.applyFeedback(inicial, 1, { color: 'azul', patron: 'rayas' });
  assert.equal(una['color:azul'], model.FEEDBACK_STEP || 0.25);
  const dosVeces = model.applyFeedback(una, 1, { color: 'azul' });
  const deshecho = model.applyFeedback(dosVeces, -1, { color: 'azul' });
  const original = model.applyFeedback(deshecho, -1, { color: 'azul' });
  assert.deepEqual(Object.keys(original).filter((k) => k.startsWith('color:')), []);
});
