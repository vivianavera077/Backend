'use strict';

require('./support/env');

// Determinista: sin claves reales aunque exista Backend/.env en la máquina
// (dotenv no sobrescribe variables ya definidas). Ninguna prueba usa red: los
// puertos Groq/Gemini se inyectan como dobles.
process.env.GROQ_API_KEY = '';
process.env.GROQ_MODEL = '';
process.env.GEMINI_API_KEY = '';
process.env.GEMINI_MODEL = '';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const errorHandler = require('../src/middlewares/errorHandler');
const { createChatRoutes } = require('../src/routes/chat.routes');
const { createChatController } = require('../src/controllers/chat.controller');
const { createChatService } = require('../src/services/chat.service');
const { createGenerateOutfitRoutes } = require('../src/routes/generateOutfit.routes');
const { createGenerateOutfitController } = require('../src/controllers/generateOutfit.controller');
const { createGenerateOutfitService } = require('../src/services/generateOutfit.service');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract } = require('./support/contract');

const USER_A = 'user-a';

const mensaje = (role, content) => ({ role, content });

const errorDePuerto = (code, detalle = 'detalle-interno-secreto') =>
  Object.assign(new Error(detalle), { code });

/** Doble de un puerto de IA: registra cada entrada y devuelve o lanza `result`. */
const clienteFalso = ({ configured = true, result } = {}) => {
  const seen = [];
  return {
    isConfigured: () => configured,
    complete: async (entrada) => {
      seen.push(entrada);
      if (result instanceof Error) throw result;
      return result;
    },
    seen,
  };
};

const jwtStub = (req, res, next) => { req.userId = USER_A; next(); };

const buildChatProbe = (controller) => {
  const probe = express();
  probe.use('/api/v1/chat', createChatRoutes(controller, { authenticate: jwtStub }));
  probe.use(errorHandler);
  return probe;
};

const buildGenerateProbe = (controller) => {
  const probe = express();
  probe.use('/api/v1/generate-outfit', createGenerateOutfitRoutes(controller, { authenticate: jwtStub }));
  probe.use(errorHandler);
  return probe;
};

const postJson = (baseUrl, path, body = {}) =>
  requestJson(baseUrl, path, { body, headers: { authorization: 'Bearer jwt-A' } });

const conServidor = async (probe, fn) => {
  const server = await startTestServer(probe);
  try {
    return await fn(server);
  } finally {
    await server.close();
  }
};

// --- Chat ---------------------------------------------------------------

test('chat: si Groq falla, Gemini recibe el mismo prompt y su texto se devuelve', async () => {
  const groq = clienteFalso({ result: errorDePuerto('GROQ_ERROR') });
  const gemini = clienteFalso({ result: '  Respuesta de respaldo.  ' });
  const service = createChatService({ groqClient: groq, geminiClient: gemini });

  const resultado = await service.reply({ messages: [mensaje('user', '¿Qué combina con un jean?')] });

  assert.deepEqual(resultado, {
    message: 'Respuesta de respaldo.',
    outfit_data: null,
    reply: 'Respuesta de respaldo.',
  });
  assert.equal(resultado.message, resultado.reply);
  assert.equal(groq.seen.length, 1);
  assert.equal(gemini.seen.length, 1);
  assert.deepEqual(Object.keys(gemini.seen[0]).sort(), ['maxTokens', 'system', 'temperature', 'user']);
  assert.equal(gemini.seen[0].system, groq.seen[0].system);
  assert.equal(gemini.seen[0].user, groq.seen[0].user);
  assert.equal(gemini.seen[0].temperature, groq.seen[0].temperature);
  assert.equal(gemini.seen[0].maxTokens, groq.seen[0].maxTokens);
});

test('chat: si Groq responde, Gemini no se llama', async () => {
  const groq = clienteFalso({ result: 'Respuesta de Groq.' });
  const gemini = clienteFalso({ result: 'no debe usarse' });
  const service = createChatService({ groqClient: groq, geminiClient: gemini });

  const resultado = await service.reply({ messages: [mensaje('user', 'hola')] });

  assert.deepEqual(resultado, {
    message: 'Respuesta de Groq.',
    outfit_data: null,
    reply: 'Respuesta de Groq.',
  });
  assert.equal(resultado.message, resultado.reply);
  assert.equal(gemini.seen.length, 0);
});

test('chat: sin clave Groq → 503 GROQ_NOT_CONFIGURED sin llamar a Gemini', async () => {
  const groq = clienteFalso({ configured: false, result: 'no debe usarse' });
  const gemini = clienteFalso({ result: 'no debe usarse' });
  await conServidor(
    buildChatProbe(createChatController({
      service: createChatService({ groqClient: groq, geminiClient: gemini }),
    })),
    async ({ baseUrl }) => {
      const response = await postJson(baseUrl, '/api/v1/chat', { messages: [mensaje('user', 'hola')] });
      assertErrorContract(response, { status: 503, code: 'GROQ_NOT_CONFIGURED' });
      assert.equal(gemini.seen.length, 0);
    },
  );
});

test('chat: si Gemini falla, no está configurado o responde vacío → 502 GROQ_ERROR amigable sin detalles', async () => {
  const casos = [
    ['falla', clienteFalso({ result: errorDePuerto('GEMINI_ERROR', 'gemini-detalle-secreto') })],
    ['no configurado', clienteFalso({ configured: false, result: 'no' })],
    ['respuesta vacía', clienteFalso({ result: '   ' })],
  ];
  for (const [nombre, gemini] of casos) {
    const groq = clienteFalso({ result: errorDePuerto('GROQ_ERROR', 'groq-detalle-secreto') });
    await conServidor(
      buildChatProbe(createChatController({
        service: createChatService({ groqClient: groq, geminiClient: gemini }),
      })),
      async ({ baseUrl }) => {
        const response = await postJson(baseUrl, '/api/v1/chat', { messages: [mensaje('user', 'hola')] });
        try {
          assertErrorContract(response, { status: 502, code: 'GROQ_ERROR' });
          assert.equal(response.raw.includes('detalle-secreto'), false, nombre);
        } catch (error) {
          error.message = `${nombre}: ${error.message}`;
          throw error;
        }
      },
    );
  }
});

test('chat: un error ajeno al puerto (sin código GROQ_ERROR) no activa el respaldo', async () => {
  // El respaldo cubre el fallo de petición que expone el puerto; un fallo
  // inesperado se propaga igual que antes (502 GROQ_ERROR en el servicio).
  const groq = clienteFalso({ result: new Error('fallo inesperado') });
  const gemini = clienteFalso({ result: 'no debe usarse' });
  const service = createChatService({ groqClient: groq, geminiClient: gemini });

  await assert.rejects(
    () => service.reply({ messages: [mensaje('user', 'hola')] }),
    (error) => {
      assert.equal(error.code, 'GROQ_ERROR');
      assert.equal(error.status, 502);
      return true;
    },
  );
  assert.equal(gemini.seen.length, 0);
});

// --- Generate outfit ----------------------------------------------------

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
  { id: 'g1', user_id: USER_A, categoria: 'superior', activa: true, disponible: true },
  { id: 'g2', user_id: USER_A, categoria: 'inferior', activa: true, disponible: true },
  { id: 'g3', user_id: USER_A, categoria: 'calzado', activa: true, disponible: true },
  { id: 'g4', user_id: USER_A, categoria: 'vestido', activa: true, disponible: true },
  { id: 'g5', user_id: USER_A, categoria: 'calzado', activa: true, disponible: true },
  { id: 'g6', user_id: USER_A, categoria: 'superior', activa: true, disponible: true },
];

const respuestaValida = () => ({
  propuestas: COMBOS.map((ids) => ({
    prendas: ids.map((id) => ({ garmentId: id, rol: ROLES[id] })),
    explicacion: `Combina ${ids.join(', ')}.`,
  })),
});

const servicioOutfit = ({ groq, gemini }) => createGenerateOutfitService({
  listGarments: async () => inventarioA(),
  groqClient: groq,
  geminiClient: gemini,
});

test('generate-outfit: si Groq falla, Gemini recibe el mismo prompt y su JSON se valida con las mismas reglas', async () => {
  const groq = clienteFalso({ result: errorDePuerto('GROQ_ERROR') });
  const gemini = clienteFalso({ result: JSON.stringify(respuestaValida()) });
  await conServidor(
    buildGenerateProbe(createGenerateOutfitController({ service: servicioOutfit({ groq, gemini }) })),
    async ({ baseUrl }) => {
      const response = await postJson(baseUrl, '/api/v1/generate-outfit', { clima: 'lluvioso', estilo: ['casual'] });
      assert.equal(response.status, 200, response.raw);
      assert.equal(response.body.propuestas.length, 5);
      assert.equal(groq.seen.length, 1);
      assert.equal(gemini.seen.length, 1);
      assert.equal(gemini.seen[0].system, groq.seen[0].system);
      assert.equal(gemini.seen[0].user, groq.seen[0].user);
      assert.equal(gemini.seen[0].user.includes(USER_A), false);
    },
  );
});

test('generate-outfit: JSON inválido o propuestas inválidas de Gemini → 502 INVALID_AI_RESPONSE', async () => {
  const cuatro = respuestaValida();
  cuatro.propuestas = cuatro.propuestas.slice(0, 4);
  const casos = [
    ['json inválido', 'esto no es json'],
    ['cuatro propuestas', JSON.stringify(cuatro)],
  ];
  for (const [nombre, contenido] of casos) {
    const groq = clienteFalso({ result: errorDePuerto('GROQ_ERROR') });
    const gemini = clienteFalso({ result: contenido });
    await conServidor(
      buildGenerateProbe(createGenerateOutfitController({ service: servicioOutfit({ groq, gemini }) })),
      async ({ baseUrl }) => {
        const response = await postJson(baseUrl, '/api/v1/generate-outfit', {});
        try {
          assertErrorContract(response, { status: 502, code: 'INVALID_AI_RESPONSE' });
        } catch (error) {
          error.message = `${nombre}: ${error.message}`;
          throw error;
        }
      },
    );
  }
});

test('generate-outfit: si Gemini falla → 502 GROQ_ERROR sin filtrar detalles', async () => {
  const groq = clienteFalso({ result: errorDePuerto('GROQ_ERROR') });
  const gemini = clienteFalso({ result: errorDePuerto('GEMINI_ERROR', 'gemini-detalle-secreto') });
  await conServidor(
    buildGenerateProbe(createGenerateOutfitController({ service: servicioOutfit({ groq, gemini }) })),
    async ({ baseUrl }) => {
      const response = await postJson(baseUrl, '/api/v1/generate-outfit', {});
      assertErrorContract(response, { status: 502, code: 'GROQ_ERROR' });
      assert.equal(response.raw.includes('gemini-detalle-secreto'), false);
    },
  );
});

test('generate-outfit: si Groq responde contenido inválido no se reintenta con Gemini', async () => {
  const groq = clienteFalso({ result: 'esto no es json' });
  const gemini = clienteFalso({ result: JSON.stringify(respuestaValida()) });
  await conServidor(
    buildGenerateProbe(createGenerateOutfitController({ service: servicioOutfit({ groq, gemini }) })),
    async ({ baseUrl }) => {
      const response = await postJson(baseUrl, '/api/v1/generate-outfit', {});
      assertErrorContract(response, { status: 502, code: 'INVALID_AI_RESPONSE' });
      assert.equal(gemini.seen.length, 0);
    },
  );
});

test('generate-outfit: si Groq responde válido, Gemini no se llama', async () => {
  const groq = clienteFalso({ result: JSON.stringify(respuestaValida()) });
  const gemini = clienteFalso({ result: 'no debe usarse' });
  await conServidor(
    buildGenerateProbe(createGenerateOutfitController({ service: servicioOutfit({ groq, gemini }) })),
    async ({ baseUrl }) => {
      const response = await postJson(baseUrl, '/api/v1/generate-outfit', {});
      assert.equal(response.status, 200, response.raw);
      assert.equal(gemini.seen.length, 0);
    },
  );
});
