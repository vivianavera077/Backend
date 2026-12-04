require('./support/env');
// Varias recomendaciones por prueba: se amplían los topes antes de importar rutas.
process.env.AGENT_RATE_RECOMMEND = '50';
process.env.AGENT_RATE_FEEDBACK = '50';
process.env.AGENT_RATE_WINDOW_MINUTES = '1';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { recommendSchema } = require('../src/validators/agent.validator');
const { createTools, contextFields, CATEGORY_LABELS } = require('../src/agent/tools');
const { createOrchestrator, buildCriterios } = require('../src/agent/orchestrator');
const model = require('../src/agent/preferences.model');
const { createAgentController } = require('../src/controllers/agent.controller');
const { createAgentRoutes } = require('../src/routes/agent.routes');
const errorHandler = require('../src/middlewares/errorHandler');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, assertValidationDetails, findDetail } = require('./support/contract');

const USER_A = 'user-a';
const USER_B = 'user-b';
const TOKEN_A = 'jwt-A';
const TOKEN_B = 'jwt-B';
const PRINCIPALES = ['u1', 'u2', 'u3'];

const principal = (id, categoria, extra = {}) => garment(id, USER_A, {
  categoria,
  nombre_etiqueta: `Prenda ${id}`,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'templado',
  ...extra,
});

const accesorio = (id, userId, extra = {}) => garment(id, userId, {
  categoria: 'accesorios',
  nombre_etiqueta: `Accesorio ${id}`,
  activa: true,
  color: 'azul',
  estilo: 'casual',
  ocasion: 'diario',
  clima: 'templado',
  ...extra,
});

const cartera = (id, userId, extra = {}) => accesorio(id, userId, {
  categoria: 'carteras',
  nombre_etiqueta: `Cartera ${id}`,
  color: 'negro',
  ...extra,
});

const estadoBase = (extras = []) => {
  const state = makeState();
  state.tokens[TOKEN_A] = USER_A;
  state.tokens[TOKEN_B] = USER_B;
  state.tables.garments.push(
    principal('u1', 'superior'),
    principal('u2', 'inferior'),
    principal('u4', 'inferior', { color: 'gris' }),
    principal('u3', 'calzado', { color: 'azul' }),
    ...extras,
  );
  return { state, factory: createFakeClientFactory(state) };
};

const recomendar = (factory, contexto, { userId = USER_A, jwt = TOKEN_A } = {}) =>
  createOrchestrator({
    tools: createTools({ jwt, userId, clientFactory: factory }),
  }).recommend({ jwt, userId, contexto });

const idsDe = (resultado) => [...new Set(resultado.propuestas.flatMap((p) => p.propuestaIds))];
const principalesDe = (resultado) => idsDe(resultado).filter((id) => PRINCIPALES.includes(id)).sort();

// ---------------------------------------------------------------------------
// Contrato v1 y compatibilidad
// ---------------------------------------------------------------------------

test('contrato v1: los 3 campos se conservan, defaults conservadores y tipos estrictos', () => {
  const nuevo = recommendSchema.parse({
    contexto: { incluirAccesorios: true, incluirCartera: true, tipoCartera: 'crossbody' },
  });
  assert.equal(nuevo.contexto.incluirAccesorios, true);
  assert.equal(nuevo.contexto.incluirCartera, true);
  assert.equal(nuevo.contexto.tipoCartera, 'crossbody');

  const anterior = recommendSchema.parse({ contexto: { ocasion: 'diario' } });
  assert.equal(anterior.contexto.incluirAccesorios, false);
  assert.equal(anterior.contexto.incluirCartera, false);
  assert.equal(anterior.contexto.tipoCartera, null);

  assert.equal(recommendSchema.safeParse({ contexto: { tipoCartera: null } }).success, true);
  for (const contexto of [
    { incluirAccesorios: 'true' },
    { incluirCartera: 1 },
    { tipoCartera: 42 },
    { incluirAccesorios: 'si', userId: USER_B },
  ]) {
    assert.equal(recommendSchema.safeParse({ contexto }).success, false, JSON.stringify(contexto));
  }
  // ownerForbidden y modo siguen intactos.
  assert.equal(recommendSchema.safeParse({ contexto: {}, userId: USER_B }).success, false);
  assert.equal(recommendSchema.safeParse({ contexto: { modo: 'cambiar' } }).success, false);
  // Zod no es estricto: se descarta lo desconocido, pero no se pierden los campos nuevos.
  const extra = recommendSchema.parse({ contexto: { incluirAccesorios: true, ajeno: 'x' } });
  assert.equal(extra.contexto.incluirAccesorios, true);
  assert.equal(extra.contexto.ajeno, undefined);
});

test('buildCriterios incluye las compuertas sin convertirlas en campos de match', () => {
  const criterios = buildCriterios({
    incluirAccesorios: true, incluirCartera: false, tipoCartera: '  crossbody  ',
  });
  assert.equal(criterios.incluirAccesorios, true);
  assert.equal(criterios.incluirCartera, false);
  assert.equal(criterios.tipoCartera, 'crossbody');
  const porDefecto = buildCriterios();
  assert.equal(porDefecto.incluirAccesorios, false);
  assert.equal(porDefecto.incluirCartera, false);
  assert.equal(porDefecto.tipoCartera, null);
  // No son columnas de prenda ni restricciones duras nuevas.
  for (const campo of ['incluirAccesorios', 'incluirCartera', 'tipoCartera', 'formalidad', 'metal', 'tono']) {
    assert.equal(Object.prototype.hasOwnProperty.call(contextFields, campo), false, campo);
    assert.equal(Object.prototype.hasOwnProperty.call(criterios, campo) && ['formalidad', 'metal', 'tono'].includes(campo), false);
  }
  assert.ok(contextFields.color.includes('color_dominante'));
});

test('ruta /recommend devuelve 400 con el campo señalado si la compuerta no es booleana', async () => {
  const ok = (req, res) => res.status(200).json({ data: { ok: true } });
  const probe = express();
  probe.use(express.json());
  probe.use('/api/v1/agent', createAgentRoutes({ recommend: ok }, {
    authenticate: (req, res, next) => { req.userId = USER_A; next(); },
  }));
  probe.use(errorHandler);
  const server = await startTestServer(probe);
  try {
    const respuesta = await requestJson(server.baseUrl, '/api/v1/agent/recommend', {
      body: { contexto: { incluirAccesorios: 'si' } },
    });
    const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
    assert.ok(findDetail(assertValidationDetails(error), 'contexto.incluirAccesorios'));
  } finally {
    await server.close();
  }
});

// ---------------------------------------------------------------------------
// RF-401 — inventario real, activo y disponible
// ---------------------------------------------------------------------------

test('RF-401: solo entran complementos reales, activos y disponibles del JWT', async () => {
  const { factory, state } = estadoBase([
    accesorio('acc-ok', USER_A),
    accesorio('acc-inactiva', USER_A, { activa: false }),
    accesorio('acc-lavanderia', USER_A, { disponible: false, estado: 'lavandería' }),
    accesorio('b-acc', USER_B),
  ]);
  const resultado = await recomendar(factory, { incluirAccesorios: true });
  const ids = idsDe(resultado);
  assert.ok(resultado.propuestas.length > 0);
  assert.ok(ids.includes('acc-ok'));
  assert.equal(ids.includes('acc-inactiva'), false);
  assert.equal(ids.includes('acc-lavanderia'), false);
  assert.equal(ids.includes('b-acc'), false);
  assert.equal(resultado.trazabilidad.complementos.accesorios, 1);
  const reales = new Set(state.tables.garments.filter((g) => g.user_id === USER_A).map((g) => String(g.id)));
  for (const id of ids) assert.ok(reales.has(id), `ID ajeno o inventado: ${id}`);
  for (const propuesta of resultado.propuestas) {
    assert.equal(propuesta.propuestaIds.filter((id) => id === 'acc-ok').length, 1);
  }
});

// ---------------------------------------------------------------------------
// RF-402 — reglas duras sobre el complemento
// ---------------------------------------------------------------------------

test('RF-402: color (incluido color_dominante), clima, estilo y ocasión se aplican al complemento', async () => {
  const conRojo = estadoBase([
    accesorio('acc-azul', USER_A, { color: 'azul' }),
    accesorio('acc-rojo', USER_A, { color: 'rojo' }),
  ]);
  const resultado = await recomendar(conRojo.factory, {
    incluirAccesorios: true, color: 'azul', clima: 'templado', estilo: 'casual', ocasion: 'diario',
  });
  const ids = idsDe(resultado);
  assert.ok(ids.includes('acc-azul'));
  assert.equal(ids.includes('acc-rojo'), false, 'un color distinto no cumple la regla dura');

  const soloDominante = estadoBase([
    accesorio('acc-dominante', USER_A, { color: 'gris', color_dominante: 'azul' }),
  ]);
  const conDominante = await recomendar(soloDominante.factory, { incluirAccesorios: true, color: 'azul' });
  assert.ok(idsDe(conDominante).includes('acc-dominante'), 'color_dominante es metadato real');

  const tools = createTools({
    jwt: TOKEN_A, userId: USER_A, clientFactory: conRojo.factory,
  });
  const evaluacion = tools.evaluateCandidate(accesorio('acc-diario', USER_A), { ocasion: 'formal' });
  assert.equal(evaluacion.elegible, false, 'formalidad derivada de ocasion, sin columna nueva');
  assert.ok(evaluacion.reglas.includes('ocasion'));
  assert.equal(Object.prototype.hasOwnProperty.call(contextFields, 'formalidad'), false);
});

// ---------------------------------------------------------------------------
// RF-403 — interruptores independientes y tipoCartera
// ---------------------------------------------------------------------------

test('RF-403: los interruptores son independientes; tipoCartera filtra solo cartera activa', async () => {
  const { factory } = estadoBase([
    accesorio('acc-1', USER_A),
    cartera('car-cross', USER_A, { subcategoria: 'crossbody' }),
    cartera('car-tote', USER_A, { subcategoria: 'tote' }),
  ]);

  const soloAccesorio = await recomendar(factory, { incluirAccesorios: true, incluirCartera: false });
  const idsA = idsDe(soloAccesorio);
  assert.ok(idsA.includes('acc-1'));
  assert.equal(idsA.some((id) => id.startsWith('car-')), false);
  assert.equal(soloAccesorio.trazabilidad.complementos.carteras, 0);

  const soloCartera = await recomendar(factory, { incluirAccesorios: false, incluirCartera: true });
  const idsC = idsDe(soloCartera);
  assert.equal(idsC.includes('acc-1'), false);
  assert.equal(idsC.filter((id) => id.startsWith('car-')).length, 1);
  assert.equal(soloCartera.trazabilidad.complementos.accesorios, 0);

  const sinComplementos = await recomendar(factory, { incluirAccesorios: false, incluirCartera: false });
  assert.equal(idsDe(sinComplementos).some((id) => id === 'acc-1' || id.startsWith('car-')), false);

  const filtrada = await recomendar(factory, { incluirCartera: true, tipoCartera: 'crossbody' });
  const idsF = idsDe(filtrada);
  assert.ok(idsF.includes('car-cross'));
  assert.equal(idsF.includes('car-tote'), false);

  const ignorada = await recomendar(factory, {
    incluirAccesorios: true, incluirCartera: false, tipoCartera: 'crossbody',
  });
  const idsI = idsDe(ignorada);
  assert.equal(idsI.some((id) => id.startsWith('car-')), false, 'tipoCartera no rehabilita la cartera');
  assert.ok(idsI.includes('acc-1'), 'tipoCartera no restringe accesorios');

  const ambas = await recomendar(factory, {
    incluirAccesorios: true, incluirCartera: true, tipoCartera: 'crossbody',
  });
  const idsAmbas = idsDe(ambas);
  assert.ok(idsAmbas.includes('acc-1'));
  assert.ok(idsAmbas.includes('car-cross'));
});

// ---------------------------------------------------------------------------
// RF-404 — tope, roles y prendas principales
// ---------------------------------------------------------------------------

test('RF-404: máximo 1 accesorio + 1 cartera por propuesta, sin duplicar rol', async () => {
  const { factory } = estadoBase([
    accesorio('acc-1', USER_A),
    accesorio('acc-2', USER_A),
    cartera('car-1', USER_A),
    cartera('car-2', USER_A),
  ]);
  const base = await recomendar(factory, {});
  const conComplementos = await recomendar(factory, { incluirAccesorios: true, incluirCartera: true });
  assert.ok(conComplementos.propuestas.length > 0);
  assert.deepEqual(principalesDe(conComplementos), principalesDe(base), 'las principales no cambian');
  for (const propuesta of conComplementos.propuestas) {
    assert.equal(propuesta.propuestaIds.filter((id) => id.startsWith('acc-')).length, 1);
    assert.equal(propuesta.propuestaIds.filter((id) => id.startsWith('car-')).length, 1);
    assert.equal(new Set(propuesta.propuestaIds).size, propuesta.propuestaIds.length);
  }
  assert.equal(conComplementos.trazabilidad.complementos.accesorios, 1);
  assert.equal(conComplementos.trazabilidad.complementos.carteras, 1);
});

test('RF-404: elecciones manuales se conservan y no generan un accesorio automático duplicado', async () => {
  const { factory } = estadoBase([
    accesorio('acc-1', USER_A),
    accesorio('acc-2', USER_A),
  ]);
  const contexto = {
    modo: 'cambiar', prendaId: 'u2', prendasActuales: ['u1', 'u2', 'u3', 'acc-1'],
    incluirAccesorios: true,
  };
  const resultado = await recomendar(factory, contexto);
  assert.ok(resultado.propuestas.length > 0);
  for (const propuesta of resultado.propuestas) {
    assert.ok(propuesta.propuestaIds.includes('acc-1'), 'la elección manual permanece');
    assert.equal(propuesta.propuestaIds.includes('acc-2'), false, 'no se añade otro accesorio');
    assert.ok(propuesta.propuestaIds.includes('u1'));
    assert.ok(propuesta.propuestaIds.includes('u4'), 'solo se sustituye u2');
    assert.equal(propuesta.propuestaIds.includes('u2'), false);
  }
  assert.equal(resultado.trazabilidad.complementos.accesorios, 0);

  const sinSwitch = await recomendar(factory, {
    modo: 'cambiar', prendaId: 'u2', prendasActuales: ['u1', 'u2', 'u3', 'acc-1'],
  });
  assert.deepEqual(principalesDe(resultado), principalesDe(sinSwitch), 'las principales son idénticas');
});

test('RF-404: se puede sustituir un complemento sin tocar el resto del conjunto', async () => {
  const { factory } = estadoBase([
    accesorio('acc-1', USER_A),
    accesorio('acc-2', USER_A),
  ]);
  const resultado = await recomendar(factory, {
    modo: 'cambiar',
    prendaId: 'acc-1',
    prendasActuales: ['u1', 'u2', 'u3', 'acc-1'],
    incluirAccesorios: true,
  });
  assert.ok(resultado.propuestas.length > 0);
  for (const propuesta of resultado.propuestas) {
    assert.ok(propuesta.propuestaIds.includes('acc-2'));
    assert.equal(propuesta.propuestaIds.includes('acc-1'), false);
    assert.ok(propuesta.propuestaIds.includes('u1'));
    assert.ok(propuesta.propuestaIds.includes('u2'));
  }
});

// ---------------------------------------------------------------------------
// Explicación, aislamiento por JWT y regresión HTTP
// ---------------------------------------------------------------------------

test('razones y explicación: ≤3, verificables, sin IDs/códigos; aviso honesto sin coincidencia', async () => {
  const { factory } = estadoBase([
    accesorio('acc-1', USER_A, { color: 'azul', estilo: 'casual' }),
  ]);
  const resultado = await recomendar(factory, {
    color: 'azul', estilo: 'casual', incluirAccesorios: true,
  });
  assert.ok(resultado.propuestas.length > 0);
  for (const propuesta of resultado.propuestas) {
    assert.ok(propuesta.razones.length <= model.MAX_RAZONES);
    assert.equal(new Set(propuesta.razones).size, propuesta.razones.length);
    for (const razon of propuesta.razones) {
      assert.ok(razon.length <= 60, razon);
      assert.equal(/\bacc-|\bcar-|\bdec-|\bu[0-9]\b/i.test(razon), false, razon);
    }
    assert.ok(propuesta.explicacion.includes('No se han inventado prendas'));
  }

  const sinCoincidencia = await recomendar(factory, {
    incluirAccesorios: true, incluirCartera: true, color: 'rosa',
  });
  assert.match(sinCoincidencia.explicacion, /No encontramos accesorios activos y disponibles/);
  assert.match(sinCoincidencia.explicacion, /No encontramos carteras activas y disponibles/);
  assert.equal(sinCoincidencia.explicacion.includes('acc-1'), false);
});

test('A/B sobre Express: el JWT propio ve su accesorio; el ajeno nunca lo ve', async () => {
  const { state, factory } = estadoBase([
    accesorio('acc-propia', USER_A),
    accesorio('b-ajena', USER_B),
  ]);
  const controller = createAgentController({
    configured: () => true,
    toolsForRequest: ({ jwt, userId }) => createTools({ jwt, userId, clientFactory: factory }),
  });
  const authenticate = (req, res, next) => {
    const userId = req.headers['x-test-user'];
    if (!userId) return res.status(401).json({ error: { code: 'TOKEN_MISSING', message: 'sin token' } });
    req.userId = userId;
    return next();
  };
  const probe = express();
  probe.use(express.json());
  probe.use('/api/v1/agent', createAgentRoutes(controller, { authenticate }));
  probe.use(errorHandler);
  const server = await startTestServer(probe);
  try {
    const comoA = await requestJson(server.baseUrl, '/api/v1/agent/recommend', {
      body: { contexto: { incluirAccesorios: true } },
      headers: { authorization: `Bearer ${TOKEN_A}`, 'x-test-user': USER_A },
    });
    assert.equal(comoA.status, 200);
    const idsA = [...new Set(comoA.body.data.propuestas.flatMap((p) => p.propuestaIds))];
    assert.ok(idsA.includes('acc-propia'));
    assert.equal(idsA.includes('b-ajena'), false);

    const comoB = await requestJson(server.baseUrl, '/api/v1/agent/recommend', {
      body: { contexto: { incluirAccesorios: true } },
      headers: { authorization: `Bearer ${TOKEN_B}`, 'x-test-user': USER_B },
    });
    assert.equal(comoB.status, 200);
    const idsB = [...new Set(comoB.body.data.propuestas.flatMap((p) => p.propuestaIds))];
    assert.equal(idsB.includes('acc-propia'), false);
    assert.deepEqual(idsB, [], 'B no tiene prendas principales: sin propuestas');
    assert.equal(state.tables.garments.some((g) => g.id === 'b-ajena'), true, 'datos reales intactos');
  } finally {
    await server.close();
  }
});

test('regresión: cliente sin campos nuevos no añade complementos y mantiene el resultado', async () => {
  const { factory } = estadoBase([
    accesorio('acc-1', USER_A),
    cartera('car-1', USER_A),
  ]);
  const anterior = await recomendar(factory, { ocasion: 'diario' });
  const explicito = await recomendar(factory, {
    ocasion: 'diario', incluirAccesorios: false, incluirCartera: false, tipoCartera: null,
  });
  assert.deepEqual(idsDe(anterior), idsDe(explicito));
  assert.deepEqual(principalesDe(anterior), PRINCIPALES.slice().sort());
  assert.equal(idsDe(anterior).some((id) => id.startsWith('acc-') || id.startsWith('car-')), false);
  assert.equal(anterior.trazabilidad.complementos.accesorios, 0);
  assert.equal(anterior.trazabilidad.complementos.carteras, 0);
});

// ---------------------------------------------------------------------------
// TASK-035 Fase 2 — pendientes 11/12 y RF-407 (sin SQL ni Supabase real)
// ---------------------------------------------------------------------------

test('TASK-035 p11: la bitácora registra las compuertas que ya distinguen al decisionId', async () => {
  const { state, factory } = estadoBase([accesorio('acc-1', USER_A)]);
  const contexto = { incluirAccesorios: true, incluirCartera: true, tipoCartera: 'crossbody' };

  await recomendar(factory, contexto);
  assert.equal(state.tables.agent_decision_log.length, 1);
  const primero = state.tables.agent_decision_log[0].criterios;
  assert.equal(primero.incluirAccesorios, 'true');
  assert.equal(primero.incluirCartera, 'true');
  assert.equal(primero.tipoCartera, 'crossbody');
  assert.equal(primero.modo, 'completo', 'los campos previos se conservan');

  // Entrada idéntica: upsert por (user_id, decision_id), sin fila duplicada.
  await recomendar(factory, contexto);
  assert.equal(state.tables.agent_decision_log.length, 1);

  // Cambiar una compuerta produce otra decisión y queda trazado; ausencia = false/null.
  await recomendar(factory, { incluirAccesorios: false, incluirCartera: true });
  assert.equal(state.tables.agent_decision_log.length, 2);
  const segundo = state.tables.agent_decision_log[1].criterios;
  assert.equal(segundo.incluirAccesorios, 'false');
  assert.equal(segundo.incluirCartera, 'true');
  assert.equal(Object.prototype.hasOwnProperty.call(segundo, 'tipoCartera'), false);

  // Cliente anterior (sin campos nuevos): defaults conservadores también trazados.
  await recomendar(factory, {});
  const anterior = state.tables.agent_decision_log[2].criterios;
  assert.equal(anterior.incluirAccesorios, 'false');
  assert.equal(anterior.incluirCartera, 'false');
  assert.equal(Object.prototype.hasOwnProperty.call(anterior, 'tipoCartera'), false);

  // Reglas duras, dueño del JWT y contrato v1 intactos.
  assert.ok(contextFields.color.includes('color_dominante'));
  assert.equal(Object.prototype.hasOwnProperty.call(contextFields, 'incluirAccesorios'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(contextFields, 'incluirCartera'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(contextFields, 'tipoCartera'), false);
  assert.equal(recommendSchema.safeParse({ contexto: {}, userId: USER_B }).success, false);
  assert.equal(recommendSchema.safeParse({ contexto: { incluirAccesorios: 'si' } }).success, false);
});

test('TASK-035 p12: etiqueta canónica de cartera y fallback legible para valores desconocidos', () => {
  assert.equal(CATEGORY_LABELS.cartera, 'Cartera');
  const { composeProposal } = createTools({
    jwt: TOKEN_A, userId: USER_A, clientFactory: () => ({}),
  });
  const resultado = composeProposal([
    { prenda: { id: 'car-ej', categoria: 'cartera', nombre: 'FANTASMA', tipo: 'FANTASMA' } },
    { prenda: { id: 'sombrero-ej', categoria: 'sombrero-ejemplo' } },
  ], { inventarioIds: ['car-ej', 'sombrero-ej'] });
  assert.match(resultado.explicacion, /Cartera/, 'etiqueta canónica del valor real');
  assert.match(resultado.explicacion, /Sombrero ejemplo/, 'fallback intacto para valor desconocido');
  assert.equal(resultado.explicacion.includes('FANTASMA'), false, 'nunca usa nombre/tipo inexistentes');
});

test('TASK-035 RF-407: editar color_dominante de una ficha existente cambia la próxima recomendación sin duplicarla ni crear reglas', async () => {
  const { state, factory } = estadoBase([
    accesorio('acc-color', USER_A, { color: 'gris', color_dominante: 'azul' }),
  ]);
  const antes = await recomendar(factory, { incluirAccesorios: true, color: 'azul' });
  assert.ok(idsDe(antes).includes('acc-color'), 'color_dominante ya participa hoy');

  // UPDATE de la MISMA ficha (sin INSERT), según el contrato de la Fase 2.
  const ficha = state.tables.garments.find((g) => g.id === 'acc-color');
  ficha.color_dominante = 'rojo';
  assert.equal(state.tables.garments.filter((g) => g.id === 'acc-color').length, 1);

  const despues = await recomendar(factory, { incluirAccesorios: true, color: 'azul' });
  assert.equal(idsDe(despues).includes('acc-color'), false, 'el color editado deja de cumplir');
  assert.ok(contextFields.color.includes('color_dominante'), 'misma columna real, sin regla nueva');

  const herramientas = createTools({ jwt: TOKEN_A, userId: USER_A, clientFactory: factory });
  const evaluacion = herramientas.evaluateCandidate(ficha, { color: 'azul' });
  assert.equal(evaluacion.elegible, false);
  assert.equal(evaluacion.reglas.filter((regla) => regla === 'color').length, 1);
  assert.equal(evaluacion.reglas.some((regla) => /edit|duplicad|cambio/i.test(regla)), false);

  const decisiones = state.tables.agent_decision_log.length;
  await recomendar(factory, { incluirAccesorios: true, color: 'azul' });
  assert.equal(state.tables.agent_decision_log.length, decisiones, 'misma entrada no duplica la bitácora');
});
