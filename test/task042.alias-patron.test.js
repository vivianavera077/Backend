'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTools } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const model = require('../src/agent/preferences.model');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');

const USER = 'user-t042-alias';
const JWT = 'jwt-t042-alias';

const unaFicha = (extra = {}) => garment('g1', USER, {
  categoria: 'superior',
  nombre_etiqueta: 'Prenda g1',
  color: 'azul',
  activa: true,
  ...extra,
});

const evaluar = (factory, prenda, criterios) => createTools({
  jwt: JWT, userId: USER, clientFactory: factory,
}).evaluateCandidate(prenda, criterios);

const estado = (extras = []) => {
  const state = makeState();
  state.tokens[JWT] = USER;
  state.tables.garments.push(...extras);
  return { state, factory: createFakeClientFactory(state) };
};

// ---------------------------------------------------------------------------
// Alias acordados, sin valores oficiales nuevos.
// ---------------------------------------------------------------------------

test('TASK-042 alias: solo los tres alias documentados; universidad nunca se asimila a diario', () => {
  assert.deepEqual(Object.keys(model.OCASION_ALIASES).sort(), ['deporte', 'diario', 'lluvioso']);
  assert.equal(model.aliasOcasion('universidad'), 'universidad');
  assert.equal(model.aliasOcasion('trabajo'), 'trabajo');
  assert.equal(model.aliasOcasion('diario'), 'salida-casual');
  assert.equal(model.aliasOcasion('deporte'), 'salida-casual');
  assert.equal(model.aliasOcasion('lluvioso'), 'lluvia');
});

test('TASK-042 alias: diario/deporte → salida_casual en ocasiones[]', () => {
  const { factory } = estado([]);
  const salidaCasual = unaFicha({ ocasion: 'salida_casual' });
  const diario = unaFicha({ ocasion: 'diario' });
  const deporte = unaFicha({ ocasion: 'deporte' });
  const universidad = unaFicha({ ocasion: 'universidad' });

  assert.equal(evaluar(factory, salidaCasual, { ocasiones: ['diario'] }).elegible, true);
  assert.equal(evaluar(factory, diario, { ocasiones: ['salida_casual'] }).elegible, true);
  assert.equal(evaluar(factory, deporte, { ocasiones: ['diario'] }).elegible, true);
  const rechazada = evaluar(factory, universidad, { ocasiones: ['diario'] });
  assert.equal(rechazada.elegible, false);
  assert.ok(rechazada.reglas.includes('ocasion'));
});

test('TASK-042 alias: lluvioso ≈ lluvia en clima, sin generalizar', () => {
  const { factory } = estado([]);
  const lluvia = unaFicha({ clima: 'lluvia' });
  const soleado = unaFicha({ clima: 'soleado' });
  assert.equal(evaluar(factory, lluvia, { clima: 'lluvioso' }).elegible, true);
  assert.equal(evaluar(factory, soleado, { clima: 'lluvioso' }).elegible, false);
});

test('TASK-042 estilos[]: multi-valor, ausencia neutra y retrocompatibilidad del singular', () => {
  const { factory } = estado([]);
  const casual = unaFicha({ estilo: 'casual' });
  const formal = unaFicha({ estilo: 'formal' });
  const sinDato = unaFicha();

  assert.equal(evaluar(factory, casual, { estilos: ['casual', 'deportivo'] }).elegible, true);
  assert.equal(evaluar(factory, formal, { estilos: ['casual', 'deportivo'] }).elegible, false);
  assert.equal(evaluar(factory, sinDato, { estilos: ['casual'] }).elegible, true, 'sin dato = neutro');
  assert.equal(evaluar(factory, casual, { estilos: [] }).elegible, true, 'array vacío cae al singular');
  const soloSingular = evaluar(factory, casual, { estilos: [], estilo: 'casual' });
  assert.equal(soloSingular.elegible, true);
});

test('TASK-042 patron: solo filtra si hay dato real; ausencia neutra y sin sinónimos', () => {
  const { factory } = estado([]);
  const rayas = unaFicha({ patron: 'rayas' });
  const floral = unaFicha({ patron: 'floral' });
  const sinDato = unaFicha();

  assert.equal(evaluar(factory, rayas, { patron: 'rayas' }).elegible, true);
  const rechazada = evaluar(factory, floral, { patron: 'rayas' });
  assert.equal(rechazada.elegible, false);
  assert.ok(rechazada.reglas.includes('patron'));
  assert.equal(evaluar(factory, sinDato, { patron: 'rayas' }).elegible, true, 'sin dato = neutro');
  assert.equal(evaluar(factory, floral, { patron: null }).elegible, true);

  const pesos = model.applyFeedback({}, 1, {
    patron: 'rayas', estilos: ['casual'], ocasiones: ['diario'], color: 'azul',
  });
  assert.deepEqual(Object.keys(pesos), ['color:azul'], 'los campos nuevos no crean pesos');
  assert.equal(Object.keys(pesos).some((clave) => clave.startsWith('patron:')), false);
});

test('TASK-042 alias en el motor: el inventario histórico sigue siendo elegible', async () => {
  const state = makeState();
  state.tokens[JWT] = USER;
  state.tables.garments.push(
    garment('p1', USER, { categoria: 'superior', ocasion: 'salida_casual', clima: 'templado', activa: true }),
    garment('p2', USER, { categoria: 'inferior', ocasion: 'salida_casual', clima: 'templado', activa: true }),
    garment('p3', USER, { categoria: 'calzado', ocasion: 'salida_casual', clima: 'templado', activa: true }),
    garment('p4', USER, { categoria: 'inferior', ocasion: 'universidad', clima: 'templado', activa: true }),
  );
  const factory = createFakeClientFactory(state);
  const resultado = await createOrchestrator({
    tools: createTools({ jwt: JWT, userId: USER, clientFactory: factory }),
  }).recommend({ jwt: JWT, userId: USER, contexto: { ocasiones: ['diario'], maxPropuestas: 3 } });

  assert.ok(resultado.propuestas.length > 0);
  const ids = [...new Set(resultado.propuestas.flatMap((p) => p.propuestaIds))];
  assert.ok(ids.includes('p1'));
  assert.equal(ids.includes('p4'), false, 'universidad no se asimila a diario');
});
