'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { createTools } = require('../src/agent/tools');
const { createAgentController } = require('../src/controllers/agent.controller');
const { createAgentRoutes } = require('../src/routes/agent.routes');
const { applySchema, recommendSchema } = require('../src/validators/agent.validator');
const errorHandler = require('../src/middlewares/errorHandler');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');
const { startTestServer, requestJson } = require('./support/server');

const USER = 'user-97';
const JWT = 'jwt-97';

/**
 * TASK-097 / RF-319 / RF-320: contrato real de `POST /api/v1/agent/apply`.
 * Flutter `_contextoParaAplicar` envía `color: null` cuando no hay restricción
 * de color; el resto del contexto refleja el cliente real. Sin red externa:
 * inventario sintético + cliente Supabase simulado + JWT verificado por stub.
 */
const baseGarments = () => [
  garment('top', USER, { categoria: 'superior', color: 'azul', estilo: 'casual', ocasion: 'diario', clima: 'templado' }),
  garment('bottom', USER, { categoria: 'inferior', color: 'negro', estilo: 'casual', ocasion: 'diario', clima: 'templado' }),
  garment('shoe', USER, { categoria: 'calzado', subcategoria: 'tenis', color: 'blanco', estilo: 'casual', ocasion: 'diario', clima: 'templado' }),
];

// Réplica exacta de las claves que emite `_contextoParaAplicar` en Flutter.
const contextoFlutter = (overrides = {}) => ({
  modo: 'completo',
  ocasion: 'diario',
  clima: 'templado',
  estilo: 'casual',
  color: null,
  tipoCalzado: null,
  ancla: null,
  prendaId: null,
  prendasActuales: ['top', 'bottom', 'shoe'],
  incluirAccesorios: true,
  incluirCartera: false,
  incluirChaqueta: null,
  tipoCartera: null,
  maxAccesorios: 1,
  estilos: ['casual'],
  ocasiones: ['salida casual'],
  patron: null,
  ...overrides,
});

const buildApp = (state) => {
  const factory = createFakeClientFactory(state);
  const tools = createTools({ jwt: JWT, userId: USER, clientFactory: factory });
  const controller = createAgentController({ configured: () => true, toolsForRequest: () => tools });
  const app = express();
  app.use(express.json());
  app.use('/api/v1/agent', createAgentRoutes(controller, { authenticate: (req, res, next) => { req.userId = USER; next(); } }));
  app.use(errorHandler);
  return app;
};

test('TASK-097: POST /api/v1/agent/apply acepta contexto.color null de Flutter y revalida sin escrituras', async () => {
  const state = makeState();
  state.tokens[JWT] = USER;
  state.tables.garments.push(...baseGarments());
  const app = buildApp(state);
  const { baseUrl, close } = await startTestServer(app);
  try {
    const before = state.tables.garments.length;
    const response = await requestJson(baseUrl, '/api/v1/agent/apply', {
      headers: { authorization: `Bearer ${JWT}` },
      body: { propuestaIds: ['top', 'bottom', 'shoe'], contexto: contextoFlutter() },
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.data.usable, true);
    assert.equal(response.body.data.revalidada, true);
    assert.deepEqual([...response.body.data.propuestaIds].sort(), ['bottom', 'shoe', 'top']);
    assert.deepEqual(response.body.data.efectos, { outfitGuardado: false, planCreado: false, usoRegistrado: false });
    assert.deepEqual(response.body.data.faltantes, []);
    assert.deepEqual(response.body.data.incompatibles, []);
    // Revalidación pura: ninguna escritura ni registro de decisión.
    assert.equal(state.tables.garments.length, before);
    assert.equal(state.tables.agent_decision_log.length, 0);
  } finally {
    await close();
  }
});

test('TASK-097: contexto.color vacío o no-textual sigue siendo 400; ausencia y null son neutrales', () => {
  const payload = { propuestaIds: ['top', 'bottom', 'shoe'], contexto: contextoFlutter() };
  // null explícito (Flutter) y ausencia: válidos y neutrales.
  assert.equal(applySchema.safeParse(payload).success, true);
  assert.equal(applySchema.safeParse({ ...payload, contexto: contextoFlutter({ color: undefined }) }).success, true);
  const parsed = applySchema.safeParse(payload);
  assert.equal(parsed.success && parsed.data.contexto.color, null);
  // Informado debe ser texto no vacío.
  assert.equal(applySchema.safeParse({ ...payload, contexto: contextoFlutter({ color: '' }) }).success, false);
  assert.equal(applySchema.safeParse({ ...payload, contexto: contextoFlutter({ color: '   ' }) }).success, false);
  assert.equal(applySchema.safeParse({ ...payload, contexto: contextoFlutter({ color: 5 }) }).success, false);
  assert.equal(applySchema.safeParse({ ...payload, contexto: contextoFlutter({ color: 'azul' }) }).success, true);
});

test('TASK-097: el cambio es local a /apply; /recommend conserva su esquema (color null sigue rechazado)', () => {
  const recommendBody = { contexto: { ocasion: 'diario', clima: 'templado', estilo: 'casual', color: null } };
  assert.equal(recommendSchema.safeParse(recommendBody).success, false);
  assert.equal(recommendSchema.safeParse({ contexto: { ocasion: 'diario', clima: 'templado', estilo: 'casual' } }).success, true);
});

test('TASK-097: /apply sigue exigiendo JWT y propuestaIds reales; no acepta identidad en el cuerpo', async () => {
  const state = makeState();
  state.tokens[JWT] = USER;
  state.tables.garments.push(...baseGarments());
  const app = express();
  app.use(express.json());
  const tools = createTools({ jwt: JWT, userId: USER, clientFactory: createFakeClientFactory(state) });
  const controller = createAgentController({ configured: () => true, toolsForRequest: () => tools });
  // Sin stub de auth: usamos el `authenticate` real inyectado vía require para no reimplementarlo.
  const { createAgentRoutes: build } = require('../src/routes/agent.routes');
  app.use('/api/v1/agent', build(controller)); // authenticate por defecto requireSupabaseJwt
  app.use(errorHandler);
  const { baseUrl, close } = await startTestServer(app);
  try {
    const noJwt = await requestJson(baseUrl, '/api/v1/agent/apply', {
      body: { propuestaIds: ['top'], contexto: contextoFlutter() },
    });
    assert.equal(noJwt.status, 401);
    const ownerBody = await requestJson(baseUrl, '/api/v1/agent/apply', {
      headers: { authorization: 'Bearer token-no-verificable' },
      body: { propuestaIds: ['top'], contexto: contextoFlutter(), user_id: 'otra', userId: 'otra' },
    });
    // Sin JWT verificable por Supabase real responde 401/503 antes que validar; nunca suplanta dueño.
    assert.ok(ownerBody.status === 401 || ownerBody.status === 503);
  } finally {
    await close();
  }
});
