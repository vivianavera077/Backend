require('./support/env');
// Varias llamadas por prueba: se amplían los topes antes de importar las rutas.
process.env.AGENT_RATE_RECOMMEND = '50';
process.env.AGENT_RATE_FEEDBACK = '50';
process.env.AGENT_RATE_WINDOW_MINUTES = '1';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { createAgentController } = require('../src/controllers/agent.controller');
const { createTools } = require('../src/agent/tools');
const { createOrchestrator, REGLA_VERSION, decisionIdFor } = require('../src/agent/orchestrator');
const { createAgentRoutes } = require('../src/routes/agent.routes');
const errorHandler = require('../src/middlewares/errorHandler');
const app = require('../src/app');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, assertValidationDetails, findDetail } = require('./support/contract');

const USER_A = 'user-a';
const USER_B = 'user-b';
const TOKEN_A = 'jwt-A';
const TOKEN_B = 'jwt-B';

const jwtFijo = (req, res, next) => { req.userId = USER_A; next(); };
const jwtPorCabecera = (req, res, next) => {
  const userId = req.headers['x-test-user'];
  if (!userId) return res.status(401).json({ error: { code: 'TOKEN_MISSING', message: 'sin token' } });
  req.userId = userId;
  return next();
};
const ok = (req, res) => res.status(200).json({ data: { ok: true } });

const buildProbe = (controller, authenticate = jwtFijo) => {
  const probe = express();
  probe.use(express.json());
  probe.use('/api/v1/agent', createAgentRoutes(controller, { authenticate }));
  probe.use(errorHandler);
  return probe;
};

const stateConTokens = () => {
  const state = makeState();
  state.tokens[TOKEN_A] = USER_A;
  state.tokens[TOKEN_B] = USER_B;
  state.tables.garments.push(
    garment('g1', USER_A, { categoria: 'superior', color: 'azul', clima: 'templado', ocasion: 'diario' }),
    garment('g2', USER_A, { categoria: 'inferior', color: 'negro', clima: 'templado', ocasion: 'diario' }),
    garment('g3', USER_A, { categoria: 'calzado', color: 'marrón', clima: 'templado', ocasion: 'diario' }),
    garment('b1', USER_B, { categoria: 'superior', color: 'rojo', clima: 'templado', ocasion: 'diario' }),
    garment('b2', USER_B, { categoria: 'inferior', color: 'gris', clima: 'templado', ocasion: 'diario' }),
  );
  return { state, factory: createFakeClientFactory(state) };
};

const controllerDe = (factory) => createAgentController({
  configured: () => true,
  toolsForRequest: ({ jwt, userId }) => createTools({ jwt, userId, clientFactory: factory }),
});

const post = (baseUrl, path, body, headers = {}) => requestJson(baseUrl, `/api/v1/agent${path}`, {
  body,
  headers: { authorization: `Bearer ${TOKEN_A}`, ...headers },
});

test('RF-328: recommend registra decisión con IDs reales, sin fotos/coordenadas y sin duplicados', async () => {
  const { state, factory } = stateConTokens();
  const server = await startTestServer(buildProbe(controllerDe(factory)));
  try {
    const body = { contexto: { ocasion: 'diario', clima: 'templado', maxPropuestas: 2 } };
    const primera = await post(server.baseUrl, '/recommend', body);
    const segunda = await post(server.baseUrl, '/recommend', body);
    assert.equal(primera.status, 200);
    assert.equal(segunda.status, 200);
    assert.equal(state.tables.agent_decision_log.length, 1, 'unique(user_id, decision_id)');

    const fila = state.tables.agent_decision_log[0];
    assert.equal(fila.user_id, USER_A);
    assert.equal(fila.reglas_version, REGLA_VERSION);
    assert.equal(fila.modelo_version, 'v1');
    assert.match(fila.decision_id, /^dec-[0-9a-f]{24}$/);
    assert.equal(primera.body.data.trazabilidad.decisionId, fila.decision_id);
    assert.equal(fila.criterios.ocasion, 'diario');
    assert.equal(fila.criterios.clima, 'templado');
    const reales = new Set(state.tables.garments.map((g) => g.id));
    assert.ok(fila.propuesta_ids.length > 0);
    for (const id of fila.propuesta_ids) assert.ok(reales.has(id), 'solo IDs del inventario real');
    assert.equal(typeof fila.features.conteoPorRol, 'object');
    assert.equal(typeof fila.features.coincidenciasClima, 'number');
    assert.equal(typeof fila.features.coincidenciasOcasion, 'number');
    const texto = JSON.stringify(fila).toLowerCase();
    for (const dato of ['foto', 'photo', 'image', 'url', 'coorden', 'latitude', 'longitude', 'jwt', 'token', 'contraseña']) {
      assert.equal(texto.includes(dato), false, `la bitácora no debe contener ${dato}`);
    }
  } finally {
    await server.close();
  }
});

test('RF-328: decisionIdFor es estable para la misma entrada', () => {
  const criterios = { ocasion: 'diario', clima: 'templado' };
  assert.equal(
    decisionIdFor(USER_A, criterios, ['g1', 'g2']),
    decisionIdFor(USER_A, criterios, ['g1', 'g2']),
  );
  assert.notEqual(decisionIdFor(USER_A, criterios, ['g1']), decisionIdFor(USER_B, criterios, ['g1']));
});

test('RF-326: deshacer recalcula desde el historial sin borrarlo y enlaza el feedback', async () => {
  const { state, factory } = stateConTokens();
  const server = await startTestServer(buildProbe(controllerDe(factory)));
  try {
    await post(server.baseUrl, '/recommend', { contexto: { ocasion: 'diario' } });
    await post(server.baseUrl, '/feedback', { propuestaId: 'p1', valoracion: 1, contexto: { color: 'azul' } });
    await post(server.baseUrl, '/feedback', { propuestaId: 'p2', valoracion: 1, contexto: { estilo: 'casual' } });
    await post(server.baseUrl, '/feedback', { propuestaId: 'p3', valoracion: -1, contexto: { clima: 'lluvia' } });
    assert.deepEqual(state.tables.preference_model[0].pesos, {
      'clima:lluvia': -0.25, 'color:azul': 0.25, 'estilo:casual': 0.25,
    });
    const decision = state.tables.agent_decision_log[0];
    assert.equal(decision.feedback_id, state.tables.outfit_feedback[2].id, 'último feedback enlazado');

    const respuesta = await post(server.baseUrl, '/feedback/undo', {});
    assert.equal(respuesta.status, 200);
    assert.equal(respuesta.body.data.deshecho, true);
    assert.equal(respuesta.body.data.feedback_id, state.tables.outfit_feedback[2].id);
    assert.deepEqual(respuesta.body.data.pesos, { 'color:azul': 0.25, 'estilo:casual': 0.25 });
    assert.equal(state.tables.outfit_feedback.length, 3, 'el historial permanece intacto');
    assert.deepEqual(state.tables.preference_model[0].pesos, { 'color:azul': 0.25, 'estilo:casual': 0.25 });
  } finally {
    await server.close();
  }
});

test('RF-326: el último evento se elige por usuaria; A/B quedan aislados', async () => {
  const { state, factory } = stateConTokens();
  const server = await startTestServer(buildProbe(controllerDe(factory), jwtPorCabecera));
  const comoA = (path, body) => post(server.baseUrl, path, body, {
    authorization: `Bearer ${TOKEN_A}`, 'x-test-user': USER_A,
  });
  const comoB = (path, body) => post(server.baseUrl, path, body, {
    authorization: `Bearer ${TOKEN_B}`, 'x-test-user': USER_B,
  });
  try {
    await comoA('/feedback', { propuestaId: 'a1', valoracion: 1, contexto: { color: 'rojo' } });
    await comoB('/feedback', { propuestaId: 'b1', valoracion: 1, contexto: { color: 'verde' } });
    await comoB('/feedback', { propuestaId: 'b2', valoracion: 1, contexto: { estilo: 'formal' } });

    const undoA = await comoA('/feedback/undo', {});
    assert.equal(undoA.body.data.deshecho, true);
    assert.deepEqual(undoA.body.data.pesos, {}, 'A solo tenía un evento');
    assert.equal(state.tables.outfit_feedback.filter((f) => f.user_id === USER_A).length, 1, 'sin borrado');

    const undoB = await comoB('/feedback/undo', {});
    assert.equal(
      undoB.body.data.feedback_id,
      state.tables.outfit_feedback.find((f) => f.user_id === USER_B && f.propuesta_id === 'b2').id,
    );
    assert.deepEqual(undoB.body.data.pesos, { 'color:verde': 0.25 }, 'B conserva su evento anterior');
    assert.equal(state.tables.outfit_feedback.filter((f) => f.user_id === USER_B).length, 2);
  } finally {
    await server.close();
  }
});

test('RF-328: clear borra solo las decisiones propias y no toca otras tablas', async () => {
  const { state, factory } = stateConTokens();
  state.tables.outfit_feedback.push(
    { id: 'fa', user_id: USER_A, propuesta_id: 'p1', valoracion: 1, contexto: {} },
    { id: 'fb', user_id: USER_B, propuesta_id: 'p2', valoracion: -1, contexto: {} },
  );
  state.tables.preference_model.push(
    { user_id: USER_A, modelo_version: 'v1', pesos: { 'color:azul': 0.25 } },
    { user_id: USER_B, modelo_version: 'v1', pesos: { 'color:rojo': -0.25 } },
  );
  const herramientasA = createTools({ jwt: TOKEN_A, userId: USER_A, clientFactory: factory });
  const herramientasB = createTools({ jwt: TOKEN_B, userId: USER_B, clientFactory: factory });
  await herramientasA.logDecision({ decisionId: 'dec-a', criterios: { ocasion: 'diario' }, propuestaIds: ['g1'] });
  await herramientasB.logDecision({ decisionId: 'dec-b', criterios: { ocasion: 'diario' }, propuestaIds: ['b1'] });

  const server = await startTestServer(buildProbe(controllerDe(factory), jwtPorCabecera));
  try {
    const respuesta = await post(server.baseUrl, '/decisions/clear', { confirmacion: true }, {
      authorization: `Bearer ${TOKEN_A}`, 'x-test-user': USER_A,
    });
    assert.equal(respuesta.status, 200);
    assert.equal(respuesta.body.data.eliminadas, 1);
    assert.equal(respuesta.body.data.feedback_conservado, true);
    assert.deepEqual(state.tables.agent_decision_log.map((f) => f.decision_id), ['dec-b']);
    assert.equal(state.tables.outfit_feedback.length, 2, 'feedback intacto');
    assert.equal(state.tables.preference_model.length, 2, 'preferencias intactas');
    assert.equal(state.tables.garments.length, 5, 'prendas intactas');

    const otro = await createTools({ jwt: TOKEN_B, userId: USER_B, clientFactory: factory }).deleteDecisions(USER_B);
    assert.equal(otro.eliminadas, 1);
    assert.equal(state.tables.agent_decision_log.length, 0);
  } finally {
    await server.close();
  }
});

test('RF-326/328: las rutas nuevas responden 401 sin JWT antes que la validación', async () => {
  const server = await startTestServer();
  try {
    for (const path of ['/api/v1/agent/feedback/undo', '/api/v1/agent/decisions/clear']) {
      const respuesta = await requestJson(server.baseUrl, path, { body: { confirmacion: true, userId: USER_B } });
      assertErrorContract(respuesta, { status: 401, code: 'TOKEN_MISSING' });
    }
  } finally {
    await server.close();
  }
});

test('RF-326/328: Zod rechaza dueño en el cuerpo y borrado sin confirmación', async () => {
  const server = await startTestServer(buildProbe({
    recommend: ok, feedback: ok, reset: ok, undo: ok, clearDecisions: ok,
  }));
  try {
    const conOwner = await requestJson(server.baseUrl, '/api/v1/agent/feedback/undo', {
      body: { userId: USER_B },
    });
    const errorOwner = assertErrorContract(conOwner, { status: 400, code: 'VALIDATION_ERROR' });
    assert.ok(findDetail(assertValidationDetails(errorOwner), 'userId'));

    for (const body of [{}, { confirmacion: false }]) {
      const sinConfirmar = await requestJson(server.baseUrl, '/api/v1/agent/decisions/clear', { body });
      const error = assertErrorContract(sinConfirmar, { status: 400, code: 'VALIDATION_ERROR' });
      assert.ok(findDetail(assertValidationDetails(error), 'confirmacion'));
    }

    const confirmada = await requestJson(server.baseUrl, '/api/v1/agent/decisions/clear', {
      body: { confirmacion: true },
    });
    assert.equal(confirmada.status, 200);
  } finally {
    await server.close();
  }
});

test('RF-327: un fallo al escribir la bitácora degrada a 503 sin detalles de conexión', async () => {
  const MARCADOR = 'SECRETO_DE_CONEXION_NO_DEBE_APARECER';
  const { factory } = stateConTokens();
  const clientFactoryQueFalla = (jwt) => ({
    from(table) {
      if (table === 'agent_decision_log') throw new Error(`network down ${MARCADOR}`);
      return factory(jwt).from(table);
    },
  });
  const controller = createAgentController({
    configured: () => true,
    toolsForRequest: ({ jwt, userId }) => createTools({ jwt, userId, clientFactory: clientFactoryQueFalla }),
  });
  const server = await startTestServer(buildProbe(controller));
  try {
    const respuesta = await post(server.baseUrl, '/recommend', { contexto: { ocasion: 'diario' } });
    assertErrorContract(respuesta, { status: 503, code: 'SUPABASE_UNAVAILABLE' });
    assert.equal(respuesta.raw.includes(MARCADOR), false);
    assert.equal(respuesta.raw.includes('network down'), false);
  } finally {
    await server.close();
  }
});

test('RF-328: getFeedback y deleteDecisions rechazan un dueño distinto al del JWT', async () => {
  const { factory } = stateConTokens();
  const tools = createTools({ jwt: TOKEN_A, userId: USER_A, clientFactory: factory });
  assert.throws(() => tools.getFeedback(USER_B), (error) => error.code === 'AGENT_IDENTITY_INVALID');
  assert.throws(() => tools.deleteDecisions(USER_B), (error) => error.code === 'AGENT_IDENTITY_INVALID');
  assert.equal(createOrchestrator({ tools }).recommend.length > 0, true, 'orquestador intacto');
});
