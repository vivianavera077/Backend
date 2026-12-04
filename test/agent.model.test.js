require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTools, defaultClientFactory } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const model = require('../src/agent/preferences.model');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');

const USER_A = 'user-a';
const USER_B = 'user-b';
const JWT_A = 'jwt-A';
const JWT_B = 'jwt-B';

const setup = () => {
  const state = makeState();
  state.tokens[JWT_A] = USER_A;
  state.tokens[JWT_B] = USER_B;
  state.tables.garments.push(
    garment('g1', USER_A, { nombre: 'Blusa azul', categoria: 'superior', color: 'azul', estilo: 'casual', ocasion: 'diario', clima: 'templado' }),
    garment('g2', USER_A, { nombre: 'Pantalón negro', categoria: 'inferior', color: 'negro', estilo: 'casual', ocasion: 'diario', clima: 'templado' }),
    garment('g3', USER_A, { nombre: 'Zapatos marrón', categoria: 'calzado', color: 'marrón', estilo: 'casual', ocasion: 'diario', clima: 'templado' }),
    garment('g4', USER_A, { nombre: 'Suéter en lavandería', categoria: 'superior', color: 'azul', estilo: 'casual', ocasion: 'diario', estado: 'lavandería', disponible: false }),
    garment('g5', USER_A, { nombre: 'Pantalón gris', categoria: 'inferior', color: 'gris', estilo: 'casual', ocasion: 'diario', clima: 'templado' }),
    garment('b1', USER_B, { nombre: 'Abrigo ajeno', categoria: 'superior', color: 'rojo', disponible: true }),
  );
  const factory = createFakeClientFactory(state);
  return { state, factory };
};

const toolsFor = (factory, jwt, userId) => createTools({ jwt, userId, clientFactory: factory });
const runRecommend = (tools, contexto) =>
  createOrchestrator({ tools }).recommend({ jwt: JWT_A, userId: USER_A, contexto });

test('A/B: el cliente con JWT ajeno ve 0 prendas; el propio ve solo las suyas', async () => {
  const { factory } = setup();
  const propias = await toolsFor(factory, JWT_A, USER_A).getInventory();
  const ajenas = await toolsFor(factory, JWT_B, USER_A).getInventory();
  assert.deepEqual(propias.map((g) => g.id), ['g1', 'g2', 'g3', 'g4', 'g5']);
  assert.deepEqual(ajenas, []);
  assert.deepEqual(factory.calls.map((call) => call.jwt), [JWT_A, JWT_B]);
  assert.equal(factory.calls.some((call) => String(call.jwt).includes('service_role')), false);
});

test('sin JWT no se crea el cliente Supabase (503 controlado en la herramienta)', () => {
  assert.throws(() => defaultClientFactory(''), (error) => error.code === 'SUPABASE_UNAVAILABLE');
});

test('IDs reales: composeProposal rechaza cualquier prenda inventada', () => {
  const { factory } = setup();
  const { composeProposal } = toolsFor(factory, JWT_A, USER_A);
  assert.throws(
    () => composeProposal([{ prenda: garment('inventado', USER_A) }], { inventarioIds: ['g1'] }),
    (error) => error.code === 'AGENT_OUTPUT_INVALID',
  );
  const valida = composeProposal([{ prenda: garment('g1', USER_A) }], { inventarioIds: ['g1'] });
  assert.deepEqual(valida.propuestaIds, ['g1']);
  assert.ok(valida.explicacion.includes('No se han inventado prendas'));
});

test('el ancla se conserva en todas las propuestas; un ancla no disponible bloquea', async () => {
  const { factory } = setup();
  const tools = toolsFor(factory, JWT_A, USER_A);
  const resultado = await runRecommend(tools, { ancla: 'g1', ocasion: 'diario', maxPropuestas: 3 });
  assert.ok(resultado.propuestas.length > 0);
  for (const propuesta of resultado.propuestas) {
    assert.ok(propuesta.propuestaIds.includes('g1'));
    assert.ok(!propuesta.propuestaIds.includes('g4'));
  }
  const bloqueado = await runRecommend(tools, { ancla: 'g4', ocasion: 'diario' });
  assert.deepEqual(bloqueado.propuestas, []);
  assert.match(bloqueado.explicacion, /No encontramos una combinación válida/);
});

test('reset deja el feedback intacto y vuelve a pesos {} con versión v1', async () => {
  const { state, factory } = setup();
  state.tables.preference_model.push({ user_id: USER_A, modelo_version: 'v1', pesos: { 'estilo:casual': 0.5 } });
  state.tables.outfit_feedback.push({ id: 'fb-1', user_id: USER_A, propuesta_id: 'p1', valoracion: 1 });
  const tools = toolsFor(factory, JWT_A, USER_A);
  const reset = await tools.resetPreferences();
  assert.deepEqual(reset.pesos, {});
  assert.equal(reset.modelo_version, model.MODEL_VERSION);
  assert.equal(reset.feedback_conservado, true);
  assert.equal(state.tables.outfit_feedback.length, 1);
  assert.deepEqual((await tools.getPreferences()).pesos, {});
});

test('los pesos nunca anulan una regla dura (disponibilidad)', async () => {
  const { state, factory } = setup();
  state.tables.preference_model.push({ user_id: USER_A, modelo_version: 'v1', pesos: { 'estilo:casual': 1 } });
  const tools = toolsFor(factory, JWT_A, USER_A);
  const criterios = { ocasion: 'diario', estilo: 'casual' };
  const lavanderia = await tools.evaluateCandidate(
    state.tables.garments.find((g) => g.id === 'g4'), criterios,
  );
  assert.equal(lavanderia.elegible, false);
  assert.ok(lavanderia.reglas.includes('disponibilidad'));

  const resultado = await runRecommend(tools, criterios);
  const todos = resultado.propuestas.flatMap((propuesta) => propuesta.propuestaIds);
  assert.ok(!todos.includes('g4'), 'un peso alto no puede rehabilitar la prenda en lavandería');
  const ordenados = model.rankingScore(state.tables.garments, { 'estilo:casual': 1 }, criterios);
  assert.equal(ordenados.length, state.tables.garments.length, 'rankingScore no elimina candidatos');
});

test('feedback acotado a ±1 y reversible; resetModel() no toca feedback', () => {
  let pesos = model.initialWeights();
  for (let i = 0; i < 12; i += 1) pesos = model.applyFeedback(pesos, 1, { estilo: 'casual' });
  assert.equal(pesos['estilo:casual'], model.WEIGHT_MAX);
  for (let i = 0; i < 12; i += 1) pesos = model.applyFeedback(pesos, -1, { estilo: 'casual' });
  assert.equal(pesos['estilo:casual'], model.WEIGHT_MIN);
  assert.deepEqual(model.resetModel().pesos, {});
  assert.equal(model.resetModel().modelo_version, 'v1');
});

test('cambiar pieza sustituye solo el ID elegido y conserva ancla y resto', async () => {
  const { factory } = setup();
  const tools = toolsFor(factory, JWT_A, USER_A);
  const resultado = await runRecommend(tools, {
    modo: 'cambiar',
    prendaId: 'g2',
    ancla: 'g1',
    prendasActuales: ['g1', 'g2', 'g3'],
  });
  assert.ok(resultado.propuestas.length > 0);
  for (const propuesta of resultado.propuestas) {
    assert.ok(propuesta.propuestaIds.includes('g1'));
    assert.ok(propuesta.propuestaIds.includes('g3'));
    assert.ok(!propuesta.propuestaIds.includes('g2'));
    assert.ok(propuesta.propuestaIds.includes('g5'), 'la alternativa es del mismo rol');
    assert.equal(propuesta.propuestaIds.length, 3, 'solo cambia una pieza');
  }
});

test('bucle acotado y trazabilidad sin secretos', async () => {
  const { factory } = setup();
  const tools = toolsFor(factory, JWT_A, USER_A);
  const resultado = await runRecommend(tools, { ocasion: 'diario', maxPropuestas: 5 });
  assert.ok(resultado.propuestas.length <= 5);
  assert.ok(resultado.trazabilidad.iteraciones <= 5);
  assert.equal(resultado.trazabilidad.sinApiExterna, true);
  assert.match(resultado.trazabilidad.tipo, /no es un modelo generativo/);
  const texto = JSON.stringify(resultado);
  assert.equal(texto.includes(JWT_A), false);
  assert.equal(texto.toLowerCase().includes('service_role'), false);
});

// --- TASK-020: corrección de duplicados aparentes y etiquetas reales ---

const limitedState = (rows) => {
  const state = makeState();
  state.tokens[JWT_A] = USER_A;
  state.tables.garments.push(...rows.map((row) => garment(row.id, USER_A, row.extra)));
  return { state, factory: createFakeClientFactory(state) };
};

test('dedup por firma real: variantes con los mismos IDs se reducen a una sola propuesta', async () => {
  const { factory } = limitedState([
    { id: 'u1', extra: { nombre_etiqueta: 'Blusa roja', categoria: 'superior' } },
    { id: 'u2', extra: { nombre_etiqueta: 'Pantalón negro', categoria: 'inferior' } },
    { id: 'u3', extra: { nombre_etiqueta: 'Zapatos marrón', categoria: 'calzado' } },
  ]);
  const resultado = await runRecommend(toolsFor(factory, JWT_A, USER_A), { maxPropuestas: 3 });
  assert.equal(resultado.propuestas.length, 1, 'tres variantes con la misma firma se deduplican');
  assert.equal(resultado.trazabilidad.propuestasDeduplicadas, 2);
  assert.deepEqual(resultado.propuestas[0].propuestaIds.slice().sort(), ['u1', 'u2', 'u3']);
});

test('una sola combinación válida: explicación honesta, sin simular una Opción 2', async () => {
  const { factory } = limitedState([
    { id: 'v1', extra: { nombre_etiqueta: 'Vestido floral', categoria: 'vestido' } },
    { id: 'v2', extra: { nombre_etiqueta: 'Tacones', categoria: 'calzado' } },
  ]);
  const resultado = await runRecommend(toolsFor(factory, JWT_A, USER_A), { maxPropuestas: 3 });
  assert.equal(resultado.propuestas.length, 1);
  assert.match(
    resultado.explicacion,
    /Solo hay una combinación válida con tu armario actual; agrega más prendas para ver alternativas\./,
  );
  assert.equal(resultado.explicacion.includes('Opción 2'), false);
});

test('explicación usa nombre_etiqueta y fallback categoria; nunca nombre/tipo', () => {
  const { composeProposal } = createTools({
    jwt: JWT_A,
    userId: USER_A,
    clientFactory: createFakeClientFactory(makeState()),
  });
  const resultado = composeProposal([
    {
      prenda: {
        id: 'n1',
        categoria: 'vestido',
        nombre_etiqueta: '  Vestido floral  ',
        nombre: 'NOMBRE_FANTASMA',
        tipo: 'TIPO_FANTASMA',
      },
      razones: [],
    },
    {
      prenda: {
        id: 'n2',
        categoria: 'calzado',
        nombre: 'NOMBRE_FANTASMA_2',
        tipo: 'TIPO_FANTASMA_2',
      },
      razones: [],
    },
  ], { inventarioIds: ['n1', 'n2'] });
  assert.deepEqual(resultado.propuestaIds, ['n1', 'n2']);
  assert.match(resultado.explicacion, /Vestido floral/);
  assert.equal(resultado.explicacion.includes('  Vestido floral'), false, 'nombre_etiqueta se recorta');
  assert.match(resultado.explicacion, /Calzado/, 'fallback legible desde categoria');
  assert.equal(resultado.explicacion.includes('NOMBRE_FANTASMA'), false);
  assert.equal(resultado.explicacion.includes('TIPO_FANTASMA'), false);
  assert.equal(resultado.explicacion.includes('undefined'), false);
});

test('dedup conserva IDs reales y la prenda anclada', async () => {
  const { factory } = limitedState([
    { id: 'a1', extra: { nombre_etiqueta: 'Blusa anclada', categoria: 'superior' } },
    { id: 'a2', extra: { nombre_etiqueta: 'Falda', categoria: 'inferior' } },
    { id: 'a3', extra: { nombre_etiqueta: 'Tenis', categoria: 'calzado' } },
  ]);
  const resultado = await runRecommend(toolsFor(factory, JWT_A, USER_A), { ancla: 'a1', maxPropuestas: 3 });
  assert.equal(resultado.propuestas.length, 1);
  assert.deepEqual(resultado.propuestas[0].propuestaIds.slice().sort(), ['a1', 'a2', 'a3']);
  assert.ok(resultado.propuestas[0].propuestaIds.includes('a1'), 'el ancla permanece tras deduplicar');
});
