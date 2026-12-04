require('./support/env');

// Parámetros deterministas del limitador del agente, fijados antes de importar `src/app`.
process.env.AGENT_RATE_RECOMMEND = '3';
process.env.AGENT_RATE_FEEDBACK = '2';
process.env.AGENT_RATE_WINDOW_MINUTES = '1';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const app = require('../src/app');
const errorHandler = require('../src/middlewares/errorHandler');
const { createAgentRoutes } = require('../src/routes/agent.routes');
const { createAgentController } = require('../src/controllers/agent.controller');
const { createTools } = require('../src/agent/tools');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, assertValidationDetails, findDetail } = require('./support/contract');

const USER_A = 'user-a';
const USER_A_TOKEN = 'jwt-A';

const jwtStub = (req, res, next) => { req.userId = USER_A; next(); };

// Doble de prueba: exige cabecera de usuario; sin ella responde 401 como el JWT real.
const jwtPorCabecera = (req, res, next) => {
  const userId = req.headers['x-test-user'];
  if (!userId) {
    return res.status(401).json({ error: { code: 'TOKEN_MISSING', message: 'Token de acceso no proporcionado.' } });
  }
  req.userId = userId;
  return next();
};

const buildProbe = (controller, authenticate = jwtStub) => {
  const probe = express();
  probe.use(express.json());
  // Doble de solo prueba del middleware JWT: fija req.userId como haría el claim `sub`.
  probe.use('/api/v1/agent', createAgentRoutes(controller, { authenticate }));
  probe.use(errorHandler);
  return probe;
};

const requestConHeaders = async (baseUrl, path, { body, headers = {} } = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const raw = await response.text();
  return { status: response.status, headers: response.headers, raw, body: raw ? JSON.parse(raw) : null };
};

const fakeState = () => {
  const state = makeState();
  state.tokens[USER_A_TOKEN] = USER_A;
  state.tables.garments.push(
    garment('g1', USER_A, { categoria: 'superior', color: 'azul', estilo: 'casual', ocasion: 'diario' }),
    garment('g2', USER_A, { categoria: 'inferior', color: 'negro', estilo: 'casual', ocasion: 'diario' }),
    garment('g3', USER_A, { categoria: 'calzado', color: 'marrón', estilo: 'casual', ocasion: 'diario' }),
  );
  return { state, factory: createFakeClientFactory(state) };
};

let server;
before(async () => { server = await startTestServer(); });
after(async () => { await server.close(); });

test('401 sin JWT en las tres rutas, antes que la validación del cuerpo', async () => {
  for (const path of ['/api/v1/agent/recommend', '/api/v1/agent/feedback', '/api/v1/agent/preferences/reset']) {
    const response = await requestJson(server.baseUrl, path, { body: { cualquier: 'dato' } });
    assertErrorContract(response, { status: 401, code: 'TOKEN_MISSING' });
  }
});

test('Zod responde 400 en entradas inválidas del agente', async () => {
  const probeServer = await startTestServer(buildProbe({ recommend() {}, feedback() {}, reset() {} }));
  try {
    const sinPieza = await requestJson(probeServer.baseUrl, '/api/v1/agent/recommend', {
      body: { contexto: { modo: 'cambiar' } },
    });
    const errorSinPieza = assertErrorContract(sinPieza, { status: 400, code: 'VALIDATION_ERROR' });
    assert.ok(findDetail(assertValidationDetails(errorSinPieza), 'contexto.prendaId'));

    const valoracion = await requestJson(probeServer.baseUrl, '/api/v1/agent/feedback', {
      body: { propuestaId: 'p1', valoracion: 0 },
    });
    assertErrorContract(valoracion, { status: 400, code: 'VALIDATION_ERROR' });
  } finally {
    await probeServer.close();
  }
});

test('sin Supabase configurado se degrada a 503 sin exponer configuración', async () => {
  const response = await requestJson(server.baseUrl, '/api/v1/agent/recommend', {
    headers: { authorization: 'Bearer token.de.prueba' },
    body: { contexto: {} },
  });
  assertErrorContract(response, { status: 503, code: 'AUTH_UNAVAILABLE' });
  assert.equal(response.raw.includes('SUPABASE_URL'), false);

  const probeServer = await startTestServer(buildProbe(createAgentController({ configured: () => false })));
  try {
    const directo = await requestJson(probeServer.baseUrl, '/api/v1/agent/recommend', { body: { contexto: {} } });
    assertErrorContract(directo, { status: 503, code: 'SUPABASE_UNAVAILABLE' });
  } finally {
    await probeServer.close();
  }
});

test('el dueño del body nunca sustituye al del JWT verificado', async () => {
  const probeServer = await startTestServer(buildProbe(createAgentController({ configured: () => false })));
  try {
    const response = await requestJson(probeServer.baseUrl, '/api/v1/agent/recommend', {
      body: { contexto: {}, userId: 'user-b' },
    });
    const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
    assert.ok(findDetail(assertValidationDetails(error), 'userId'));
  } finally {
    await probeServer.close();
  }
});

test('flujo real sobre Express: recomendación → feedback → feedback duplicado → reset', async () => {
  const { state, factory } = fakeState();
  const controller = createAgentController({
    configured: () => true,
    toolsForRequest: () => createTools({ jwt: USER_A_TOKEN, userId: USER_A, clientFactory: factory }),
  });
  const probeServer = await startTestServer(buildProbe(controller));
  try {
    const authHeader = { authorization: `Bearer ${USER_A_TOKEN}` };
    const recomendacion = await requestJson(probeServer.baseUrl, '/api/v1/agent/recommend', {
      body: { contexto: { ocasion: 'diario' } },
      headers: authHeader,
    });
    assert.equal(recomendacion.status, 200);
    assert.ok(Array.isArray(recomendacion.body.data.propuestas));
    const ids = new Set(state.tables.garments.map((g) => g.id));
    for (const propuesta of recomendacion.body.data.propuestas) {
      for (const id of propuesta.propuestaIds) assert.ok(ids.has(id), 'ID no presente en el inventario');
    }

    const feedback = await requestJson(probeServer.baseUrl, '/api/v1/agent/feedback', {
      body: { propuestaId: 'p1', valoracion: 1, contexto: { estilo: 'casual' } },
      headers: authHeader,
    });
    assert.equal(feedback.status, 200);
    assert.equal(state.tables.outfit_feedback.length, 1);
    assert.equal(state.tables.preference_model[0].pesos['estilo:casual'], 0.25);

    const repetido = await requestJson(probeServer.baseUrl, '/api/v1/agent/feedback', {
      body: { propuestaId: 'p1', valoracion: 1, contexto: { estilo: 'casual' } },
      headers: authHeader,
    });
    assert.equal(repetido.body.data.duplicado, true);
    assert.equal(state.tables.outfit_feedback.length, 1);
    assert.equal(state.tables.preference_model[0].pesos['estilo:casual'], 0.25);

    const reset = await requestJson(probeServer.baseUrl, '/api/v1/agent/preferences/reset', {
      body: {},
      headers: authHeader,
    });
    assert.equal(reset.status, 200);
    assert.deepEqual(reset.body.data.pesos, {});
    assert.equal(state.tables.outfit_feedback.length, 1, 'el reset conserva el historial');
  } finally {
    await probeServer.close();
  }
});

test('red caída: 503 genérico sin repetir tokens ni detalles de conexión', async () => {
  const marcador = 'TOKEN_SENSIBLE_NO_DEBE_APARECER';
  const controller = createAgentController({
    configured: () => true,
    toolsForRequest: () => createTools({
      jwt: marcador,
      userId: USER_A,
      clientFactory: () => { throw new Error(`network down ${marcador}`); },
    }),
  });
  const probeServer = await startTestServer(buildProbe(controller));
  try {
    const response = await requestJson(probeServer.baseUrl, '/api/v1/agent/recommend', {
      body: { contexto: {} },
      headers: { authorization: `Bearer ${marcador}` },
    });
    assertErrorContract(response, { status: 503, code: 'SUPABASE_UNAVAILABLE' });
    assert.equal(response.raw.includes(marcador), false);
  } finally {
    await probeServer.close();
  }
});

const controladorOk = () => {
  const ok = (req, res) => res.status(200).json({ data: { ok: true } });
  return { recommend: ok, feedback: ok, reset: ok };
};

const cuerpoValido = {
  '/api/v1/agent/recommend': { contexto: {} },
  '/api/v1/agent/feedback': { propuestaId: 'p1', valoracion: 1 },
  '/api/v1/agent/preferences/reset': {},
};

test('rate limit: 401 sin JWT antes del limitador y sin consumir contador', async () => {
  const probeServer = await startTestServer(buildProbe(controladorOk(), jwtPorCabecera));
  try {
    for (let i = 0; i < 5; i += 1) {
      const anonima = await requestJson(probeServer.baseUrl, '/api/v1/agent/recommend', {
        body: cuerpoValido['/api/v1/agent/recommend'],
      });
      assertErrorContract(anonima, { status: 401, code: 'TOKEN_MISSING' });
    }
    const autenticada = await requestJson(probeServer.baseUrl, '/api/v1/agent/recommend', {
      body: cuerpoValido['/api/v1/agent/recommend'],
      headers: { 'x-test-user': USER_A },
    });
    assert.equal(autenticada.status, 200);
  } finally {
    await probeServer.close();
  }
});

test('rate limit: 429 con Retry-After y RateLimit-Reset tras agotar /recommend', async () => {
  const probeServer = await startTestServer(buildProbe(controladorOk(), jwtPorCabecera));
  try {
    for (let i = 0; i < 3; i += 1) {
      const respuesta = await requestJson(probeServer.baseUrl, '/api/v1/agent/recommend', {
        body: cuerpoValido['/api/v1/agent/recommend'],
        headers: { 'x-test-user': USER_A },
      });
      assert.equal(respuesta.status, 200);
    }
    const bloqueada = await requestConHeaders(probeServer.baseUrl, '/api/v1/agent/recommend', {
      body: cuerpoValido['/api/v1/agent/recommend'],
      headers: { 'x-test-user': USER_A },
    });
    assertErrorContract(bloqueada, { status: 429, code: 'RATE_LIMITED' });
    assert.equal(bloqueada.headers.get('ratelimit-limit'), '3');
    const reintento = Number(bloqueada.headers.get('retry-after'));
    assert.ok(Number.isFinite(reintento) && reintento > 0, 'Retry-After presente y positivo');
    assert.ok(bloqueada.headers.has('ratelimit-reset'), 'RateLimit-Reset presente para el cliente');
  } finally {
    await probeServer.close();
  }
});

test('rate limit: la clave es el usuario, no la IP compartida', async () => {
  const probeServer = await startTestServer(buildProbe(controladorOk(), jwtPorCabecera));
  try {
    const path = '/api/v1/agent/recommend';
    for (let i = 0; i < 3; i += 1) {
      const respuesta = await requestJson(probeServer.baseUrl, path, {
        body: cuerpoValido[path], headers: { 'x-test-user': 'user-a' },
      });
      assert.equal(respuesta.status, 200);
    }
    const agotada = await requestJson(probeServer.baseUrl, path, {
      body: cuerpoValido[path], headers: { 'x-test-user': 'user-a' },
    });
    assertErrorContract(agotada, { status: 429, code: 'RATE_LIMITED' });
    const otraUsuaria = await requestJson(probeServer.baseUrl, path, {
      body: cuerpoValido[path], headers: { 'x-test-user': 'user-b' },
    });
    assert.equal(otraUsuaria.status, 200, 'otra usuaria tiene contador propio');
  } finally {
    await probeServer.close();
  }
});

test('rate limit: cadena JWT → rateLimit → validate', async () => {
  const probeServer = await startTestServer(buildProbe(controladorOk(), jwtPorCabecera));
  try {
    const invalida = { contexto: { modo: 'cambiar' } }; // falta contexto.prendaId
    for (let i = 0; i < 3; i += 1) {
      const respuesta = await requestJson(probeServer.baseUrl, '/api/v1/agent/recommend', {
        body: invalida, headers: { 'x-test-user': USER_A },
      });
      assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
    }
    const agotada = await requestJson(probeServer.baseUrl, '/api/v1/agent/recommend', {
      body: invalida, headers: { 'x-test-user': USER_A },
    });
    // 429 y no 400: el limitador se ejecuta antes de la validación.
    assertErrorContract(agotada, { status: 429, code: 'RATE_LIMITED' });
  } finally {
    await probeServer.close();
  }
});

test('rate limit: feedback y reset estrictos, con contadores propios', async () => {
  const probeServer = await startTestServer(buildProbe(controladorOk(), jwtPorCabecera));
  try {
    for (const path of ['/api/v1/agent/feedback', '/api/v1/agent/preferences/reset']) {
      for (let i = 0; i < 2; i += 1) {
        const respuesta = await requestJson(probeServer.baseUrl, path, {
          body: cuerpoValido[path], headers: { 'x-test-user': USER_A },
        });
        assert.equal(respuesta.status, 200);
      }
      const agotada = await requestConHeaders(probeServer.baseUrl, path, {
        body: cuerpoValido[path], headers: { 'x-test-user': USER_A },
      });
      assertErrorContract(agotada, { status: 429, code: 'RATE_LIMITED' });
      assert.ok(agotada.headers.has('retry-after'));
    }
    const recomendacion = await requestJson(probeServer.baseUrl, '/api/v1/agent/recommend', {
      body: cuerpoValido['/api/v1/agent/recommend'], headers: { 'x-test-user': USER_A },
    });
    assert.equal(recomendacion.status, 200, 'el tope de feedback no agota recommend');
  } finally {
    await probeServer.close();
  }
});
