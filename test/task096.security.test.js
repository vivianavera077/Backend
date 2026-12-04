'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const app = require('../src/app');
const { startTestServer } = require('./support/server');
const { createTools } = require('../src/agent/tools');
const { recommendSchema, applySchema, feedbackSchema } = require('../src/validators/agent.validator');
const { makeupCreateSchema, makeupPatchSchema } = require('../src/validators/makeup.validator');
const { usageCreateSchema } = require('../src/validators/history.validator');
const { statsQuerySchema } = require('../src/validators/stats.validator');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');
const { isSupabaseConfigured } = require('../src/config/supabase');

const USER_A = 'task096-security-a';
const USER_B = 'task096-security-b';
const JWT_A = 'synthetic-security-jwt';
const CONTEXT = { ocasion: 'diario', clima: 'templado' };

test('TASK-096 I: ruta real exige JWT antes de validación; ningún acceso sin sesión', async () => {
  const server = await startTestServer(app);
  try {
    const response = await fetch(`${server.baseUrl}/api/v1/agent/recommend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contexto: CONTEXT, userId: USER_A, user_id: USER_B }),
    });
    const raw = await response.text();
    assert.equal(response.status, 401);
    assert.equal(JSON.parse(raw).error.code, 'TOKEN_MISSING');
    assert.ok(!raw.includes(JWT_A));
    assert.ok(!raw.includes(USER_A) && !raw.includes(USER_B));
  } finally {
    await server.close();
  }
});

test('TASK-096 I: propietario siempre del token verificado; body/query no puede suplantar', () => {
  assert.equal(recommendSchema.safeParse({ contexto: CONTEXT, userId: USER_B }).success, false);
  assert.equal(recommendSchema.safeParse({ contexto: CONTEXT, user_id: USER_B }).success, false);
  assert.equal(applySchema.safeParse({ propuestaIds: ['top'], contexto: CONTEXT, user_id: USER_B }).success, false);
  assert.equal(feedbackSchema.safeParse({ propuestaId: 'p', valoracion: 1, contexto: {}, userId: USER_B }).success, false);
  assert.equal(makeupCreateSchema.safeParse({ categoria: 'labial', nombre: 'X', user_id: USER_B }).success, false);
  assert.equal(makeupPatchSchema.safeParse({ nombre: 'X', userId: USER_B }).success, false);
  assert.equal(usageCreateSchema.safeParse({ outfitId: 'o', fechaUso: '2026-12-01', hoy: '2026-12-02', user_id: USER_B }).success, false);
  assert.equal(statsQuerySchema.safeParse({ hoy: '2026-12-02', user_id: USER_B }).success, false);

  const safeContext = recommendSchema.parse({ contexto: { ...CONTEXT, user_id: USER_B, userId: USER_B } });
  assert.equal(safeContext.contexto.user_id, undefined);
  assert.equal(safeContext.contexto.userId, undefined);
});

test('TASK-096 I: inventario A/B, preferencias y feedback aislados; no service_role ni credencial extra', async () => {
  const state = makeState();
  state.tokens[JWT_A] = USER_A;
  state.tables.garments.push(
    garment('own', USER_A, { categoria: 'superior', ...CONTEXT }),
    garment('foreign', USER_B, { categoria: 'superior', ...CONTEXT }),
  );
  state.tables.preference_model.push(
    { user_id: USER_A, pesos: { 'estilo:casual': 0.25 }, modelo_version: 'v1' },
    { user_id: USER_B, pesos: { 'estilo:formal': 1 }, modelo_version: 'v1' },
  );
  const factory = createFakeClientFactory(state);
  const toolsA = createTools({ jwt: JWT_A, userId: USER_A, clientFactory: factory });
  const inventory = await toolsA.getInventory();
  assert.deepEqual(inventory.map((row) => row.id), ['own']);
  assert.deepEqual((await toolsA.getPreferences()).pesos, { 'estilo:casual': 0.25 });
  assert.throws(() => toolsA.getFeedback(USER_B), (error) => error.code === 'AGENT_IDENTITY_INVALID');
  assert.deepEqual((await toolsA.getInventory(USER_B)).map((row) => row.id), ['own'], 'el método interno no acepta otro owner por argumento externo');
  assert.equal(isSupabaseConfigured(), false, 'sin Supabase no se inventan credenciales ni se exige service_role');
});
