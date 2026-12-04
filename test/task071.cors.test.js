'use strict';

/** TASK-071 — CORS por entorno: `*` solo fuera de producción; health sigue público. */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./support/server');

const originalNodeEnv = process.env.NODE_ENV;
const originalCorsOrigin = process.env.CORS_ORIGIN;

after(() => {
  process.env.NODE_ENV = originalNodeEnv;
  if (originalCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
  else process.env.CORS_ORIGIN = originalCorsOrigin;
});

/** Recarga app + env: `config/env` lee `process.env` una sola vez al importarse. */
const appFor = (nodeEnv, corsOrigin) => {
  process.env.NODE_ENV = nodeEnv;
  if (corsOrigin === undefined) delete process.env.CORS_ORIGIN;
  else process.env.CORS_ORIGIN = corsOrigin;
  for (const modulo of ['../src/config/env', '../src/app']) {
    delete require.cache[require.resolve(modulo)];
  }
  return require('../src/app');
};

const probeHealth = async (app, origin) => {
  const servidor = await startTestServer(app);
  try {
    const respuesta = await fetch(`${servidor.baseUrl}/api/v1/health`, {
      headers: origin ? { Origin: origin } : {},
    });
    return {
      status: respuesta.status,
      cuerpo: await respuesta.json(),
      acao: respuesta.headers.get('access-control-allow-origin'),
    };
  } finally {
    await servidor.close();
  }
};

test('TASK-071: producción con CORS_ORIGIN=* no emite Access-Control-Allow-Origin', async () => {
  const resultado = await probeHealth(appFor('production', '*'), 'https://externo.example');
  assert.equal(resultado.status, 200);
  assert.deepEqual(resultado.cuerpo, { status: 'ok', servicio: 'StyleMate' });
  assert.equal(resultado.acao, null);
});

test('TASK-071: producción sin CORS_ORIGIN también cierra el origen cruzado', async () => {
  const resultado = await probeHealth(appFor('production', undefined), 'https://externo.example');
  assert.equal(resultado.status, 200);
  assert.equal(resultado.acao, null);
});

test('TASK-071: producción con origen explícito devuelve solo ese origen', async () => {
  const origin = 'https://app.stylemate.example';
  const resultado = await probeHealth(appFor('production', origin), origin);
  assert.equal(resultado.status, 200);
  assert.equal(resultado.acao, origin);
});

test('TASK-071: desarrollo conserva el comodín para las pruebas locales', async () => {
  const resultado = await probeHealth(appFor('development', undefined), 'http://localhost:8080');
  assert.equal(resultado.status, 200);
  assert.equal(resultado.acao, '*');
});
