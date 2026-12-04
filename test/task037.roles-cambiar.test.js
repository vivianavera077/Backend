'use strict';
require('./support/env');
// Varias recomendaciones por prueba: se amplían los topes como en el resto de la suite.
process.env.AGENT_RATE_RECOMMEND = '50';
process.env.AGENT_RATE_FEEDBACK = '50';
process.env.AGENT_RATE_WINDOW_MINUTES = '1';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTools } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');

const USER = 'user-t037';
const JWT = 'jwt-t037';

const principal = (id, categoria) => garment(id, USER, {
  categoria,
  nombre_etiqueta: `Prenda ${id}`,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'templado',
});

/** Permite fijar `rol` y `categoria` por separado para simular datos homogéneos y mixtos. */
const complemento = (id, categoria, rol) => garment(id, USER, {
  categoria,
  ...(rol === undefined ? {} : { rol }),
  nombre_etiqueta: `Complemento ${id}`,
  activa: true,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'templado',
});

const estado = (extras = []) => {
  const state = makeState();
  state.tokens[JWT] = USER;
  state.tables.garments.push(
    principal('p-superior', 'superior'),
    principal('p-inferior', 'inferior'),
    principal('p-calzado', 'calzado'),
    ...extras,
  );
  return { state, factory: createFakeClientFactory(state) };
};

const recomendador = (factory) => createOrchestrator({
  tools: createTools({ jwt: JWT, userId: USER, clientFactory: factory }),
});

const recomendar = (factory, contexto) => recomendador(factory).recommend({
  jwt: JWT, userId: USER, contexto,
});

const idsDe = (resultado) => [...new Set(resultado.propuestas.flatMap((p) => p.propuestaIds))].sort();

const contextoCambio = (prendaId, prendasActuales) => ({
  modo: 'cambiar',
  prendaId,
  prendasActuales: [...new Set([...prendasActuales, 'p-calzado'])],
  incluirAccesorios: true,
  incluirCartera: false,
});

// ---------------------------------------------------------------------------
// (a) Dato homogéneo: la normalización compartida no cambia el resultado.
// ---------------------------------------------------------------------------

test('TASK-037 (a): dato homogéneo conserva el resultado tanto en singular como en plural', async () => {
  const singular = estado([
    complemento('acc-origen', 'accesorio', 'accesorio'),
    complemento('acc-alt', 'accesorio', 'accesorio'),
  ]).factory;
  const plural = estado([
    complemento('acc-origen', 'accesorios', 'accesorios'),
    complemento('acc-alt', 'accesorios', 'accesorios'),
  ]).factory;

  const contexto = contextoCambio('acc-origen', ['p-superior', 'p-inferior', 'acc-origen']);
  const resultadoSingular = await recomendar(singular, contexto);
  const resultadoPlural = await recomendar(plural, contexto);

  assert.ok(resultadoSingular.propuestas.length > 0);
  assert.deepEqual(idsDe(resultadoSingular), idsDe(resultadoPlural), 'convenciones homogéneas equivalentes');
  for (const resultado of [resultadoSingular, resultadoPlural]) {
    const ids = idsDe(resultado);
    assert.ok(ids.includes('acc-alt'), 'la alternativa del mismo rol se conserva');
    assert.equal(ids.includes('acc-origen'), false, 'la pieza sustituida no reaparece');
    assert.ok(ids.includes('p-superior') && ids.includes('p-inferior'), 'el resto del conjunto queda fijo');
    assert.equal(ids.includes('p-calzado'), true, 'la pieza original no se añade; ya forma parte del conjunto');
  }
});

// ---------------------------------------------------------------------------
// (b) Dato mixto: singular/plural no debe perder alternativas válidas.
// ---------------------------------------------------------------------------

test('TASK-037 (b): alternativa en plural no se descarta al cambiar una prenda en singular', async () => {
  const { state, factory } = estado([
    complemento('acc-origen', 'accesorio', 'accesorio'),
    complemento('acc-alt-plural', 'accesorios', 'accesorios'),
  ]);
  const elegible = createTools({ jwt: JWT, userId: USER, clientFactory: factory })
    .evaluateCandidate(state.tables.garments.find((g) => g.id === 'acc-alt-plural'), {});
  assert.equal(elegible.elegible, true, 'es real y pasa reglas duras; está en el pozo por categoría');

  const resultado = await recomendar(factory,
    contextoCambio('acc-origen', ['p-superior', 'p-inferior', 'acc-origen']));
  assert.ok(resultado.propuestas.length > 0);
  const ids = idsDe(resultado);
  assert.ok(ids.includes('acc-alt-plural'), 'el plural se reconoce como el mismo rol');
  assert.equal(ids.includes('acc-origen'), false);
});

test('TASK-037 (b2): rol distinto de categoría no descarta la alternativa del mismo conjunto', async () => {
  const { factory } = estado([
    complemento('acc-origen', 'accesorio', 'bolso'),
    complemento('acc-alt', 'accesorios'), // sin `rol`: solo categoría en plural
  ]);

  const resultado = await recomendar(factory,
    contextoCambio('acc-origen', ['p-superior', 'p-inferior', 'acc-origen']));
  assert.ok(resultado.propuestas.length > 0);
  const ids = idsDe(resultado);
  assert.ok(ids.includes('acc-alt'), 'la categoría canónica coincide aunque el texto del rol difiera');
  assert.equal(ids.includes('acc-origen'), false);
});

// ---------------------------------------------------------------------------
// (c) La regla de mismo rol sigue vigente para prendas de otro rol.
// ---------------------------------------------------------------------------

test('TASK-037 (c): una prenda de otro rol sí se descarta en modo cambiar', async () => {
  const { state, factory } = estado([
    principal('p-superior-alt', 'superior'),
    principal('p-inferior-alt', 'inferior'),
    complemento('acc-origen', 'accesorio', 'accesorio'),
    complemento('acc-alt', 'accesorios', 'accesorios'),
    complemento('car-real', 'carteras', 'cartera'),
  ]);
  const evaluacion = createTools({ jwt: JWT, userId: USER, clientFactory: factory })
    .evaluateCandidate(state.tables.garments.find((g) => g.id === 'p-superior-alt'), {});
  assert.equal(evaluacion.elegible, true, 'pasa reglas duras; solo el filtro de rol la excluye');

  const cambioPrincipal = await recomendar(factory, {
    modo: 'cambiar',
    prendaId: 'p-inferior',
    prendasActuales: ['p-superior', 'p-inferior', 'p-calzado'],
    incluirAccesorios: false,
    incluirCartera: false,
  });
  assert.ok(cambioPrincipal.propuestas.length > 0);
  const idsPrincipales = idsDe(cambioPrincipal);
  assert.ok(idsPrincipales.includes('p-inferior-alt'), 'sí se ofrece el mismo rol');
  assert.equal(idsPrincipales.includes('p-superior-alt'), false, 'otro rol se descarta');
  assert.equal(idsPrincipales.includes('p-inferior'), false, 'solo se sustituye el ID elegido');

  const cambioAccesorio = await recomendar(factory,
    contextoCambio('acc-origen', ['p-superior', 'p-inferior', 'acc-origen']));
  assert.ok(idsDe(cambioAccesorio).includes('acc-alt'), 'sí se ofrece la alternativa válida');
  assert.equal(idsDe(cambioAccesorio).includes('car-real'), false, 'una cartera nunca sustituye a un accesorio');
});
