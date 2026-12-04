'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../src/app');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract } = require('./support/contract');

/**
 * TASK-090 / regresión de integración sobre la app REAL: añadir el módulo de
 * maquillaje no debe cambiar el contrato público de los módulos existentes.
 * Sin Supabase ni red: las rutas protegidas se cortan en el middleware JWT.
 */
test('TASK-090 / regresión M1–M7: health, JWT, validación y 404 intactos', async () => {
  const { baseUrl, close } = await startTestServer(app);
  try {
    const salud = await requestJson(baseUrl, '/api/v1/health', { method: 'GET' });
    assert.equal(salud.status, 200);
    assert.deepEqual(salud.body, { status: 'ok', servicio: 'StyleMate' });

    for (const [modulo, path, method] of [
      ['M3 / agente', '/api/v1/agent/recommend', 'POST'],
      ['M6 / historial', '/api/v1/history/outfits', 'GET'],
      ['M7 / estadísticas', '/api/v1/stats/', 'GET'],
      ['M5 / inventario nuevo', '/api/v1/makeup/products', 'GET'],
    ]) {
      const respuesta = await requestJson(baseUrl, path, {
        method, ...(method === 'GET' ? {} : { body: {} }),
      });
      assertErrorContract(respuesta, { status: 401, code: 'TOKEN_MISSING' });
    }

    // M1: la validación de registro (Supabase Auth) sigue respondiendo en español.
    const registro = await requestJson(baseUrl, '/api/v1/auth/register', {
      method: 'POST', body: { correo: 'no-es-correo' },
    });
    assert.equal(registro.status, 400);
    assert.equal(registro.body.error.code, 'VALIDATION_ERROR');

    const inexistente = await requestJson(baseUrl, '/api/v1/ruta-que-no-existe', { method: 'GET' });
    assertErrorContract(inexistente, { status: 404, code: 'ROUTE_NOT_FOUND' });
  } finally {
    await close();
  }
});

test('TASK-090 / regresión: el router de maquillaje es inyectable como los demás', async () => {
  const { createMakeupRoutes } = require('../src/routes/makeup.routes');
  const express = require('express');
  const routerConDoble = createMakeupRoutes({}, { authenticate: (req, res, next) => { req.userId = 'user-a'; next(); } });
  const appDoble = express();
  appDoble.use(express.json());
  appDoble.use('/api/v1/makeup', routerConDoble);
  const { baseUrl, close } = await startTestServer(appDoble);
  try {
    const respuesta = await requestJson(baseUrl, '/api/v1/makeup/products', { method: 'GET' });
    assert.equal(respuesta.status, 501);
    assert.equal(respuesta.body.error.code, 'NOT_IMPLEMENTED');
  } finally {
    await close();
  }
});
