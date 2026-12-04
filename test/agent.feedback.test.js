require('./support/env');
// Varias llamadas de feedback por prueba: se amplía el tope antes de importar las rutas.
process.env.AGENT_RATE_FEEDBACK = '50';
process.env.AGENT_RATE_RECOMMEND = '50';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { feedbackSchema } = require('../src/validators/agent.validator');
const { createAgentController } = require('../src/controllers/agent.controller');
const { createTools } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const model = require('../src/agent/preferences.model');
const { createAgentRoutes } = require('../src/routes/agent.routes');
const errorHandler = require('../src/middlewares/errorHandler');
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

const buildProbe = (controller, authenticate = jwtFijo) => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/agent', createAgentRoutes(controller, { authenticate }));
  app.use(errorHandler);
  return app;
};

const stateConTokens = () => {
  const state = makeState();
  state.tokens[TOKEN_A] = USER_A;
  state.tokens[TOKEN_B] = USER_B;
  return { state, factory: createFakeClientFactory(state) };
};

// El controlador deriva herramientas y dueño del JWT/claim, nunca del cuerpo.
const controllerDe = (factory) => createAgentController({
  configured: () => true,
  toolsForRequest: ({ jwt, userId }) => createTools({ jwt, userId, clientFactory: factory }),
});

const feedback = (baseUrl, body, headers = {}) =>
  requestJson(baseUrl, '/api/v1/agent/feedback', {
    body, headers: { authorization: `Bearer ${TOKEN_A}`, ...headers },
  });

test('RF-323: feedbackSchema acepta los cuatro motivos y rechaza otros; ownerForbidden intacto', () => {
  for (const motivo of ['color', 'estilo', 'prenda', 'repeticion']) {
    const parsed = feedbackSchema.safeParse({ propuestaId: 'p1', valoracion: 1, contexto: { motivo } });
    assert.equal(parsed.success, true, `motivo ${motivo} debe ser válido`);
    assert.equal(parsed.data.contexto.motivo, motivo);
  }
  assert.equal(
    feedbackSchema.safeParse({ propuestaId: 'p1', valoracion: 1, contexto: { motivo: 'talla' } }).success,
    false,
  );
  assert.equal(
    feedbackSchema.safeParse({ propuestaId: 'p1', valoracion: 1, userId: USER_B, contexto: {} }).success,
    false,
    'el dueño del cuerpo sigue prohibido',
  );
});

test('RF-323: motivo inválido responde 400 con detalle en contexto.motivo', async () => {
  const { factory } = stateConTokens();
  const server = await startTestServer(buildProbe(controllerDe(factory)));
  try {
    const response = await feedback(server.baseUrl, {
      propuestaId: 'p1', valoracion: 1, contexto: { motivo: 'talla' },
    });
    const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
    assert.ok(findDetail(assertValidationDetails(error), 'contexto.motivo'));
  } finally {
    await server.close();
  }
});

test('RF-323: motivo se persiste en contexto jsonb; duplicado no aprende dos veces', async () => {
  const { state, factory } = stateConTokens();
  const server = await startTestServer(buildProbe(controllerDe(factory)));
  try {
    const body = { propuestaId: 'p1', valoracion: 1, contexto: { color: 'azul', motivo: 'color' } };
    const first = await feedback(server.baseUrl, body);
    assert.equal(first.status, 200);
    assert.equal(first.body.data.registrado, true);
    assert.equal(state.tables.outfit_feedback.length, 1);
    assert.equal(state.tables.outfit_feedback[0].user_id, USER_A);
    assert.equal(state.tables.outfit_feedback[0].contexto.motivo, 'color');
    assert.equal(state.tables.outfit_feedback[0].contexto.color, 'azul');
    assert.equal(state.tables.preference_model[0].pesos['color:azul'], 0.25);

    const again = await feedback(server.baseUrl, body);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.duplicado, true);
    assert.equal(state.tables.outfit_feedback.length, 1, 'anti-duplicado conserva el histórico');
    assert.equal(state.tables.preference_model[0].pesos['color:azul'], 0.25, 'no aprende dos veces');
  } finally {
    await server.close();
  }
});

test('RF-323: el dueño del registro es el del JWT verificado (A/B), nunca el del cuerpo', async () => {
  const { state, factory } = stateConTokens();
  const server = await startTestServer(buildProbe(controllerDe(factory), jwtPorCabecera));
  try {
    const comoA = await feedback(server.baseUrl,
      { propuestaId: 'p1', valoracion: 1, contexto: { motivo: 'estilo' } },
      { 'x-test-user': USER_A });
    assert.equal(comoA.status, 200);

    const comoB = await feedback(server.baseUrl,
      { propuestaId: 'p1', valoracion: -1, contexto: { motivo: 'prenda' } },
      { authorization: `Bearer ${TOKEN_B}`, 'x-test-user': USER_B });
    assert.equal(comoB.status, 200);

    const dueños = state.tables.outfit_feedback.map((fila) => fila.user_id).sort();
    assert.deepEqual(dueños, [USER_A, USER_B]);
    assert.equal(state.tables.outfit_feedback.find((f) => f.user_id === USER_B).contexto.motivo, 'prenda');

    const conBodyOwner = await feedback(server.baseUrl,
      { propuestaId: 'p2', valoracion: 1, userId: 'user-c', contexto: {} },
      { 'x-test-user': USER_A });
    const error = assertErrorContract(conBodyOwner, { status: 400, code: 'VALIDATION_ERROR' });
    assert.ok(findDetail(assertValidationDetails(error), 'userId'));
    assert.equal(state.tables.outfit_feedback.length, 2, 'no se registró para user-c');
  } finally {
    await server.close();
  }
});

test('RF-323: color/estilo ajustan peso; prenda/repetición solo auditoría', async () => {
  const conColor = model.applyFeedback({}, 1, { color: 'azul' });
  const conEstilo = model.applyFeedback({}, 1, { estilo: 'casual' });
  assert.equal(conColor['color:azul'], 0.25);
  assert.equal(conEstilo['estilo:casual'], 0.25);
  assert.deepEqual(model.applyFeedback({}, 1, { motivo: 'prenda' }), {});
  assert.deepEqual(model.applyFeedback({}, 1, { motivo: 'repeticion' }), {});
  const mixto = model.applyFeedback({}, 1, { color: 'rojo', motivo: 'prenda' });
  assert.equal(mixto['color:rojo'], 0.25);
  assert.equal(Object.keys(mixto).some((k) => /prenda|repeticion|motivo/.test(k)), false);

  const { state, factory } = stateConTokens();
  const server = await startTestServer(buildProbe(controllerDe(factory)));
  try {
    const response = await feedback(server.baseUrl, {
      propuestaId: 'p3', valoracion: 1, contexto: { motivo: 'repeticion' },
    });
    assert.equal(response.status, 200);
    assert.equal(state.tables.outfit_feedback[0].contexto.motivo, 'repeticion');
    assert.deepEqual(response.body.data.pesos, {}, 'sin contexto de color/ocasión/clima/estilo no hay peso');
  } finally {
    await server.close();
  }
});

test('RF-324: razones 2–3, sin duplicadas, breves y derivadas de metadatos reales', () => {
  const prenda = garment('x1', USER_A, {
    color: 'azul', estilo: 'casual', ocasion: 'diario', clima: 'templado',
  });
  const [scored] = model.rankingScore([prenda], { 'color:azul': 0.5 }, {
    color: 'azul', ocasion: 'diario', clima: 'templado', estilo: 'casual',
  });
  const razones = scored.razones;
  assert.ok(razones.length >= 2 && razones.length <= 3, `razones: ${JSON.stringify(razones)}`);
  assert.equal(new Set(razones).size, razones.length, 'sin razones duplicadas');
  assert.ok(razones.includes('Te gusta el color azul'));
  for (const razon of razones) {
    assert.ok(razon.length <= 40, `texto breve: ${razon}`);
    assert.equal(/preferencia personal|modelo|generativo|solicitado|\(|id\b/i.test(razon), false, razon);
  }
  // Sin metadatos ni peso no se inventa clima, color ni ninguna razón.
  const sinDatos = model.rankingScore([garment('x2', USER_A, {})], {}, {})[0].razones;
  assert.deepEqual(sinDatos, []);
});

test('RF-324: ancla, dedup, combinación única y razones limitadas tras el cambio', async () => {
  const state = makeState();
  state.tokens[TOKEN_A] = USER_A;
  state.tables.garments.push(
    garment('a1', USER_A, { nombre_etiqueta: 'Blusa anclada', categoria: 'superior', color: 'azul' }),
    garment('a2', USER_A, { nombre_etiqueta: 'Falda', categoria: 'inferior' }),
    garment('a3', USER_A, { nombre_etiqueta: 'Tenis', categoria: 'calzado' }),
  );
  const tools = createTools({ jwt: TOKEN_A, userId: USER_A, clientFactory: createFakeClientFactory(state) });
  const resultado = await createOrchestrator({ tools }).recommend({
    jwt: TOKEN_A, userId: USER_A, contexto: { ancla: 'a1', color: 'azul', maxPropuestas: 3 },
  });
  assert.equal(resultado.propuestas.length, 1, 'deduplicación por firma');
  assert.match(resultado.explicacion, /Solo hay una combinación válida/);
  for (const propuesta of resultado.propuestas) {
    assert.ok(propuesta.propuestaIds.includes('a1'), 'el ancla permanece');
    assert.ok(propuesta.razones.length <= model.MAX_RAZONES);
    assert.equal(new Set(propuesta.razones).size, propuesta.razones.length);
  }
});
