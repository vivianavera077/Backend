'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTools } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');

const USER = 'user-t044-patron';
const USER_B = 'user-t044-patron-b';
const JWT = 'jwt-t044-patron';

const base = (id, categoria, extra = {}) => garment(id, USER, {
  categoria,
  nombre_etiqueta: `Prenda ${id}`,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'templado',
  activa: true,
  disponible: true,
  ...extra,
});

const complemento = (id, categoria, subcategoria, extra = {}) =>
  base(id, categoria, { subcategoria, ...extra });

const evaluar = (factory, prenda, criterios) => createTools({
  jwt: JWT, userId: USER, clientFactory: factory,
}).evaluateCandidate(prenda, criterios);

const estado = (extras = []) => {
  const state = makeState();
  state.tokens[JWT] = USER;
  state.tables.garments.push(...extras);
  return { state, factory: createFakeClientFactory(state) };
};

const recomendar = (factory, contexto) => createOrchestrator({
  tools: createTools({ jwt: JWT, userId: USER, clientFactory: factory }),
}).recommend({ jwt: JWT, userId: USER, contexto });

const idsDe = (resultado) => [...new Set(resultado.propuestas.flatMap((p) => p.propuestaIds))];

// ---------------------------------------------------------------------------
// TASK-044: `subcategoria` como estampado SOLO en prendas base.
// ---------------------------------------------------------------------------

test('TASK-044: patrón derivado de subcategoria en prenda base, con normalización de token', () => {
  const { factory } = estado([]);
  const rayas = base('p-rayas', 'superior', { subcategoria: 'rayas' });
  const floral = base('p-floral', 'inferior', { subcategoria: 'floral' });
  const acentuado = base('p-acento', 'abrigo', { subcategoria: 'rayás' });

  assert.equal(evaluar(factory, rayas, { patron: 'rayas' }).elegible, true);
  const rechazada = evaluar(factory, floral, { patron: 'rayas' });
  assert.equal(rechazada.elegible, false);
  assert.ok(rechazada.reglas.includes('patron'));
  assert.equal(evaluar(factory, acentuado, { patron: 'rayas' }).elegible, true, 'sin tildes ni guiones bajos');
});

test('TASK-044: coincidencia exacta; un subtipo más largo no coincide por substring', () => {
  const { factory } = estado([]);
  const finas = base('p-finas', 'superior', { subcategoria: 'rayas-finas' });
  const rayas = base('p-rayas', 'superior', { subcategoria: 'rayas' });

  const rechazada = evaluar(factory, finas, { patron: 'rayas' });
  assert.equal(rechazada.elegible, false, 'sin `includes` bidireccional');
  assert.ok(rechazada.reglas.includes('patron'));
  assert.equal(evaluar(factory, rayas, { patron: 'rayas-finas' }).elegible, false);
  assert.equal(evaluar(factory, finas, { patron: 'rayas-finas' }).elegible, true);
});

test('TASK-044: un `patron` real existente prevalece sobre subcategoria', () => {
  const { factory } = estado([]);
  const conPatron = base('p-real', 'superior', { patron: 'floral', subcategoria: 'rayas' });

  assert.equal(evaluar(factory, conPatron, { patron: 'rayas' }).elegible, false);
  assert.equal(evaluar(factory, conPatron, { patron: 'floral' }).elegible, true);
});

test('TASK-044: subcategoria de accesorios/cabello, carteras y calzado NO es estampado', () => {
  const { factory } = estado([]);
  const accesorio = complemento('acc-collar', 'accesorios', 'rayas');
  const cabello = complemento('acc-cabello', 'accesorios', 'cabello');
  const cartera = complemento('car-cross', 'carteras', 'rayas');
  const botas = complemento('z-botas', 'calzado', 'rayas');

  for (const prenda of [accesorio, cabello, cartera, botas]) {
    const evaluacion = evaluar(factory, prenda, { patron: 'rayas' });
    assert.equal(evaluacion.elegible, true, `subtipo no se lee como estampado: ${prenda.id}`);
    assert.equal(evaluacion.reglas.includes('patron'), false);
    assert.equal(evaluar(factory, prenda, {}).elegible, true);
  }

  // Un `patron` real, si existiera, sí se aplica también al complemento.
  const conPatronReal = complemento('acc-real', 'accesorios', 'rayas', { patron: 'floral' });
  const rechazada = evaluar(factory, conPatronReal, { patron: 'rayas' });
  assert.equal(rechazada.elegible, false);
  assert.ok(rechazada.reglas.includes('patron'));
});

test('TASK-044: sin dato de estampado en la prenda la regla permanece neutra', () => {
  const { factory } = estado([]);
  const sinDato = base('p-sin', 'superior');

  assert.equal(evaluar(factory, sinDato, { patron: 'rayas' }).elegible, true);
  assert.equal(evaluar(factory, sinDato, { patron: null }).elegible, true);
  assert.equal(evaluar(factory, sinDato, {}).elegible, true);
  assert.equal(evaluar(factory, base('p-con', 'superior', { subcategoria: 'rayas' }), {}).elegible, true);
});

// ---------------------------------------------------------------------------
// RF-401..407: el nuevo origen del patrón no rompe complementos ni aislamiento.
// ---------------------------------------------------------------------------

test('TASK-044 / RF-401–407: patrón no altera inventario real, complementos ni reglas duras', async () => {
  const { factory, state } = estado([
    base('p-rayas', 'superior', { subcategoria: 'rayas' }),
    base('p-liso', 'inferior', { subcategoria: 'liso', patron: 'liso' }),
    base('p-rayas-inferior', 'inferior', { subcategoria: 'rayas' }),
    complemento('z-botas', 'calzado', 'botas'),
    complemento('acc-cabello', 'accesorios', 'cabello'),
    complemento('acc-collar', 'accesorios', 'collar'),
    complemento('car-cross', 'carteras', 'crossbody'),
    garment('b-ajena', USER_B, {
      categoria: 'superior', subcategoria: 'rayas', activa: true, disponible: true,
    }),
  ]);
  const resultado = await recomendar(factory, {
    patron: 'rayas', incluirAccesorios: true, incluirCartera: true,
    tipoCartera: 'crossbody', maxAccesorios: 3, color: 'azul', clima: 'templado',
  });
  const ids = idsDe(resultado);

  assert.ok(resultado.propuestas.length > 0);
  assert.ok(ids.includes('p-rayas'), 'la base con estampado real entra');
  assert.equal(ids.includes('p-liso'), false, 'el estampado sigue siendo regla dura');
  assert.ok(ids.includes('z-botas'), 'subcategoria de calzado no se lee como patrón');
  assert.ok(ids.some((id) => id.startsWith('acc-')), 'los accesorios siguen entrando');
  assert.ok(ids.includes('car-cross'), 'tipoCartera y RF-403 intactos');
  assert.equal(ids.includes('b-ajena'), false, 'aislamiento por JWT');
  const reales = new Set(state.tables.garments
    .filter((g) => g.user_id === USER).map((g) => String(g.id)));
  for (const id of ids) assert.ok(reales.has(id), `ID ajeno o inventado: ${id}`);

  assert.ok(resultado.trazabilidad.reglasAplicadas.includes('patron'));
  assert.equal(resultado.trazabilidad.complementos.carteras, 1, 'RF-404: cartera máx. 1');
  assert.equal(resultado.trazabilidad.complementos.accesorios, 2);
  for (const propuesta of resultado.propuestas) {
    assert.equal(new Set(propuesta.propuestaIds).size, propuesta.propuestaIds.length, 'sin duplicados');
    assert.ok(propuesta.razones.length <= 3);
  }
});
