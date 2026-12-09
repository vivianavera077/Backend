'use strict';

require('./support/env');

// Determinista: sin clave real aunque exista Backend/.env en la máquina
// (dotenv no sobrescribe variables ya definidas). Ninguna prueba usa red.
process.env.GEMINI_API_KEY = '';
process.env.GEMINI_MODEL = '';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  createGeminiClient,
  GEMINI_API_BASE,
  DEFAULT_MODEL,
} = require('../src/services/gemini.port');

const CLAVE_FALSA = 'gemini-clave-super-secreta & rara';
const MENSAJE_GENERICO = 'El motor de IA no respondió.';

const respuestaOk = (partes) => ({
  ok: true,
  json: async () => ({ candidates: [{ content: { parts: partes } }] }),
});

const exigirErrorGenerico = async (promesa) => {
  await assert.rejects(promesa, (error) => {
    assert.equal(error.code, 'GEMINI_ERROR');
    assert.equal(error.message, MENSAJE_GENERICO);
    assert.equal(String(error.message).includes(CLAVE_FALSA), false);
    assert.equal(String(error.message).includes('generativelanguage'), false);
    return true;
  });
};

test('sin clave no hay red y se rechaza con GEMINI_NOT_CONFIGURED', async () => {
  let llamadas = 0;
  const cliente = createGeminiClient({
    apiKey: '',
    fetchImpl: async () => { llamadas += 1; return respuestaOk([{ text: 'no debe usarse' }]); },
  });
  assert.equal(cliente.isConfigured(), false);
  await assert.rejects(
    () => cliente.complete({ system: 's', user: 'u' }),
    (error) => error.code === 'GEMINI_NOT_CONFIGURED',
  );
  assert.equal(llamadas, 0);
});

test('200: POST al modelo con la clave codificada y solo el texto concatenado de las partes', async () => {
  const llamadas = [];
  const cliente = createGeminiClient({
    apiKey: CLAVE_FALSA,
    model: '',
    fetchImpl: async (url, options) => {
      llamadas.push({ url, options });
      return respuestaOk([{ text: 'Hola ' }, { text: 'StyleMate' }, { inlineData: { mimeType: 'image/png' } }]);
    },
  });
  assert.equal(cliente.isConfigured(), true);
  assert.equal(cliente.model, DEFAULT_MODEL);

  const texto = await cliente.complete({
    system: 'sistema', user: 'usuaria', temperature: 0.6, maxTokens: 400,
  });
  assert.equal(texto, 'Hola StyleMate');
  assert.equal(llamadas.length, 1);

  const { url, options } = llamadas[0];
  assert.ok(url.startsWith(`${GEMINI_API_BASE}/${DEFAULT_MODEL}:generateContent?key=`), url);
  assert.equal(url.includes(`key=${encodeURIComponent(CLAVE_FALSA)}`), true);
  assert.equal(url.includes(CLAVE_FALSA), false, 'la clave va codificada, nunca cruda');
  assert.equal(url.includes(' '), false);
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['content-type'], 'application/json');
  const enviado = JSON.parse(options.body);
  assert.deepEqual(enviado.system_instruction, { parts: [{ text: 'sistema' }] });
  assert.deepEqual(enviado.contents, [{ role: 'user', parts: [{ text: 'usuaria' }] }]);
  assert.deepEqual(enviado.generationConfig, { temperature: 0.6, maxOutputTokens: 400 });
});

test('GEMINI_MODEL personalizado cambia el modelo de la URL', async () => {
  let urlVista = '';
  const cliente = createGeminiClient({
    apiKey: 'clave-de-prueba',
    model: 'gemini-2.0-flash',
    fetchImpl: async (url) => { urlVista = url; return respuestaOk([{ text: 'ok' }]); },
  });
  await cliente.complete({ system: 's', user: 'u' });
  assert.equal(cliente.model, 'gemini-2.0-flash');
  assert.ok(urlVista.startsWith(`${GEMINI_API_BASE}/gemini-2.0-flash:generateContent?key=`));
});

test('HTTP 429/500, JSON ilegible o red/timeout se convierten en GEMINI_ERROR genérico', async () => {
  const casos = [
    ['429', async () => ({ ok: false, status: 429, json: async () => ({ error: { message: CLAVE_FALSA } }) })],
    ['500', async () => ({ ok: false, status: 500, json: async () => ({ error: { message: CLAVE_FALSA } }) })],
    ['json ilegible', async () => ({ ok: true, json: async () => { throw new Error(CLAVE_FALSA); } })],
    ['red', async () => { throw new Error(`ECONNREFUSED ${CLAVE_FALSA}`); }],
    ['timeout', async () => { throw new Error(`TimeoutError: ${CLAVE_FALSA}`); }],
  ];
  for (const [nombre, fetchImpl] of casos) {
    const cliente = createGeminiClient({ apiKey: CLAVE_FALSA, fetchImpl });
    try {
      await exigirErrorGenerico(cliente.complete({ system: 's', user: 'u' }));
    } catch (error) {
      error.message = `${nombre}: ${error.message}`;
      throw error;
    }
  }
});

test('bloqueo de seguridad, ausencia de candidatos, partes sin texto o texto vacío → GEMINI_ERROR', async () => {
  const casos = [
    ['bloqueo', async () => ({
      ok: true,
      json: async () => ({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [{ content: { parts: [{ text: 'bloqueado' }] } }] }),
    })],
    ['sin candidatos', async () => ({ ok: true, json: async () => ({ candidates: [] }) })],
    ['sin partes', async () => ({ ok: true, json: async () => ({ candidates: [{ content: {} }] }) })],
    ['partes vacías', async () => respuestaOk([{ text: '   ' }, { inlineData: {} }])],
  ];
  for (const [nombre, fetchImpl] of casos) {
    const cliente = createGeminiClient({ apiKey: CLAVE_FALSA, fetchImpl });
    try {
      await exigirErrorGenerico(cliente.complete({ system: 's', user: 'u' }));
    } catch (error) {
      error.message = `${nombre}: ${error.message}`;
      throw error;
    }
  }
});
