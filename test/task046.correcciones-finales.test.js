'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const model = require('../src/agent/preferences.model');
const { createTools } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const {
  recommendSchema,
  CATALOGO_OCASIONES,
  CATALOGO_ESTILOS,
} = require('../src/validators/agent.validator');
const { createAgentRoutes } = require('../src/routes/agent.routes');
const errorHandler = require('../src/middlewares/errorHandler');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, assertValidationDetails, findDetail } = require('./support/contract');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');

const USER = 'user-t046';
const OTRO = 'user-t046-otro';
const JWT = 'jwt-t046';
const JWT_OTRO = 'jwt-t046-otro';

const estadoCon = (prendas = []) => {
  const state = makeState();
  state.tokens[JWT] = USER;
  state.tokens[JWT_OTRO] = OTRO;
  state.tables.garments.push(...prendas);
  return { state, factory: createFakeClientFactory(state) };
};

const ficha = (id, userId = USER, extra = {}) => garment(id, userId, {
  categoria: 'superior',
  nombre_etiqueta: `Prenda ${id}`,
  activa: true,
  disponible: true,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'templado',
  ...extra,
});

const recomendador = (factory, jwt = JWT, userId = USER) => createOrchestrator({
  tools: createTools({ jwt, userId, clientFactory: factory }),
});

const recomendar = (factory, contexto, jwt = JWT, userId = USER) => recomendador(factory, jwt, userId)
  .recommend({ jwt, userId, contexto });

const idsDe = (resultado) => [...new Set(resultado.propuestas.flatMap((p) => p.propuestaIds))];

const pruebaRuta = async (contexto) => {
  const probe = express();
  probe.use(express.json());
  probe.use('/api/v1/agent', createAgentRoutes(
    { recommend: (req, res) => res.status(200).json({ data: { ok: true } }) },
    { authenticate: (req, res, next) => { req.userId = 'user-t046-ruta'; next(); } },
  ));
  probe.use(errorHandler);
  const server = await startTestServer(probe);
  try {
    return await requestJson(server.baseUrl, '/api/v1/agent/recommend', { body: { contexto } });
  } finally {
    await server.close();
  }
};

// ---------------------------------------------------------------------------
// 1. matchesAny: token exacto normalizado (patrón de `coincidePatron`).
// ---------------------------------------------------------------------------

test('TASK-046-1 matchesAny: evento nunca coincide con evento formal', () => {
  const prenda = { ocasion: 'evento formal' };
  assert.equal(model.matchesAny(prenda, ['evento'], ['ocasion']), false);
  assert.equal(model.matchesAny(prenda, ['evento formal'], ['ocasion']), true);

  assert.equal(model.matchesAny({ clima: 'frio' }, ['muy frio'], ['clima']), false);
  assert.equal(model.matchesAny({ clima: 'frio' }, ['frio'], ['clima']), true);
  assert.equal(model.matchesAny({ estilo: 'formal' }, ['semi formal'], ['estilo']), false);
  assert.equal(model.matchesAny({ estilo: 'formal' }, ['formal'], ['estilo']), true);
  assert.equal(model.matchesAny({ color: 'azul marino' }, ['azul'], ['color']), false);
  assert.equal(model.matchesAny(
    // columnas reales de contexto para color, incluido `color_dominante`.
    { color: 'gris', color_dominante: 'azul' }, ['azul'],
    ['color', 'color_id', 'colores', 'color_dominante'],
  ), true);

  assert.equal(model.matchesAny({}, ['cita'], ['ocasion']), null, 'sin dato = neutro');
  assert.equal(model.matchesAny(prenda, [], ['ocasion']), null, 'sin criterio = neutro');
});

test('TASK-046-1 matchesAny: alias documentados y normalización siguen vigentes', () => {
  assert.equal(model.matchesAny(
    { ocasion: 'diario' }, ['salida_casual'], ['ocasion'], model.aliasOcasion,
  ), true);
  assert.equal(model.matchesAny(
    { ocasion: 'deporte' }, ['diario'], ['ocasion'], model.aliasOcasion,
  ), true);
  assert.equal(model.matchesAny(
    { clima: 'lluvia' }, ['lluvioso'], ['clima'], model.aliasOcasion,
  ), true);
  assert.equal(model.matchesAny(
    { ocasion: 'universidad' }, ['diario'], ['ocasion'], model.aliasOcasion,
  ), false, 'universidad no se asimila a diario');
});

test('TASK-046-1 motor: una ocasión compuesta no se habilita con solo su primer token', async () => {
  const { factory } = estadoCon([]);
  const prenda = ficha('g-evento', USER, { ocasion: 'evento formal' });
  const tools = createTools({ jwt: JWT, userId: USER, clientFactory: factory });
  const rechazada = tools.evaluateCandidate(prenda, { ocasion: 'evento' });
  assert.equal(rechazada.elegible, false);
  assert.ok(rechazada.reglas.includes('ocasion'));
  assert.equal(tools.evaluateCandidate(prenda, { ocasion: 'evento formal' }).elegible, true);
});

// ---------------------------------------------------------------------------
// 2. Catálogo de ocasiones[] y estilos[] en el validador.
// ---------------------------------------------------------------------------

test('TASK-046-2 catálogo: seis ocasiones oficiales y tres estilos acordados', () => {
  assert.deepEqual([...CATALOGO_OCASIONES], [
    'universidad', 'trabajo', 'cita', 'fiesta', 'evento formal', 'salida casual',
  ]);
  assert.deepEqual([...CATALOGO_ESTILOS], ['casual', 'formal', 'deportivo']);

  const resultado = recommendSchema.parse({
    contexto: { ocasiones: [...CATALOGO_OCASIONES], estilos: [...CATALOGO_ESTILOS] },
  });
  assert.deepEqual(resultado.contexto.ocasiones, [...CATALOGO_OCASIONES]);
  assert.deepEqual(resultado.contexto.estilos, [...CATALOGO_ESTILOS]);

  const ausente = recommendSchema.parse({ contexto: {} });
  assert.deepEqual(ausente.contexto.ocasiones, [], 'ausencia neutra');
  assert.deepEqual(ausente.contexto.estilos, [], 'ausencia neutra');
  const vacio = recommendSchema.parse({ contexto: { ocasiones: [], estilos: [] } });
  assert.deepEqual(vacio.contexto.ocasiones, []);
  assert.deepEqual(vacio.contexto.estilos, []);
});

test('TASK-046-2 catálogo: caso y separador se normalizan al valor oficial', () => {
  assert.equal(recommendSchema.safeParse({
    contexto: { ocasiones: ['Evento Formal', 'salida_casual'] },
  }).success, true);
  assert.equal(recommendSchema.safeParse({
    contexto: { estilos: ['CASUAL'] },
  }).success, true);
});

test('TASK-046-2 catálogo: valor fuera de catálogo se rechaza con mensaje y ruta', () => {
  const casos = [
    [{ ocasiones: ['evento'] }, 'contexto.ocasiones', /Ocasión no reconocida/],
    [{ estilos: ['clasico'] }, 'contexto.estilos', /Estilo no reconocido/],
  ];
  for (const [contexto, ruta, patron] of casos) {
    const resultado = recommendSchema.safeParse({ contexto });
    assert.equal(resultado.success, false, JSON.stringify(contexto));
    const issue = resultado.error.issues.find((item) => item.path.join('.') === ruta);
    assert.ok(issue, `falta issue en ${ruta}`);
    assert.match(issue.message, patron);
    assert.ok(issue.message.includes('Usa '), 'el mensaje indica los valores válidos');
  }
});

test('TASK-046-2 ruta /recommend: ocasión fuera de catálogo responde 400 comprensible', async () => {
  const respuesta = await pruebaRuta({ ocasiones: ['evento'] });
  const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
  const detail = findDetail(assertValidationDetails(error), 'contexto.ocasiones');
  assert.ok(detail);
  assert.match(detail.message, /Ocasión no reconocida/);
});

// ---------------------------------------------------------------------------
// 3. prendaId debe pertenecer a prendasActuales cuando esa lista existe.
// ---------------------------------------------------------------------------

test('TASK-046-3 cambiar: prendaId fuera del conjunto original se rechaza; v1 intacto', () => {
  const fuera = recommendSchema.safeParse({
    contexto: { modo: 'cambiar', prendaId: 'p2', prendasActuales: ['p1', 'p3'] },
  });
  assert.equal(fuera.success, false);
  const issue = fuera.error.issues.find((item) => item.path.join('.') === 'contexto.prendaId');
  assert.ok(issue);
  assert.match(issue.message, /conjunto original/);

  assert.equal(recommendSchema.safeParse({
    contexto: { modo: 'cambiar', prendaId: 'p2', prendasActuales: ['p1', 'p2'] },
  }).success, true);
  assert.equal(recommendSchema.safeParse({
    contexto: { modo: 'cambiar', prendaId: 'p2' },
  }).success, true, 'cliente v1 sin prendasActuales');
  assert.equal(recommendSchema.safeParse({
    contexto: { modo: 'cambiar', prendaId: 'p2', prendasActuales: [] },
  }).success, true, 'lista vacía conserva el comportamiento v1');
});

test('TASK-046-3 ruta /recommend: adición disfrazada de cambio responde 400', async () => {
  const respuesta = await pruebaRuta({
    modo: 'cambiar', prendaId: 'p-nueva', prendasActuales: ['p1', 'p2'],
  });
  const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
  const detail = findDetail(assertValidationDetails(error), 'contexto.prendaId');
  assert.ok(detail);
  assert.match(detail.message, /conjunto original/);
});

// ---------------------------------------------------------------------------
// 4. ancla === prendaId en modo cambiar se rechaza explícitamente.
// ---------------------------------------------------------------------------

test('TASK-046-4 cambiar: ancla igual a prendaId se rechaza con 400 y mensaje claro', () => {
  const resultado = recommendSchema.safeParse({
    contexto: { modo: 'cambiar', ancla: 'p1', prendaId: 'p1', prendasActuales: ['p1', 'p2'] },
  });
  assert.equal(resultado.success, false);
  const issue = resultado.error.issues.find((item) => item.path.join('.') === 'contexto.ancla');
  assert.ok(issue);
  assert.match(issue.message, /anclada no se puede sustituir/);

  assert.equal(recommendSchema.safeParse({
    contexto: { modo: 'cambiar', ancla: 'p1', prendaId: 'p2', prendasActuales: ['p1', 'p2'] },
  }).success, true, 'cambiar otra prenda con ancla sigue siendo válido');
});

test('TASK-046-4 ruta /recommend: sustituir el ancla responde 400 comprensible', async () => {
  const respuesta = await pruebaRuta({
    modo: 'cambiar', ancla: 'p1', prendaId: 'p1', prendasActuales: ['p1', 'p2'],
  });
  const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
  const detail = findDetail(assertValidationDetails(error), 'contexto.ancla');
  assert.ok(detail);
  assert.match(detail.message, /anclada no se puede sustituir/);
});

// ---------------------------------------------------------------------------
// 5. Regresión RF-401..407 con el contexto corregido (fake sin Supabase/MCP).
// ---------------------------------------------------------------------------

const baseTres = () => [
  ficha('p1', USER, { categoria: 'superior' }),
  ficha('p2', USER, { categoria: 'inferior' }),
  ficha('p3', USER, { categoria: 'calzado' }),
];

test('TASK-046-5 RF-401: solo inventario propio y elegible; nunca piezas ajenas o inactivas', async () => {
  const { factory } = estadoCon([
    ...baseTres(),
    ficha('ajena', OTRO, { categoria: 'superior', nombre_etiqueta: 'Ajena' }),
    ficha('lavanderia', USER, { categoria: 'superior', disponible: false, estado: 'lavandería' }),
    ficha('acc-inactiva', USER, { categoria: 'accesorio', subcategoria: 'reloj', activa: false }),
    ficha('acc-propia', USER, { categoria: 'accesorio', subcategoria: 'collar' }),
  ]);
  const resultado = await recomendar(factory, { incluirAccesorios: true, maxAccesorios: 2 });
  const ids = idsDe(resultado);
  assert.ok(ids.includes('p1'));
  assert.ok(ids.includes('acc-propia'));
  assert.equal(ids.includes('ajena'), false, 'aislamiento por JWT');
  assert.equal(ids.includes('lavanderia'), false, 'disponibilidad');
  assert.equal(ids.includes('acc-inactiva'), false, 'solo activas');
});

test('TASK-046-5 RF-402: token exacto y color_dominante real en las reglas duras', async () => {
  const { factory } = estadoCon([
    ...baseTres(),
    ficha('acc-azul', USER, { categoria: 'accesorio', subcategoria: 'collar' }),
    ficha('acc-marino', USER, { categoria: 'accesorio', subcategoria: 'pulsera', color: 'azul marino' }),
    ficha('acc-dominante', USER, { categoria: 'accesorio', subcategoria: 'reloj', color: 'gris', color_dominante: 'azul' }),
  ]);
  const resultado = await recomendar(factory, {
    incluirAccesorios: true, maxAccesorios: 3, color: 'azul',
  });
  const ids = idsDe(resultado);
  assert.ok(ids.includes('acc-azul'));
  assert.ok(ids.includes('acc-dominante'), 'color_dominante participa en la regla');
  assert.equal(ids.includes('acc-marino'), false, 'azul no coincide con azul marino');
});

test('TASK-046-5 RF-403: accesorios y cartera son interruptores independientes', async () => {
  const { factory } = estadoCon([
    ...baseTres(),
    ficha('acc-propio', USER, { categoria: 'accesorio', subcategoria: 'collar' }),
    ficha('car-propia', USER, { categoria: 'cartera', subcategoria: 'crossbody' }),
  ]);
  const soloAccesorio = idsDe(await recomendar(factory, {
    incluirAccesorios: true, incluirCartera: false,
  }));
  assert.equal(soloAccesorio.includes('acc-propio'), true);
  assert.equal(soloAccesorio.includes('car-propia'), false);

  const soloCartera = idsDe(await recomendar(factory, {
    incluirAccesorios: false, incluirCartera: true,
  }));
  assert.equal(soloCartera.includes('acc-propio'), false);
  assert.equal(soloCartera.includes('car-propia'), true);
});

test('TASK-046-5 RF-404: tope de accesorios sin duplicar rol ni saturar', async () => {
  const { factory } = estadoCon([
    ...baseTres(),
    ficha('acc-collar', USER, { categoria: 'accesorio', subcategoria: 'collar' }),
    ficha('acc-pulsera', USER, { categoria: 'accesorio', subcategoria: 'pulsera' }),
    ficha('acc-reloj', USER, { categoria: 'accesorio', subcategoria: 'reloj' }),
    ficha('acc-aretes', USER, { categoria: 'accesorio', subcategoria: 'aretes' }),
  ]);
  const resultado = await recomendar(factory, { incluirAccesorios: true, maxAccesorios: 2 });
  assert.ok(resultado.propuestas.length > 0);
  for (const propuesta of resultado.propuestas) {
    const accesorios = propuesta.propuestaIds.filter((id) => id.startsWith('acc-'));
    assert.equal(accesorios.length, 2, 'respeta el tope');
    assert.equal(new Set(accesorios).size, accesorios.length, 'sin duplicados');
  }
});

test('TASK-046-5 RF-405: cambiar sustituye un solo ID y conserva ancla y conjunto', async () => {
  const { factory } = estadoCon([
    ...baseTres(),
    ficha('p2-alt', USER, { categoria: 'inferior', nombre_etiqueta: 'Otro inferior' }),
    ficha('p-extra', USER, { categoria: 'superior', nombre_etiqueta: 'Extra' }),
    ficha('acc-1', USER, { categoria: 'accesorio', subcategoria: 'collar' }),
    ficha('acc-2', USER, { categoria: 'accesorio', subcategoria: 'pulsera' }),
  ]);
  const resultado = await recomendar(factory, {
    modo: 'cambiar',
    ancla: 'p1',
    prendaId: 'p2',
    prendasActuales: ['p1', 'p2', 'p3', 'acc-1'],
    // RF-405 aísla la sustitución: el conjunto original ya trae su accesorio y
    // no se pide completar complementos automáticos (contrato v2 TASK-042).
    incluirAccesorios: false,
    maxAccesorios: 2,
  });
  assert.ok(resultado.propuestas.length > 0);
  for (const propuesta of resultado.propuestas) {
    assert.ok(propuesta.propuestaIds.includes('p1'), 'ancla inmutable');
    assert.ok(propuesta.propuestaIds.includes('p3'));
    assert.ok(propuesta.propuestaIds.includes('acc-1'), 'otro accesorio se conserva');
    assert.ok(propuesta.propuestaIds.includes('p2-alt'), 'solo se ofrece el mismo rol');
    assert.equal(propuesta.propuestaIds.includes('p2'), false);
    assert.equal(propuesta.propuestaIds.includes('p-extra'), false, 'no se convierte en adición');
    assert.equal(propuesta.propuestaIds.includes('acc-2'), false, 'no se añade accesorio nuevo');
  }
});

test('TASK-046-5 RF-406: sin accesorios compatibles hay aviso honesto y propuesta base', async () => {
  const { factory } = estadoCon([
    ...baseTres(),
    ficha('acc-rojo', USER, { categoria: 'accesorio', subcategoria: 'collar', color: 'rojo' }),
  ]);
  const resultado = await recomendar(factory, {
    incluirAccesorios: true, maxAccesorios: 2, color: 'azul',
  });
  assert.ok(resultado.propuestas.length > 0, 'el conjunto base sigue disponible');
  assert.ok(!idsDe(resultado).includes('acc-rojo'));
  assert.match(resultado.explicacion, /No encontramos accesorios activos y disponibles/);
});

test('TASK-046-5 RF-407: editar el color en la misma ficha cambia la recomendación siguiente', async () => {
  const { state, factory } = estadoCon([
    ...baseTres(),
    ficha('acc-unico', USER, { categoria: 'accesorio', subcategoria: 'collar', color: 'rojo' }),
  ]);
  const contexto = { incluirAccesorios: true, maxAccesorios: 2, color: 'azul' };
  const antes = idsDe(await recomendar(factory, contexto));
  assert.equal(antes.includes('acc-unico'), false);

  // Simula el UPDATE por ID que hace el guardarropa: no se inserta otra ficha.
  const fila = state.tables.garments.find((prenda) => prenda.id === 'acc-unico');
  fila.color = 'azul';

  const despues = idsDe(await recomendar(factory, contexto));
  assert.ok(despues.includes('acc-unico'), 'la próxima recomendación usa el color editado');
  assert.equal(state.tables.garments.filter((prenda) => prenda.id === 'acc-unico').length, 1,
    'no se duplica la ficha');
});

// ---------------------------------------------------------------------------
// 6. `activa === true` como regla dura para TODAS las prendas.
// ---------------------------------------------------------------------------

test('TASK-046-6 activa: principal y complemento dados de baja no son elegibles', () => {
  const { factory } = estadoCon([]);
  const tools = createTools({ jwt: JWT, userId: USER, clientFactory: factory });

  const principalBaja = ficha('p-baja', USER, { activa: false });
  const accesorioBajo = ficha('acc-bajo', USER, {
    categoria: 'accesorio', subcategoria: 'collar', activa: false,
  });
  const sinCampo = ficha('sin-activa');
  delete sinCampo.activa; // strict `=== true`: un dato ausente no se asume activo

  for (const prenda of [principalBaja, accesorioBajo, sinCampo]) {
    const evaluacion = tools.evaluateCandidate(prenda, {});
    assert.equal(evaluacion.elegible, false, prenda.id);
    assert.ok(evaluacion.reglas.includes('activa'), prenda.id);
  }
  assert.equal(tools.evaluateCandidate(ficha('p-activa'), {}).elegible, true,
    'una prenda activa y disponible sigue siendo elegible');
});

test('TASK-046-6 activa: el agente no propone bajas ni las arrastra desde el conjunto original', async () => {
  const { factory } = estadoCon([
    ...baseTres(),
    ficha('p2-alt', USER, { categoria: 'inferior' }),
    ficha('p-baja', USER, { categoria: 'superior', activa: false }),
    ficha('acc-bajo', USER, { categoria: 'accesorio', subcategoria: 'collar', activa: false }),
    ficha('acc-vivo', USER, { categoria: 'accesorio', subcategoria: 'pulsera' }),
  ]);
  const tools = createTools({ jwt: JWT, userId: USER, clientFactory: factory });
  const inventario = await tools.getInventory();
  assert.deepEqual(inventario.map((prenda) => prenda.id).sort(), [
    'acc-vivo', 'p1', 'p2', 'p2-alt', 'p3',
  ], 'el pozo ya viene sin bajas');

  const resultado = await recomendar(factory, { incluirAccesorios: true, maxAccesorios: 2 });
  assert.ok(resultado.propuestas.length > 0);
  const ids = idsDe(resultado);
  assert.equal(ids.includes('p-baja'), false, 'principal dada de baja');
  assert.equal(ids.includes('acc-bajo'), false, 'complemento dado de baja');
  assert.ok(ids.includes('acc-vivo'), 'el complemento activo sí se ofrece');

  const cambio = await recomendar(factory, {
    modo: 'cambiar',
    prendaId: 'p2',
    prendasActuales: ['p1', 'p2', 'p3'],
    incluirAccesorios: false,
  });
  assert.ok(cambio.propuestas.length > 0);
  for (const propuesta of cambio.propuestas) {
    assert.equal(propuesta.propuestaIds.includes('acc-bajo'), false,
      'una baja del conjunto original no se reintroduce como fija');
  }
});
