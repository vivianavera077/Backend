'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTools } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');

const USER = 'user-t042-cambio';
const JWT = 'jwt-t042-cambio';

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

test('TASK-042 cambio de accesorio: sustituye solo ese ID y conserva ancla, principales y otros accesorios', async () => {
  const { factory } = estado([
    accesorio('acc-1', 'collar'),
    accesorio('acc-2', 'collar'),
    accesorio('acc-3', 'pulsera'),
    accesorio('acc-4', 'aretes'),
  ]);
  const resultado = await recomendar(factory, {
    modo: 'cambiar',
    prendaId: 'acc-1',
    ancla: 'p1',
    prendasActuales: ['p1', 'p2', 'p3', 'acc-1', 'acc-3'],
    incluirAccesorios: true,
    maxAccesorios: 2,
    maxPropuestas: 3,
  });
  assert.ok(resultado.propuestas.length > 0);
  const ids = idsDe(resultado);
  assert.ok(ids.includes('acc-2'), 'la alternativa respeta la subcategoría real');
  assert.ok(ids.includes('acc-3'), 'el otro accesorio permanece');
  assert.ok(ids.includes('p1') && ids.includes('p2'), 'ancla y principal se conservan');
  assert.equal(ids.includes('acc-1'), false, 'solo se sustituye el ID elegido');
  assert.equal(ids.includes('acc-4'), false, 'no se añade un accesorio nuevo en modo cambiar');
  assert.equal(ids.includes('p3'), true, 'la pieza original no se añade; ya forma parte del conjunto');
  for (const propuesta of resultado.propuestas) {
    assert.ok(propuesta.propuestaIds.includes('p1'));
    assert.ok(propuesta.propuestaIds.includes('acc-3'));
    assert.equal(propuesta.propuestaIds.includes('acc-1'), false);
  }
});

test('TASK-042 cambio de accesorio: la alternativa se revalida contra las reglas duras v2', async () => {
  const { factory } = estado([
    accesorio('acc-1', 'collar'),
    accesorio('acc-2', 'collar', { color: 'rojo' }),
    accesorio('acc-3', 'pulsera'),
  ]);
  const resultado = await recomendar(factory, {
    modo: 'cambiar',
    prendaId: 'acc-1',
    prendasActuales: ['p1', 'p2', 'acc-1'],
    incluirAccesorios: true,
    maxAccesorios: 2,
    color: 'azul',
    estilos: ['casual'],
    ocasiones: ['diario'],
  });
  assert.equal(idsDe(resultado).includes('acc-2'), false, 'un color distinto no se rehabilita');
  assert.equal(idsDe(resultado).includes('acc-1'), false);
  assert.match(resultado.explicacion, /No encontramos una combinación válida/);
});

test('TASK-042 cambio de principal: conserva todos los accesorios del conjunto original', async () => {
  const { factory } = estado([
    principal('p2-alt', 'inferior'),
    accesorio('acc-3', 'pulsera'),
    accesorio('acc-4', 'aretes'),
  ]);
  const resultado = await recomendar(factory, {
    modo: 'cambiar',
    prendaId: 'p2',
    prendasActuales: ['p1', 'p2', 'p3', 'acc-3', 'acc-4'],
    incluirAccesorios: false,
    maxAccesorios: 3,
    maxPropuestas: 3,
  });
  assert.ok(resultado.propuestas.length > 0);
  const ids = idsDe(resultado);
  assert.ok(ids.includes('p2-alt'), 'solo se sustituye la principal elegida');
  assert.ok(ids.includes('acc-3') && ids.includes('acc-4'), 'los accesorios se conservan');
  assert.equal(ids.includes('p2'), false);
  for (const propuesta of resultado.propuestas) {
    assert.equal(propuesta.propuestaIds.filter((id) => id.startsWith('acc-')).length, 2);
  }
});

test('TASK-042 modo cambiar sin prendaId sigue rechazándose con campos v2', () => {
  const { recommendSchema } = require('../src/validators/agent.validator');
  assert.equal(recommendSchema.safeParse({
    contexto: { modo: 'cambiar', maxAccesorios: 2, incluirChaqueta: true },
  }).success, false);
});
