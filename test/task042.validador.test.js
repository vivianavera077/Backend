'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { recommendSchema } = require('../src/validators/agent.validator');
const { buildCriterios, V2_FIELDS } = require('../src/agent/orchestrator');
const { createAgentRoutes } = require('../src/routes/agent.routes');
const errorHandler = require('../src/middlewares/errorHandler');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, assertValidationDetails, findDetail } = require('./support/contract');

const USER_B = 'user-b-validador';

// ---------------------------------------------------------------------------
// Defaults retrocompatibles: el cliente v1 no cambia ni un campo.
// ---------------------------------------------------------------------------

test('TASK-042 validador: cliente v1 obtiene los defaults exactos del contrato v2', () => {
  const parseado = recommendSchema.parse({ contexto: { ocasion: 'diario' } });
  assert.equal(parseado.contexto.estilos.length, 0);
  assert.equal(parseado.contexto.ocasiones.length, 0);
  assert.equal(parseado.contexto.incluirChaqueta, null);
  assert.equal(parseado.contexto.maxAccesorios, 1);
  assert.equal(parseado.contexto.patron, null);

  const criterios = buildCriterios({ ocasion: 'diario' });
  for (const campo of V2_FIELDS) {
    assert.equal(Object.prototype.hasOwnProperty.call(criterios, campo), false, campo);
  }
  assert.equal(criterios.ocasion, 'diario');
  assert.equal(criterios.incluirAccesorios, false);
  assert.equal(criterios.incluirCartera, false);
  assert.equal(criterios.tipoCartera, null);
});

test('TASK-042 validador: valores v2 válidos se conservan (fronteras 0 y 3)', () => {
  const resultado = recommendSchema.parse({
    contexto: {
      estilos: ['casual', 'deportivo', 'formal'],
      ocasiones: ['universidad', 'trabajo', 'cita', 'fiesta', 'evento formal', 'salida casual'],
      incluirChaqueta: false,
      maxAccesorios: 3,
      patron: 'rayas',
    },
  });
  assert.equal(resultado.contexto.estilos.length, 3);
  assert.equal(resultado.contexto.ocasiones.length, 6);
  assert.equal(resultado.contexto.incluirChaqueta, false);
  assert.equal(resultado.contexto.maxAccesorios, 3);
  assert.equal(resultado.contexto.patron, 'rayas');

  for (const max of [0, 1, 2, 3]) {
    assert.equal(recommendSchema.safeParse({ contexto: { maxAccesorios: max } }).success, true);
  }
  for (const valor of [true, false, null]) {
    assert.equal(recommendSchema.safeParse({ contexto: { incluirChaqueta: valor } }).success, true);
  }
  assert.equal(recommendSchema.safeParse({ contexto: { patron: null } }).success, true);
});

test('TASK-042 validador: topes, duplicados y tipos inválidos devuelven 400', () => {
  const casos = [
    { estilos: Array.from({ length: 5 }, (_, i) => `estilo-${i}`) },
    { estilos: ['casual', ' casual '] },
    { ocasiones: Array.from({ length: 7 }, (_, i) => `ocasion-${i}`) },
    { ocasiones: ['cita', 'CITA'] },
    { maxAccesorios: -1 },
    { maxAccesorios: 4 },
    { maxAccesorios: 1.5 },
    { incluirChaqueta: 'true' },
    { incluirChaqueta: 1 },
    { patron: '   ' },
    { patron: 42 },
    { estilos: [123] },
  ];
  for (const contexto of casos) {
    assert.equal(recommendSchema.safeParse({ contexto }).success, false, JSON.stringify(contexto));
  }
});

test('TASK-042 validador: ownerForbidden y la regla de cambiar siguen intactos con campos v2', () => {
  assert.equal(recommendSchema.safeParse({
    contexto: { maxAccesorios: 3 }, userId: USER_B,
  }).success, false);
  assert.equal(recommendSchema.safeParse({
    contexto: { maxAccesorios: 3 }, user_id: USER_B,
  }).success, false);
  assert.equal(recommendSchema.safeParse({
    contexto: { modo: 'cambiar', maxAccesorios: 2 },
  }).success, false);
  assert.equal(recommendSchema.safeParse({
    contexto: { modo: 'cambiar', prendaId: 'u1', maxAccesorios: 2 },
  }).success, true);
});

test('TASK-042 ruta /recommend: el campo v2 fuera de rango se señala en el 400', async () => {
  const probe = express();
  probe.use(express.json());
  probe.use('/api/v1/agent', createAgentRoutes(
    { recommend: (req, res) => res.status(200).json({ data: { ok: true } }) },
    { authenticate: (req, res, next) => { req.userId = 'user-validador'; next(); } },
  ));
  probe.use(errorHandler);
  const server = await startTestServer(probe);
  try {
    const respuesta = await requestJson(server.baseUrl, '/api/v1/agent/recommend', {
      body: { contexto: { maxAccesorios: 9 } },
    });
    const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
    assert.ok(findDetail(assertValidationDetails(error), 'contexto.maxAccesorios'));
  } finally {
    await server.close();
  }
});
