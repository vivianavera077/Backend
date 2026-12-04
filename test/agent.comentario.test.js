require('./support/env');
// Varias valoraciones por prueba: se amplía el tope antes de importar las rutas.
process.env.AGENT_RATE_FEEDBACK = '50';
process.env.AGENT_RATE_RECOMMEND = '50';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { feedbackSchema, recommendSchema } = require('../src/validators/agent.validator');
const { createAgentController } = require('../src/controllers/agent.controller');
const { createTools, contextFields } = require('../src/agent/tools');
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
const COM = 'Me quedó apretado el hombro derecho';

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

const controllerDe = (factory) => createAgentController({
  configured: () => true,
  toolsForRequest: ({ jwt, userId }) => createTools({ jwt, userId, clientFactory: factory }),
});

const feedback = (baseUrl, body, headers = {}) =>
  requestJson(baseUrl, '/api/v1/agent/feedback', {
    body, headers: { authorization: `Bearer ${TOKEN_A}`, ...headers },
  });

test('TASK-022: comentario opcional válido, vacío se normaliza; motivo y dueño intactos', () => {
  const parsed = feedbackSchema.safeParse({
    propuestaId: 'p1', valoracion: 1,
    contexto: { motivo: 'prenda', comentario: `  ${COM}  ` },
  });
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.contexto.comentario, COM, 'texto recortado por trim');
  assert.equal(parsed.data.contexto.motivo, 'prenda', 'el enum de motivo no se altera');

  const vacio = feedbackSchema.safeParse({
    propuestaId: 'p1', valoracion: 1, contexto: { comentario: '   ' },
  });
  assert.equal(vacio.success, true);
  assert.equal(vacio.data.contexto.comentario, undefined, 'vacío equivale a no enviado');

  const ausente = feedbackSchema.safeParse({ propuestaId: 'p1', valoracion: 1, contexto: {} });
  assert.equal(ausente.data.contexto.comentario, undefined);

  // Regresiones mínimas del contrato existente (sin repetir las 86 pruebas).
  assert.equal(feedbackSchema.safeParse({
    propuestaId: 'p1', valoracion: 1, contexto: { motivo: 'talla' },
  }).success, false);
  assert.equal(feedbackSchema.safeParse({
    propuestaId: 'p1', valoracion: 1, userId: USER_B, contexto: {},
  }).success, false, 'ownerForbidden sigue intacto');
});

test('TASK-022: comentario de 281 caracteres responde 400 con detalle en contexto.comentario', async () => {
  const { factory } = stateConTokens();
  const servidor = await startTestServer(buildProbe(controllerDe(factory)));
  try {
    const respuesta = await feedback(servidor.baseUrl, {
      propuestaId: 'p1', valoracion: 1, contexto: { comentario: 'x'.repeat(281) },
    });
    const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
    assert.ok(findDetail(assertValidationDetails(error), 'contexto.comentario'));
  } finally {
    await servidor.close();
  }
});

test('TASK-022: comentario válido (280) se persiste en contexto jsonb y se lee igual en el historial', async () => {
  const { state, factory } = stateConTokens();
  const servidor = await startTestServer(buildProbe(controllerDe(factory)));
  try {
    const texto = 'A'.repeat(280);
    const respuesta = await feedback(servidor.baseUrl, {
      propuestaId: 'p1', valoracion: 1, contexto: { comentario: texto },
    });
    assert.equal(respuesta.status, 200);
    assert.equal(respuesta.body.data.registrado, true);
    assert.equal(state.tables.outfit_feedback.length, 1);
    const fila = state.tables.outfit_feedback[0];
    assert.equal(fila.contexto.comentario, texto);
    assert.equal(fila.contexto.comentario.length, 280, 'el comentario conserva hasta 280, no 80');
    assert.equal(fila.user_id, USER_A);

    const herramientas = createTools({ jwt: TOKEN_A, userId: USER_A, clientFactory: factory });
    const historial = await herramientas.getFeedback(USER_A);
    assert.equal(historial[0].contexto.comentario, texto, 'el historial conserva los 280 caracteres');
  } finally {
    await servidor.close();
  }
});

test('TASK-022: comentario vacío o solo espacios no se persiste', async () => {
  const { state, factory } = stateConTokens();
  const servidor = await startTestServer(buildProbe(controllerDe(factory)));
  try {
    const respuesta = await feedback(servidor.baseUrl, {
      propuestaId: 'p1', valoracion: 1, contexto: { motivo: 'color', comentario: '   ' },
    });
    assert.equal(respuesta.status, 200);
    const contexto = state.tables.outfit_feedback[0].contexto;
    assert.equal('comentario' in contexto, false, 'no se guarda clave vacía');
    assert.equal(contexto.motivo, 'color', 'el motivo sí se guarda');
  } finally {
    await servidor.close();
  }
});

test('TASK-022: comentario no cambia pesos; motivo y comentario conviven sin crear pesos nuevos', async () => {
  assert.deepEqual(model.applyFeedback({}, 1, { comentario: COM }), {});
  assert.deepEqual(model.applyFeedback({}, -1, { comentario: COM }), {});

  const { state, factory } = stateConTokens();
  const servidor = await startTestServer(buildProbe(controllerDe(factory)));
  try {
    const soloComentario = await feedback(servidor.baseUrl, {
      propuestaId: 'p1', valoracion: 1, contexto: { comentario: COM },
    });
    assert.equal(soloComentario.status, 200);
    assert.deepEqual(soloComentario.body.data.pesos, {}, 'sin color/estilo no hay peso');

    const mixto = await feedback(servidor.baseUrl, {
      propuestaId: 'p2', valoracion: 1,
      contexto: { color: 'azul', motivo: 'repeticion', comentario: COM },
    });
    assert.equal(mixto.status, 200);
    assert.equal(mixto.body.data.pesos['color:azul'], 0.25);
    assert.equal(Object.keys(mixto.body.data.pesos).some((clave) => /comentario/i.test(clave)), false);

    const fila = state.tables.outfit_feedback.find((f) => f.propuesta_id === 'p2');
    assert.equal(fila.contexto.comentario, COM);
    assert.equal(fila.contexto.motivo, 'repeticion');
    assert.equal(fila.contexto.color, 'azul');
  } finally {
    await servidor.close();
  }
});

test('TASK-022: dueño del feedback con comentario es el del JWT (A/B), nunca el del cuerpo', async () => {
  const { state, factory } = stateConTokens();
  const servidor = await startTestServer(buildProbe(controllerDe(factory), jwtPorCabecera));
  try {
    const comoA = await feedback(servidor.baseUrl, {
      propuestaId: 'p1', valoracion: 1, contexto: { comentario: 'comentario A' },
    }, { 'x-test-user': USER_A });
    assert.equal(comoA.status, 200);

    const comoB = await feedback(servidor.baseUrl, {
      propuestaId: 'p1', valoracion: -1, contexto: { comentario: 'comentario B' },
    }, { authorization: `Bearer ${TOKEN_B}`, 'x-test-user': USER_B });
    assert.equal(comoB.status, 200);

    const filas = state.tables.outfit_feedback;
    assert.deepEqual(filas.map((f) => f.user_id).sort(), [USER_A, USER_B]);
    assert.equal(filas.find((f) => f.user_id === USER_A).contexto.comentario, 'comentario A');
    assert.equal(filas.find((f) => f.user_id === USER_B).contexto.comentario, 'comentario B');

    const conCuerpo = await feedback(servidor.baseUrl, {
      propuestaId: 'p2', valoracion: 1, userId: USER_B, contexto: { comentario: 'intruso' },
    }, { 'x-test-user': USER_A });
    const error = assertErrorContract(conCuerpo, { status: 400, code: 'VALIDATION_ERROR' });
    assert.ok(findDetail(assertValidationDetails(error), 'userId'));
    assert.equal(filas.length, 2, 'no se registró para el dueño del cuerpo');
  } finally {
    await servidor.close();
  }
});

test('TASK-022: el comentario nunca es regla dura ni aparece en razones o explicaciones', () => {
  assert.deepEqual(contextFields.comentario, ['comentario']);

  const prenda = garment('c1', USER_A, {
    color: 'azul', comentario: 'texto distinto en la prenda',
  });
  const herramientas = createTools({ jwt: TOKEN_A, userId: USER_A, clientFactory: () => ({}) });
  const base = herramientas.evaluateCandidate(prenda, { color: 'azul' });
  const conComentario = herramientas.evaluateCandidate(prenda, {
    color: 'azul', comentario: 'debe ignorarse por completo',
  });
  assert.deepEqual(conComentario, base, 'no cambia elegibilidad, reglas ni razones');
  assert.equal(conComentario.elegible, true);
  assert.equal(conComentario.reglas.includes('comentario'), false);
  assert.equal(conComentario.razones.some((razon) => /ignorarse|comentario/i.test(razon)), false);

  // El esquema de recomendación ni siquiera deja pasar el texto al motor.
  const recomendacion = recommendSchema.parse({ contexto: { comentario: 'SECRETO' } });
  assert.equal('comentario' in recomendacion.contexto, false);
  const scored = model.rankingScore([prenda], {}, { color: 'azul', comentario: 'SECRETO' });
  assert.equal(scored[0].razones.some((razon) => /SECRETO/i.test(razon)), false);
});
