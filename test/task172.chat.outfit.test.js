'use strict';

require('./support/env');

// Determinista: sin clave de Groq aunque el archivo `.env` real de la máquina
// exista (dotenv no sobrescribe variables ya definidas). Ninguna prueba usa red.
process.env.GROQ_API_KEY = '';
process.env.GROQ_MODEL = '';

/**
 * TASK-172 contrato §2–4: chat estructurado. Si el último mensaje pide un
 * outfit, se reutiliza el motor de outfits con el JWT y el usuario reales del
 * request y NO se llama al chat LLM; sin intención se conserva el chat de
 * TASK-169. Sin red: ambos motores se inyectan falsos.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const errorHandler = require('../src/middlewares/errorHandler');
const { createChatRoutes } = require('../src/routes/chat.routes');
const { createChatController } = require('../src/controllers/chat.controller');
const {
  createChatService,
  detectarIntencionOutfit,
} = require('../src/services/chat.service');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract } = require('./support/contract');

const USER_A = 'user-a';
const RUTAS = ['/api/v1/chat', '/api/chat'];

const mensaje = (role, content) => ({ role, content });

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

const outfitFalso = ({ respuesta, error } = {}) => {
  const seen = [];
  return {
    generate: async (args) => {
      seen.push(args);
      if (error) throw error;
      return respuesta;
    },
    seen,
  };
};

const propuesta = () => ({
  propuestas: [{
    id: 'prop-1',
    prendas: [
      { garmentId: 'g1', rol: 'superior' },
      { garmentId: 'g2', rol: 'inferior' },
      { garmentId: 'g3', rol: 'calzado' },
      { garmentId: 'g4', rol: 'cartera' },
      { garmentId: 'g5', rol: 'accesorio' },
    ],
    explicacion: 'Equilibrio entre tonos neutros y una prenda protagonista.',
  }],
});

const jwtStub = (req, res, next) => { req.userId = USER_A; next(); };

const buildProbe = (controller, authenticate = jwtStub) => {
  const probe = express();
  probe.use('/api/v1/chat', createChatRoutes(controller, { authenticate }));
  probe.use('/api/chat', createChatRoutes(controller, { authenticate }));
  probe.use(errorHandler);
  return probe;
};

const postJson = (baseUrl, path, body = {}, headers = { authorization: 'Bearer jwt-A' }) =>
  requestJson(baseUrl, path, { body, headers });

const conServidor = async (fn, { groq = groqFalso('ok'), outfit = outfitFalso({ respuesta: propuesta() }) } = {}) => {
  const controller = createChatController({
    service: createChatService({ groqClient: groq, outfitService: outfit }),
  });
  const server = await startTestServer(buildProbe(controller));
  try {
    return await fn({ server, groq, outfit });
  } finally {
    await server.close();
  }
};

test('detectarIntencionOutfit: expresiones positivas y negativas del contrato §3', () => {
  const positivos = [
    '✨ Otro look',
    '🧥 Combinar chaqueta',
    '🌧️ Para lluvia',
    '¿Qué me pongo para una cita?',
    '¿Qué llevo a la playa?',
    'Ármame algo formal',
    'Genera un outfit',
    'Sugiere un look',
    'Recomienda un look',
    'Un conjunto para el trabajo',
  ];
  for (const texto of positivos) assert.equal(detectarIntencionOutfit(texto), true, texto);

  const negativos = ['¡Hola!', '¿Qué color combina con un jean?', '', '   ', null, undefined];
  for (const texto of negativos) assert.equal(detectarIntencionOutfit(texto), false, String(texto));
});

test('con intención: 200 {message, outfit_data, reply} con prendas reales y sin llamar al chat LLM', async () => {
  const groq = groqFalso('no debe usarse');
  await conServidor(async ({ server }) => {
    for (const path of RUTAS) {
      const response = await postJson(server.baseUrl, path, {
        messages: [mensaje('user', '¿Qué me pongo para una cita con lluvia?')],
      });
      assert.equal(response.status, 200, response.raw);
      assert.deepEqual(Object.keys(response.body).sort(), ['message', 'outfit_data', 'reply']);

      const { message, outfit_data: outfitData, reply } = response.body;
      assert.equal(typeof message, 'string');
      assert.ok(message.startsWith('Te armé esta combinación. '));
      assert.equal(reply, message);
      assert.equal(outfitData.titulo, 'Cita');
      assert.equal(outfitData.explicacion, 'Equilibrio entre tonos neutros y una prenda protagonista.');
      assert.equal(outfitData.disponible, true);
      assert.deepEqual(outfitData.prendas, [
        { garmentId: 'g1', rol: 'superior' },
        { garmentId: 'g2', rol: 'inferior' },
        { garmentId: 'g3', rol: 'calzado' },
        { garmentId: 'g4', rol: 'cartera' },
        { garmentId: 'g5', rol: 'accesorio' },
      ]);
    }
  }, { groq });

  assert.equal(groq.seen.length, 0, 'el chat LLM no debe llamarse en el camino de outfit');
});

test('con intención: pasa a la vez el JWT del encabezado, req.userId y el clima inferido', async () => {
  const outfit = outfitFalso({ respuesta: propuesta() });
  const groq = groqFalso('no debe usarse');
  await conServidor(async ({ server }) => {
    const response = await postJson(server.baseUrl, '/api/v1/chat', {
      messages: [mensaje('user', '🌧️ Para lluvia')],
    });
    assert.equal(response.status, 200, response.raw);
  }, { outfit, groq });

  assert.equal(outfit.seen.length, 1);
  assert.equal(outfit.seen[0].jwt, 'jwt-A');
  assert.equal(outfit.seen[0].userId, USER_A);
  assert.deepEqual(outfit.seen[0].body, { clima: 'lluvioso' });
  assert.equal(groq.seen.length, 0);
});

test('sin intención: 200 solo texto del chat LLM y una única llamada', async () => {
  const groq = groqFalso('  Prueba con tonos neutros.  ');
  const outfit = outfitFalso({ error: new Error('no debe llamarse') });
  await conServidor(async ({ server }) => {
    const response = await postJson(server.baseUrl, '/api/v1/chat', {
      messages: [mensaje('user', '¿Qué color combina con un jean?')],
    });
    assert.equal(response.status, 200, response.raw);
    // Contrato TASK-172 §2: misma forma en todo 200; sin outfit, null.
    assert.deepEqual(Object.keys(response.body), ['message', 'outfit_data', 'reply']);
    assert.equal(response.body.message, 'Prueba con tonos neutros.');
    assert.equal(response.body.outfit_data, null);
    assert.equal(response.body.reply, response.body.message);
  }, { groq, outfit });

  assert.equal(groq.seen.length, 1);
  assert.equal(outfit.seen.length, 0);
});

test('NO_GARMENTS: 200 con mensaje amable, outfit_data null y reply alias', async () => {
  const error = new Error('sin prendas');
  error.code = 'NO_GARMENTS';
  error.status = 404;
  const groq = groqFalso('no debe usarse');
  await conServidor(async ({ server }) => {
    const response = await postJson(server.baseUrl, '/api/v1/chat', {
      messages: [mensaje('user', 'Ármame un outfit')],
    });
    assert.equal(response.status, 200, response.raw);
    assert.equal(response.body.outfit_data, null);
    assert.equal(typeof response.body.message, 'string');
    assert.ok(response.body.message.length > 0);
    assert.equal(response.body.reply, response.body.message);
    assert.equal(response.body.message.includes('prendas'), true);
  }, { groq, outfit: outfitFalso({ error }) });

  assert.equal(groq.seen.length, 0);
});

test('fallo de IA del motor: 502 GROQ_ERROR sin llamar al chat LLM', async () => {
  const error = new Error('motor caído');
  error.code = 'GROQ_ERROR';
  error.status = 502;
  const groq = groqFalso('no debe usarse');
  await conServidor(async ({ server }) => {
    const response = await postJson(server.baseUrl, '/api/v1/chat', {
      messages: [mensaje('user', 'Genera un look')],
    });
    assertErrorContract(response, { status: 502, code: 'GROQ_ERROR' });
  }, { groq, outfit: outfitFalso({ error }) });

  assert.equal(groq.seen.length, 0);
});

test('motor sin configurar: 503 GROQ_NOT_CONFIGURED', async () => {
  const error = new Error('sin clave');
  error.code = 'GROQ_NOT_CONFIGURED';
  error.status = 503;
  await conServidor(async ({ server }) => {
    const response = await postJson(server.baseUrl, '/api/v1/chat', {
      messages: [mensaje('user', 'Genera un look')],
    });
    assertErrorContract(response, { status: 503, code: 'GROQ_NOT_CONFIGURED' });
  }, { outfit: outfitFalso({ error }) });
});

test('rechaza userId del cuerpo (400) y nunca llama al motor', async () => {
  const outfit = outfitFalso({ respuesta: propuesta() });
  await conServidor(async ({ server }) => {
    for (const campo of ['userId', 'user_id']) {
      const response = await postJson(server.baseUrl, '/api/v1/chat', {
        messages: [mensaje('user', 'Genera un look')],
        [campo]: 'user-b',
      });
      assertErrorContract(response, { status: 400, code: 'INVALID_BODY' });
    }
  }, { outfit });

  assert.equal(outfit.seen.length, 0);
});
