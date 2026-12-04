'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTools } = require('../src/agent/tools');
const { createOrchestrator, esChaqueta } = require('../src/agent/orchestrator');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');

const USER = 'user-t042-chaqueta';
const USER_B = 'user-t042-chaqueta-b';
const JWT = 'jwt-t042-chaqueta';

const principal = (id, categoria, extra = {}) => garment(id, USER, {
  categoria,
  nombre_etiqueta: `Prenda ${id}`,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'frio',
  activa: true,
  ...extra,
});

const chaqueta = (id, userId = USER, extra = {}) => garment(id, userId, {
  categoria: 'chaqueta',
  nombre_etiqueta: `Chaqueta ${id}`,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'frio',
  activa: true,
  ...extra,
});

const estado = (extras = []) => {
  const state = makeState();
  state.tokens[JWT] = USER;
  state.tables.garments.push(
    principal('p1', 'superior'),
    principal('p2', 'inferior'),
    principal('p3', 'calzado'),
    ...extras,
  );
  return { state, factory: createFakeClientFactory(state) };
};

const recomendar = (factory, contexto) => createOrchestrator({
  tools: createTools({ jwt: JWT, userId: USER, clientFactory: factory }),
}).recommend({ jwt: JWT, userId: USER, contexto });

const idsDe = (resultado) => [...new Set(resultado.propuestas.flatMap((p) => p.propuestaIds))];
const chaquetasDe = (resultado) => idsDe(resultado).filter((id) => id.startsWith('ch-'));

// ---------------------------------------------------------------------------
// null = RF-308 previo: no se añade una chaqueta automática.
// ---------------------------------------------------------------------------

test('TASK-042 chaqueta: null/ausente mantiene el comportamiento previo', async () => {
  const { factory } = estado([chaqueta('ch-real')]);
  const sinCampo = await recomendar(factory, { clima: 'frio' });
  const explicito = await recomendar(factory, { clima: 'frio', incluirChaqueta: null });

  assert.equal(sinCampo.trazabilidad.complementos.chaquetas, 0);
  assert.equal(explicito.trazabilidad.complementos.chaquetas, 0);
  assert.deepEqual(idsDe(sinCampo), idsDe(explicito), 'null explícito equivale a ausente');
  assert.equal(sinCampo.trazabilidad.v2Activo, false, 'cliente v1 sigue en versión anterior');
});

// ---------------------------------------------------------------------------
// true = solo una chaqueta real, activa, disponible y compatible.
// ---------------------------------------------------------------------------

test('TASK-042 chaqueta: true incluye una única chaqueta real compatible', async () => {
  const { factory } = estado([
    chaqueta('ch-1'),
    chaqueta('ch-2'),
    chaqueta('ch-baja', USER, { activa: false }),
    chaqueta('ch-ajena', USER_B),
  ]);
  assert.equal(esChaqueta(chaqueta('ch-1')), true);

  const resultado = await recomendar(factory, {
    clima: 'frio', incluirChaqueta: true, maxPropuestas: 3,
  });
  assert.ok(resultado.propuestas.length > 0);
  const ids = chaquetasDe(resultado);
  assert.equal(ids.length, 1, 'una sola chaqueta, nunca dos por existir');
  assert.ok(ids[0] === 'ch-1' || ids[0] === 'ch-2');
  assert.equal(ids.includes('ch-baja'), false);
  assert.equal(ids.includes('ch-ajena'), false);
  for (const propuesta of resultado.propuestas) {
    assert.equal(propuesta.propuestaIds.filter((id) => id.startsWith('ch-')).length, 1);
  }
  assert.equal(resultado.trazabilidad.complementos.chaquetas, 1);
  assert.equal(resultado.trazabilidad.v2Activo, true);
});

test('TASK-042 chaqueta: true sin chaqueta elegible no la inventa y lo explica', async () => {
  const sinChaqueta = estado([]);
  const resultadoVacio = await recomendar(sinChaqueta.factory, {
    clima: 'frio', incluirChaqueta: true,
  });
  assert.equal(chaquetasDe(resultadoVacio).length, 0);
  assert.match(resultadoVacio.explicacion, /No encontramos una chaqueta activa, disponible y compatible/);
  assert.match(resultadoVacio.explicacion, /no la hemos inventado/);

  const conBloqueadas = estado([
    chaqueta('ch-lavanderia', USER, { disponible: false, estado: 'lavandería' }),
    chaqueta('ch-calurosa', USER, { clima: 'caluroso' }),
    chaqueta('ch-ajena', USER_B),
  ]);
  const resultadoBloqueado = await recomendar(conBloqueadas.factory, {
    clima: 'frio', incluirChaqueta: true,
  });
  assert.equal(chaquetasDe(resultadoBloqueado).length, 0);
  assert.match(resultadoBloqueado.explicacion, /No encontramos una chaqueta activa, disponible y compatible/);
});

// ---------------------------------------------------------------------------
// false = exclusión efectiva, salvo el ancla inmutable.
// ---------------------------------------------------------------------------

test('TASK-042 chaqueta: false excluye aunque exista una chaqueta compatible', async () => {
  const { factory } = estado([chaqueta('ch-real')]);
  const resultado = await recomendar(factory, { clima: 'frio', incluirChaqueta: false });
  assert.ok(resultado.propuestas.length > 0);
  assert.equal(chaquetasDe(resultado).length, 0);
  assert.equal(resultado.trazabilidad.complementos.chaquetas, 0);
});

test('TASK-042 chaqueta: false conserva el ancla y explica la incompatibilidad sin borrarla', async () => {
  const { factory } = estado([chaqueta('ch-ancla')]);
  const resultado = await recomendar(factory, {
    clima: 'frio', incluirChaqueta: false, ancla: 'ch-ancla', maxPropuestas: 3,
  });
  assert.ok(resultado.propuestas.length > 0, 'no se produce un outfit sin el ancla');
  for (const propuesta of resultado.propuestas) {
    assert.ok(propuesta.propuestaIds.includes('ch-ancla'), 'el ancla permanece');
    assert.equal(propuesta.propuestaIds.filter((id) => id.startsWith('ch-')).length, 1);
  }
  assert.match(resultado.explicacion, /es tu prenda anclada: la conservamos sin sustituirla/);
});

test('TASK-042 chaqueta: true con chaqueta anclada no añade una segunda', async () => {
  const { factory } = estado([chaqueta('ch-ancla'), chaqueta('ch-otra')]);
  const resultado = await recomendar(factory, {
    clima: 'frio', incluirChaqueta: true, ancla: 'ch-ancla', maxPropuestas: 3,
  });
  assert.ok(resultado.propuestas.length > 0);
  for (const propuesta of resultado.propuestas) {
    assert.ok(propuesta.propuestaIds.includes('ch-ancla'));
    assert.equal(propuesta.propuestaIds.includes('ch-otra'), false);
  }
  assert.equal(resultado.trazabilidad.complementos.chaquetas, 0, 'ya está fijada como ancla');
});
