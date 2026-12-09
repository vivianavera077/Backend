'use strict';

require('./support/env');

// Determinista: sin clave de Groq aunque el archivo `.env` real de la máquina
// exista (dotenv no sobrescribe variables ya definidas).
process.env.GROQ_API_KEY = '';
process.env.GROQ_MODEL = '';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const app = require('../src/app');
const errorHandler = require('../src/middlewares/errorHandler');
const { createGenerateOutfitRoutes } = require('../src/routes/generateOutfit.routes');
const { createGenerateOutfitController } = require('../src/controllers/generateOutfit.controller');
const { createGenerateOutfitService } = require('../src/services/generateOutfit.service');
const { createGroqClient } = require('../src/services/groq.port');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, assertValidationDetails, findDetail } = require('./support/contract');

const USER_A = 'user-a';
const USER_B = 'user-b';
const RUTAS = ['/api/v1/generate-outfit', '/api/generate-outfit'];

const ROLES = Object.freeze({
  g1: 'superior',
  g2: 'inferior',
  g3: 'calzado',
  g4: 'vestido',
  g5: 'calzado',
  g6: 'superior',
});

const COMBOS = Object.freeze([
  ['g1', 'g2', 'g3'],
  ['g1', 'g2', 'g5'],
  ['g6', 'g2', 'g3'],
  ['g6', 'g2', 'g5'],
  ['g4', 'g3'],
]);

const inventarioA = () => [
  { id: 'g1', user_id: USER_A, categoria: 'superior', activa: true, disponible: true, color: 'azul', foto_path: 'privada/g1.jpg' },
  { id: 'g2', user_id: USER_A, categoria: 'inferior', activa: true, disponible: true, color: 'negro' },
  { id: 'g3', user_id: USER_A, categoria: 'calzado', activa: true, disponible: true, color: 'marrón' },
  { id: 'g4', user_id: USER_A, categoria: 'vestido', activa: true, disponible: true, color: 'rojo' },
  { id: 'g5', user_id: USER_A, categoria: 'calzado', activa: true, disponible: true, color: 'blanco' },
  { id: 'g6', user_id: USER_A, categoria: 'superior', activa: true, disponible: true, color: 'verde' },
];

const respuestaValida = () => ({
  propuestas: COMBOS.map((ids) => ({
    prendas: ids.map((id) => ({ garmentId: id, rol: ROLES[id] })),
    explicacion: `Combina ${ids.join(', ')}.`,
  })),
});

const groqFalso = (contenido) => {
  const seen = [];
  return {
    model: 'llama-3.1-8b-instant',
    isConfigured: () => true,
    complete: async (entrada) => {
      seen.push(entrada);
      if (contenido instanceof Error) throw contenido;
      return contenido;
    },
    seen,
  };
};

const servicio = ({
  garments = inventarioA(),
  groq = groqFalso(JSON.stringify(respuestaValida())),
  listGarments,
} = {}) => createGenerateOutfitService({
  listGarments: listGarments || (async () => garments),
  groqClient: groq,
});

const jwtStub = (req, res, next) => { req.userId = USER_A; next(); };

const buildProbe = (controller, authenticate = jwtStub) => {
  const probe = express();
  probe.use('/api/v1/generate-outfit', createGenerateOutfitRoutes(controller, { authenticate }));
  probe.use('/api/generate-outfit', createGenerateOutfitRoutes(controller, { authenticate }));
  probe.use(errorHandler);
  return probe;
};

const postJson = (baseUrl, path, body = {}, headers = { authorization: 'Bearer jwt-A' }) =>
  requestJson(baseUrl, path, { body, headers });

const conServidor = async (fn, controller = createGenerateOutfitController({ service: servicio() })) => {
  const server = await startTestServer(buildProbe(controller));
  try {
    return await fn(server);
  } finally {
    await server.close();
  }
};

test('200: exactamente 5 propuestas con IDs reales, roles válidos y alias /api', async () => {
  await conServidor(async ({ baseUrl }) => {
    for (const path of RUTAS) {
      const response = await postJson(baseUrl, path, { clima: 'lluvioso', estilo: ['casual'] });
      assert.equal(response.status, 200, response.raw);
      assert.ok(response.body && Array.isArray(response.body.propuestas));
      assert.equal(response.body.propuestas.length, 5);
      response.body.propuestas.forEach((propuesta, indice) => {
        assert.equal(propuesta.id, `prop-${indice + 1}`);
        assert.ok(propuesta.prendas.length >= 2 && propuesta.prendas.length <= 4);
        assert.equal(typeof propuesta.explicacion, 'string');
        assert.ok(propuesta.explicacion.length > 0);
        for (const item of propuesta.prendas) {
          assert.ok(inventarioA().some((prenda) => prenda.id === item.garmentId));
          assert.equal(item.rol, ROLES[item.garmentId]);
        }
      });
    }
  });
});

test('401 sin JWT en /api/v1/generate-outfit y en el alias /api', async () => {
  const server = await startTestServer(app);
  try {
    for (const path of RUTAS) {
      const response = await requestJson(server.baseUrl, path, { body: {} });
      assertErrorContract(response, { status: 401, code: 'TOKEN_MISSING' });
    }
  } finally {
    await server.close();
  }
});

test('400 INVALID_BODY: tipo incorrecto, dueño en el cuerpo, JSON inválido y cuerpo demasiado grande', async () => {
  await conServidor(async ({ baseUrl }) => {
    const malTipado = await postJson(baseUrl, '/api/v1/generate-outfit', { clima: 5 });
    const errorTipo = assertErrorContract(malTipado, { status: 400, code: 'INVALID_BODY' });
    assert.ok(findDetail(assertValidationDetails(errorTipo), 'clima'));

    const camel = await postJson(baseUrl, '/api/v1/generate-outfit', { userId: 'user-b' });
    const errorCamel = assertErrorContract(camel, { status: 400, code: 'INVALID_BODY' });
    assert.ok(findDetail(assertValidationDetails(errorCamel), 'userId'));

    const snake = await postJson(baseUrl, '/api/v1/generate-outfit', { user_id: 'user-b' });
    const errorSnake = assertErrorContract(snake, { status: 400, code: 'INVALID_BODY' });
    assert.ok(findDetail(assertValidationDetails(errorSnake), 'user_id'));

    const crudo = await fetch(`${baseUrl}/api/v1/generate-outfit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer jwt-A' },
      body: '{"clima":',
    });
    assert.equal(crudo.status, 400);
    assert.equal((await crudo.json()).error.code, 'INVALID_BODY');

    const grande = await fetch(`${baseUrl}/api/v1/generate-outfit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer jwt-A' },
      body: JSON.stringify({ clima: 'x'.repeat(17 * 1024) }),
    });
    assert.equal(grande.status, 400);
    assert.equal((await grande.json()).error.code, 'INVALID_BODY');
  });
});

test('503 GROQ_NOT_CONFIGURED sin clave, sin consultar el armario', async () => {
  let consultas = 0;
  const service = createGenerateOutfitService({
    listGarments: async () => { consultas += 1; return inventarioA(); },
    groqClient: {
      isConfigured: () => false,
      complete: async () => { throw new Error('no debe llamarse'); },
    },
  });
  const server = await startTestServer(buildProbe(createGenerateOutfitController({ service })));
  try {
    const response = await postJson(server.baseUrl, '/api/v1/generate-outfit', {});
    assertErrorContract(response, { status: 503, code: 'GROQ_NOT_CONFIGURED' });
    assert.equal(consultas, 0);
  } finally {
    await server.close();
  }
});

test('404 NO_GARMENTS si la usuaria no tiene prendas disponibles', async () => {
  const server = await startTestServer(buildProbe(createGenerateOutfitController({ service: servicio({ garments: [] }) })));
  try {
    const response = await postJson(server.baseUrl, '/api/v1/generate-outfit', {});
    assertErrorContract(response, { status: 404, code: 'NO_GARMENTS' });
  } finally {
    await server.close();
  }
});

test('solo usa prendas vigentes y disponibles de la usuaria; el prompt no lleva fotos ni identidad', async () => {
  const groq = groqFalso(JSON.stringify(respuestaValida()));
  const filas = [
    ...inventarioA(),
    { id: 'g-ajena', user_id: USER_B, categoria: 'superior', activa: true, disponible: true },
    { id: 'g-inactiva', user_id: USER_A, categoria: 'superior', activa: false, disponible: true },
    { id: 'g-lavanderia', user_id: USER_A, categoria: 'inferior', activa: true, disponibilidad: 'en lavandería' },
  ];
  const server = await startTestServer(buildProbe(createGenerateOutfitController({ service: servicio({ garments: filas, groq }) })));
  try {
    const response = await postJson(server.baseUrl, '/api/v1/generate-outfit', {});
    assert.equal(response.status, 200, response.raw);
    assert.equal(groq.seen.length, 1);
    const prompt = groq.seen[0].user;
    for (const id of Object.keys(ROLES)) assert.ok(prompt.includes(id), `falta ${id} en el prompt`);
    for (const id of ['g-ajena', 'g-inactiva', 'g-lavanderia']) {
      assert.equal(prompt.includes(id), false, `${id} no debe llegar al modelo`);
    }
    assert.equal(prompt.includes('privada/g1.jpg'), false);
    assert.equal(prompt.includes(USER_A), false);
  } finally {
    await server.close();
  }
});

test('502 GROQ_ERROR si Groq falla, sin filtrar el error original', async () => {
  const server = await startTestServer(buildProbe(createGenerateOutfitController({
    service: servicio({ groq: groqFalso(new Error('boom-secreto')) }),
  })));
  try {
    const response = await postJson(server.baseUrl, '/api/v1/generate-outfit', {});
    assertErrorContract(response, { status: 502, code: 'GROQ_ERROR' });
    assert.equal(response.raw.includes('boom-secreto'), false);
  } finally {
    await server.close();
  }
});

test('502 INVALID_AI_RESPONSE: JSON inválido, 4 propuestas, ID inventado, ID ajeno, repetido, rol erróneo, conjunto incompleto o propuesta duplicada', async () => {
  const casos = [['json inválido', 'esto no es json']];

  const cuatro = respuestaValida();
  cuatro.propuestas = cuatro.propuestas.slice(0, 4);
  casos.push(['cuatro propuestas', JSON.stringify(cuatro)]);

  const inventado = respuestaValida();
  inventado.propuestas[0].prendas[0].garmentId = 'g-inventado';
  casos.push(['ID inventado', JSON.stringify(inventado)]);

  const ajeno = respuestaValida();
  ajeno.propuestas[0].prendas[0].garmentId = 'g-ajena';
  casos.push(['ID ajeno', JSON.stringify(ajeno)]);

  const repetido = respuestaValida();
  repetido.propuestas[0].prendas[1].garmentId = repetido.propuestas[0].prendas[0].garmentId;
  casos.push(['ID repetido', JSON.stringify(repetido)]);

  const rolErroneo = respuestaValida();
  rolErroneo.propuestas[0].prendas[0].rol = 'inferior';
  casos.push(['rol erróneo', JSON.stringify(rolErroneo)]);

  const incompleto = respuestaValida();
  incompleto.propuestas[2].prendas = incompleto.propuestas[2].prendas.slice(0, 2);
  casos.push(['conjunto incompleto', JSON.stringify(incompleto)]);

  const duplicada = respuestaValida();
  duplicada.propuestas[1] = duplicada.propuestas[0];
  casos.push(['propuesta duplicada', JSON.stringify(duplicada)]);

  for (const [nombre, contenido] of casos) {
    const server = await startTestServer(buildProbe(createGenerateOutfitController({
      service: servicio({ groq: groqFalso(contenido) }),
    })));
    try {
      const response = await postJson(server.baseUrl, '/api/v1/generate-outfit', {});
      try {
        assertErrorContract(response, { status: 502, code: 'INVALID_AI_RESPONSE' });
      } catch (error) {
        error.message = `${nombre}: ${error.message}`;
        throw error;
      }
    } finally {
      await server.close();
    }
  }
});

test('groq.port: modelo por defecto, autenticación con la clave y contenido devuelto', async () => {
  const llamadas = [];
  const fetchFalso = async (url, options) => {
    llamadas.push({ url, options });
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"propuestas":[]}' } }] }) };
  };
  const client = createGroqClient({ apiKey: 'clave-de-prueba', model: '', fetchImpl: fetchFalso });
  assert.equal(client.isConfigured(), true);
  assert.equal(client.model, 'llama-3.1-8b-instant');

  const contenido = await client.complete({ system: 'sistema', user: 'usuaria' });
  assert.equal(contenido, '{"propuestas":[]}');
  assert.equal(llamadas.length, 1);
  assert.equal(llamadas[0].url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(llamadas[0].options.headers.authorization, 'Bearer clave-de-prueba');
  const enviado = JSON.parse(llamadas[0].options.body);
  assert.equal(enviado.model, 'llama-3.1-8b-instant');
  assert.equal(enviado.messages[1].content, 'usuaria');
});

test('groq.port: sin clave no llama a la red; HTTP o red fallidos se convierten en GROQ_ERROR sin la clave', async () => {
  let llamadas = 0;
  const sinClave = createGroqClient({
    apiKey: '',
    fetchImpl: async () => { llamadas += 1; return { ok: true, json: async () => ({}) }; },
  });
  assert.equal(sinClave.isConfigured(), false);
  await assert.rejects(
    () => sinClave.complete({ system: 's', user: 'u' }),
    (error) => error.code === 'GROQ_NOT_CONFIGURED',
  );
  assert.equal(llamadas, 0);

  const clave = 'clave-super-secreta';
  const httpError = createGroqClient({
    apiKey: clave,
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({ error: { message: clave } }) }),
  });
  await assert.rejects(() => httpError.complete({ system: 's', user: 'u' }), (error) => {
    assert.equal(error.code, 'GROQ_ERROR');
    assert.equal(String(error.message).includes(clave), false);
    return true;
  });

  const redError = createGroqClient({
    apiKey: clave,
    fetchImpl: async () => { throw new Error(`ECONNREFUSED ${clave}`); },
  });
  await assert.rejects(() => redError.complete({ system: 's', user: 'u' }), (error) => {
    assert.equal(error.code, 'GROQ_ERROR');
    assert.equal(String(error.message).includes(clave), false);
    return true;
  });
});
