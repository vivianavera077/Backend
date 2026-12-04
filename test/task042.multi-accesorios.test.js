'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTools } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');

const USER = 'user-t042-acc';
const USER_B = 'user-t042-acc-b';
const JWT = 'jwt-t042-acc';

const principal = (id, categoria, extra = {}) => garment(id, USER, {
  categoria,
  nombre_etiqueta: `Prenda ${id}`,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'templado',
  activa: true,
  ...extra,
});

const accesorio = (id, subcategoria, extra = {}) => garment(id, USER, {
  categoria: 'accesorios',
  subcategoria,
  nombre_etiqueta: `Accesorio ${id}`,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'templado',
  activa: true,
  ...extra,
});

const cartera = (id, extra = {}) => accesorio(id, 'crossbody', {
  categoria: 'carteras',
  nombre_etiqueta: `Cartera ${id}`,
  color: 'negro',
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
  const factory = createFakeClientFactory(state);
  return { state, factory };
};

const recomendar = (factory, contexto) => createOrchestrator({
  tools: createTools({ jwt: JWT, userId: USER, clientFactory: factory }),
}).recommend({ jwt: JWT, userId: USER, contexto });

const idsDe = (resultado) => [...new Set(resultado.propuestas.flatMap((p) => p.propuestaIds))];
const accesoriosDe = (propuesta) => propuesta.propuestaIds.filter((id) => id.startsWith('acc-'));

// ---------------------------------------------------------------------------
// Tope y distinción por subcategoría/rol (RF-404, maxAccesorios 0..3)
// ---------------------------------------------------------------------------

test('TASK-042 multi-accesorio: maxAccesorios=3 elige tres subcategorías distintas y reales', async () => {
  const { state, factory } = estado([
    accesorio('acc-collar', 'collar'),
    accesorio('acc-pulsera', 'pulsera'),
    accesorio('acc-aretes', 'aretes'),
    accesorio('acc-collar-2', 'collar'),
    accesorio('acc-baja', 'gafas', { activa: false }),
    accesorio('acc-lav', 'reloj', { disponible: false, estado: 'lavandería' }),
    garment('acc-ajena', USER_B, {
      categoria: 'accesorios', subcategoria: 'sombrero', activa: true, disponible: true,
    }),
  ]);
  const resultado = await recomendar(factory, {
    incluirAccesorios: true, maxAccesorios: 3, maxPropuestas: 3,
  });
  assert.ok(resultado.propuestas.length > 0);
  const ids = idsDe(resultado);
  for (const esperado of ['acc-collar', 'acc-pulsera', 'acc-aretes']) {
    assert.ok(ids.includes(esperado), `falta ${esperado}`);
  }
  for (const prohibido of ['acc-collar-2', 'acc-baja', 'acc-lav', 'acc-ajena']) {
    assert.equal(ids.includes(prohibido), false, `no debe aparecer ${prohibido}`);
  }
  for (const propuesta of resultado.propuestas) {
    const elegidos = accesoriosDe(propuesta);
    assert.equal(elegidos.length, 3);
    assert.equal(new Set(elegidos).size, 3, 'sin duplicados del mismo ID');
  }
  assert.equal(resultado.trazabilidad.complementos.accesorios, 3);
  const reales = new Set(state.tables.garments.filter((g) => g.user_id === USER).map((g) => g.id));
  for (const id of ids) assert.ok(reales.has(id), `ID ajeno o inventado: ${id}`);
});

test('TASK-042 multi-accesorio: topes 0 y 2; sin duplicar rol cuando no hay subcategoría', async () => {
  const { factory } = estado([
    accesorio('acc-con-sub-1', 'collar'),
    accesorio('acc-con-sub-2', 'pulsera'),
    accesorio('acc-sin-sub-1', ''),
    accesorio('acc-sin-sub-2', ''),
  ]);
  // Las fichas con subcategoría vacía comparten la clave `rol:accesorio`.

  const cero = await recomendar(factory, { incluirAccesorios: true, maxAccesorios: 0 });
  assert.equal(idsDe(cero).some((id) => id.startsWith('acc-')), false);
  assert.equal(cero.trazabilidad.complementos.accesorios, 0);

  const dos = await recomendar(factory, { incluirAccesorios: true, maxAccesorios: 2 });
  for (const propuesta of dos.propuestas) {
    const elegidos = accesoriosDe(propuesta);
    assert.equal(elegidos.length, 2);
    assert.equal(new Set(elegidos).size, 2);
  }
  assert.equal(dos.trazabilidad.complementos.accesorios, 2);
});

test('TASK-042 multi-accesorio: la cartera sigue con máx. 1 e independiente', async () => {
  const { factory } = estado([
    accesorio('acc-collar', 'collar'),
    accesorio('acc-pulsera', 'pulsera'),
    accesorio('acc-aretes', 'aretes'),
    cartera('car-1', { subcategoria: 'crossbody' }),
    cartera('car-2', { subcategoria: 'tote' }),
  ]);
  const resultado = await recomendar(factory, {
    incluirAccesorios: true, incluirCartera: true, maxAccesorios: 3,
  });
  for (const propuesta of resultado.propuestas) {
    assert.equal(accesoriosDe(propuesta).length, 3);
    assert.equal(propuesta.propuestaIds.filter((id) => id.startsWith('car-')).length, 1);
  }
  assert.equal(resultado.trazabilidad.complementos.carteras, 1);

  const soloCartera = await recomendar(factory, {
    incluirAccesorios: false, incluirCartera: true, maxAccesorios: 3,
  });
  assert.equal(idsDe(soloCartera).some((id) => id.startsWith('acc-')), false);
  assert.equal(idsDe(soloCartera).filter((id) => id.startsWith('car-')).length, 1);
});

// ---------------------------------------------------------------------------
// Reglas duras y pesos personales sobre cada accesorio
// ---------------------------------------------------------------------------

test('TASK-042 multi-accesorio: color y color_dominante se aplican a cada accesorio', async () => {
  const { factory } = estado([
    accesorio('acc-azul', 'collar', { color: 'azul' }),
    accesorio('acc-rojo', 'pulsera', { color: 'rojo' }),
    accesorio('acc-dominante', 'reloj', { color: 'gris', color_dominante: 'azul' }),
  ]);
  const resultado = await recomendar(factory, {
    incluirAccesorios: true, maxAccesorios: 3, color: 'azul',
  });
  const ids = idsDe(resultado);
  assert.ok(ids.includes('acc-azul'));
  assert.ok(ids.includes('acc-dominante'), 'color_dominante es metadato real');
  assert.equal(ids.includes('acc-rojo'), false);
});

test('TASK-042 multi-accesorio: estilo, ocasión y clima filtran cada accesorio', async () => {
  const { factory } = estado([
    accesorio('acc-casual', 'collar', { estilo: 'casual', ocasion: 'diario', clima: 'templado' }),
    accesorio('acc-formal', 'pulsera', { estilo: 'formal', ocasion: 'diario', clima: 'templado' }),
    accesorio('acc-trabajo', 'reloj', { estilo: 'casual', ocasion: 'trabajo', clima: 'templado' }),
    accesorio('acc-caluroso', 'gafas', { estilo: 'casual', ocasion: 'diario', clima: 'caluroso' }),
  ]);
  const resultado = await recomendar(factory, {
    incluirAccesorios: true, maxAccesorios: 3,
    estilos: ['casual'], ocasiones: ['diario'], clima: 'templado',
  });
  assert.deepEqual(idsDe(resultado).filter((id) => id.startsWith('acc-')), ['acc-casual']);
  assert.match(resultado.explicacion, /Solo encontramos 1 accesorio\(s\) compatible\(s\)/);
});

test('TASK-042 multi-accesorio: los pesos personales solo ordenan el subconjunto elegido', async () => {
  const { state, factory } = estado([
    accesorio('acc-azul-1', 'collar', { color: 'azul' }),
    accesorio('acc-azul-2', 'pulsera', { color: 'azul' }),
    accesorio('acc-rojo', 'aretes', { color: 'rojo' }),
  ]);
  state.tables.preference_model.push({
    user_id: USER, modelo_version: 'v1', pesos: { 'color:azul': 1 },
  });
  const resultado = await recomendar(factory, { incluirAccesorios: true, maxAccesorios: 2 });
  const elegidos = idsDe(resultado).filter((id) => id.startsWith('acc-'));
  assert.equal(elegidos.length, 2);
  assert.ok(elegidos.includes('acc-azul-1'));
  assert.ok(elegidos.includes('acc-azul-2'));
  assert.equal(elegidos.includes('acc-rojo'), false, 'un peso alto ordena, no rehabilita');
});
