'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { createTools } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const { createAgentController } = require('../src/controllers/agent.controller');
const { createAgentRoutes } = require('../src/routes/agent.routes');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');
const { startTestServer, requestJson } = require('./support/server');

const USER_A = 'user-a';
const USER_B = 'user-b';
const JWT_A = 'jwt-A';
const JWT_B = 'jwt-B';
const PROHIBIDO_LOG = /tono|claro|moreno|oscuro|jwt|foto|camara|selfie|marca|compr/i;

const estado = (opciones = {}) => {
  const state = makeState();
  state.tokens[JWT_A] = USER_A;
  state.tokens[JWT_B] = USER_B;
  state.tables.profiles = [{
    user_id: USER_A,
    tono_piel: opciones.tonoA === undefined ? 'claro' : opciones.tonoA,
  }];
  if (opciones.tonoB !== undefined && opciones.tonoB !== null) {
    state.tables.profiles.push({ user_id: USER_B, tono_piel: opciones.tonoB });
  }
  const ficha = (id, userId, extra = {}) => garment(id, userId, {
    nombre_etiqueta: `Prenda ${id}`,
    ocasion: 'universidad', clima: 'templado', estilo: 'deportivo',
    color: 'blanco', ...extra,
  });
  state.tables.garments.push(
    ficha('u1', USER_A, { categoria: 'superior' }),
    ficha('u2', USER_A, { categoria: 'inferior' }),
    ficha('u2-alt', USER_A, { categoria: 'inferior' }),
    ficha('u3', USER_A, { categoria: 'calzado' }),
    ficha('b1', USER_B, { categoria: 'superior' }),
    ficha('b2', USER_B, { categoria: 'inferior' }),
    ficha('b3', USER_B, { categoria: 'calzado' }),
  );
  return { state, factory: createFakeClientFactory(state) };
};

const recomendar = (factory, contexto, { userId = USER_A, jwt = JWT_A } = {}) =>
  createOrchestrator({ tools: createTools({ jwt, userId, clientFactory: factory }) })
    .recommend({ jwt, userId, contexto });

const idsDe = (resultado) => [...new Set(resultado.propuestas.flatMap((p) => p.propuestaIds))];

/** Envuelve el factory para registrar qué tablas consulta el agente. */
const conRegistroTablas = (factory) => {
  const tablas = [];
  const envuelto = (jwt) => {
    const cliente = factory(jwt);
    return { from(tabla) { tablas.push(tabla); return cliente.from(tabla); } };
  };
  return { factory: envuelto, tablas };
};

// ---------------------------------------------------------------------------
// Bloque 6 — omisión: respuesta idéntica a la actual
// ---------------------------------------------------------------------------

test('TASK-050 / omisión: sin incluirMaquillaje o false, la respuesta es idéntica', async () => {
  const { factory } = estado();
  const { factory: registrado, tablas } = conRegistroTablas(factory);
  const base = { ocasion: 'universidad', clima: 'templado' };
  const sinClave = await recomendar(registrado, base);

  assert.equal(Object.prototype.hasOwnProperty.call(sinClave, 'maquillaje'), false);
  assert.equal(tablas.includes('profiles'), false, 'sin compuerta no se consulta el perfil');

  const otro = estado();
  const explicitoFalse = await recomendar(otro.factory, { ...base, incluirMaquillaje: false });
  assert.deepEqual(explicitoFalse, sinClave, 'false y ausencia producen la misma respuesta');
  assert.equal(Object.prototype.hasOwnProperty.call(sinClave.trazabilidad, 'maquillaje'), false);

  const fila = otro.state.tables.agent_decision_log[0];
  assert.equal(Object.prototype.hasOwnProperty.call(fila.criterios, 'maquillaje_look'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(fila.criterios, 'maquillaje_general'), false);
});

test('TASK-050 / activación: solo añade data.maquillaje y dos marcas cortas en la bitácora', async () => {
  const { factory, state } = estado();
  const { factory: registrado, tablas } = conRegistroTablas(factory);
  const resultado = await recomendar(registrado, {
    incluirMaquillaje: true, ocasion: 'universidad', estilo: 'deportivo', color: 'blanco',
  });

  assert.ok(resultado.maquillaje);
  assert.equal(tablas.includes('profiles'), true, 'con compuerta sí se lee el perfil con el JWT');
  assert.deepEqual(Object.keys(resultado).sort(), [
    'estado', 'explicacion', 'faltantes', 'maquillaje', 'modeloVersion', 'propuestas', 'trazabilidad', 'usable',
  ]);
  // La trazabilidad pública no se ensucia con datos de maquillaje.
  assert.equal(Object.prototype.hasOwnProperty.call(resultado.trazabilidad, 'maquillaje'), false);

  const fila = state.tables.agent_decision_log[0];
  assert.equal(fila.criterios.maquillaje_look, resultado.maquillaje.look.id);
  assert.equal(fila.criterios.maquillaje_general, 'false');
  assert.ok(Object.values(fila.criterios).every((v) => typeof v === 'string' && v.length <= 80));
  assert.equal(PROHIBIDO_LOG.test(JSON.stringify(fila)), false, 'bitácora sin tono, JWT ni fotos');
});

// ---------------------------------------------------------------------------
// Bloque 7 — aislamiento A/B con dos JWT
// ---------------------------------------------------------------------------

test('TASK-050 / A/B: el tono se lee del perfil del JWT y nunca se mezclan cuentas', async () => {
  const { factory, state } = estado({ tonoA: 'claro', tonoB: 'oscuro' });
  const contexto = {
    incluirMaquillaje: true, ocasion: 'universidad', estilo: 'deportivo', color: 'blanco',
  };
  const a = await recomendar(factory, contexto, { userId: USER_A, jwt: JWT_A });
  const b = await recomendar(factory, contexto, { userId: USER_B, jwt: JWT_B });

  assert.notEqual(JSON.stringify(a.maquillaje), JSON.stringify(b.maquillaje));
  assert.equal(a.maquillaje.general, false);
  assert.equal(b.maquillaje.general, false);
  assert.ok(a.maquillaje.labiales.some((l) => /Rosa/.test(l.nombre)), 'matiz frío de A');
  assert.ok(!b.maquillaje.labiales.some((l) => /Rosa/.test(l.nombre)), 'B no hereda el matiz de A');

  const propiosB = new Set(state.tables.garments
    .filter((g) => g.user_id === USER_B).map((g) => String(g.id)));
  for (const id of idsDe(b)) assert.ok(propiosB.has(id), `B solo usa su inventario: ${id}`);

  const filas = state.tables.agent_decision_log;
  assert.deepEqual(filas.map((f) => f.user_id).sort(), [USER_A, USER_B]);
  assert.equal(PROHIBIDO_LOG.test(JSON.stringify(filas)), false, 'sin tono, JWT ni foto en la bitácora');
});

test('TASK-050 / perfil ausente o prefiero-no-indicarlo degrada a general sin error', async () => {
  const sinPerfil = estado({ tonoB: null });
  const b = await recomendar(sinPerfil.factory, {
    incluirMaquillaje: true, ocasion: 'universidad', estilo: 'deportivo', color: 'blanco',
  }, { userId: USER_B, jwt: JWT_B });
  assert.equal(b.maquillaje.general, true);
  assert.match(b.maquillaje.look.explicacion, /recomendación general/);

  const prefiere = estado({ tonoB: 'prefiero-no-indicarlo' });
  const toolsB = createTools({ jwt: JWT_B, userId: USER_B, clientFactory: prefiere.factory });
  assert.equal(await toolsB.getSkinTone(), '');
});

test('TASK-050 / getSkinTone: lee con el JWT, respeta RLS y degrada si falla la consulta', async () => {
  const { factory } = estado({ tonoA: 'moreno' });
  const toolsA = createTools({ jwt: JWT_A, userId: USER_A, clientFactory: factory });
  assert.equal(await toolsA.getSkinTone(), 'moreno');

  // Misma identidad de argumento, JWT ajeno: RLS oculta el perfil de A.
  const toolsConJwtAjeno = createTools({ jwt: JWT_B, userId: USER_A, clientFactory: factory });
  assert.equal(await toolsConJwtAjeno.getSkinTone(), '', 'JWT ajeno no revela el tono de A');

  const queFalla = (jwt) => ({
    from(tabla) {
      if (tabla === 'profiles') throw new Error('consulta rechazada');
      return factory(jwt).from(tabla);
    },
  });
  const toolsFalla = createTools({ jwt: JWT_A, userId: USER_A, clientFactory: queFalla });
  assert.equal(await toolsFalla.getSkinTone(), '', 'fallo de lectura ⇒ general, sin lanzar');
});

// ---------------------------------------------------------------------------
// Bloque 8 — ausencia de cámara / biometría en la respuesta HTTP
// ---------------------------------------------------------------------------

test('TASK-050 / ruta /recommend: booleano conservado y tonoPiel del cliente rechazado', async () => {
  const { factory } = estado();
  const controller = createAgentController({
    configured: () => true,
    toolsForRequest: ({ jwt, userId }) => createTools({ jwt, userId, clientFactory: factory }),
  });
  const authenticate = (req, res, next) => { req.userId = req.get('x-test-user'); next(); };
  const app = express();
  app.use(express.json());
  app.use('/api/v1/agent', createAgentRoutes(controller, { authenticate }));
  const { baseUrl, close } = await startTestServer(app);
  const headers = { authorization: `Bearer ${JWT_A}`, 'x-test-user': USER_A };

  try {
    const rechazo = await requestJson(baseUrl, '/api/v1/agent/recommend', {
      body: { contexto: { incluirMaquillaje: true, tonoPiel: 'claro' } },
      headers,
    });
    assert.equal(rechazo.status, 400);
    assert.equal(rechazo.body.error.code, 'VALIDATION_ERROR');
    assert.match(rechazo.raw, /tono de piel se obtiene de tu perfil/);

    const aceptado = await requestJson(baseUrl, '/api/v1/agent/recommend', {
      body: {
        contexto: {
          incluirMaquillaje: true, ocasion: 'universidad', estilo: 'deportivo', color: 'blanco',
        },
      },
      headers,
    });
    assert.equal(aceptado.status, 200);
    assert.ok(aceptado.body.data.maquillaje);
    assert.equal(aceptado.body.data.maquillaje.reglas_version, 1);
    const texto = JSON.stringify(aceptado.body).toLowerCase();
    for (const dato of ['selfie', 'camara', 'reconocimiento', 'biometr', 'foto', 'jwt']) {
      assert.equal(texto.includes(dato), false, `la respuesta no debe contener ${dato}`);
    }
  } finally {
    await close();
  }
});

// ---------------------------------------------------------------------------
// Bloque 9 — regresión RF-401–407 y contrato v1/v2 intacto
// ---------------------------------------------------------------------------

test('TASK-050 / regresión RF-401–407: maquillaje no altera propuestas, ancla ni reglas', async () => {
  const contexto = {
    ocasion: 'universidad', clima: 'templado', estilos: ['deportivo'],
    modo: 'cambiar', ancla: 'u1', prendaId: 'u2',
    prendasActuales: ['u1', 'u2', 'u3'], incluirAccesorios: false,
  };
  const sin = await recomendar(estado().factory, contexto);
  const con = await recomendar(estado().factory, { ...contexto, incluirMaquillaje: true });

  assert.ok(con.propuestas.length > 0);
  assert.deepEqual(con.propuestas, sin.propuestas, 'RF-401–405: propuestas intactas');
  assert.equal(con.explicacion, sin.explicacion);
  assert.deepEqual(con.trazabilidad, sin.trazabilidad, 'sin nuevos campos públicos');
  assert.equal(sin.trazabilidad.v2Activo, true);
  assert.equal(con.trazabilidad.reglasVersion, '2', 'contrato v2 intacto');
  assert.equal(sin.trazabilidad.reglasVersion, '2');

  for (const propuesta of con.propuestas) {
    assert.ok(propuesta.propuestaIds.includes('u1'), 'RF-405: ancla inmutable');
    assert.equal(propuesta.propuestaIds.includes('u2'), false, 'RF-405: solo se sustituye el ID elegido');
  }
  const estadoActual = estado();
  const propios = new Set(estadoActual.state.tables.garments
    .filter((g) => g.user_id === USER_A).map((g) => String(g.id)));
  const rf401 = await recomendar(estadoActual.factory, {
    incluirMaquillaje: true, ocasion: 'universidad', color: 'blanco',
  });
  for (const id of idsDe(rf401)) assert.ok(propios.has(id), 'RF-401: inventario real y propio');
  assert.ok(rf401.maquillaje, 'el azar no sustituye al inventario: maquillaje es aditivo');

  const estadoEdicion = estado();
  estadoEdicion.state.tables.garments.find((g) => g.id === 'u1').color = 'rojo';
  const editado = await recomendar(estadoEdicion.factory, {
    incluirMaquillaje: true, ocasion: 'universidad', color: 'rojo',
  });
  assert.match(editado.maquillaje.look.explicacion, /el color rojo de la propuesta/);
  assert.notEqual(editado.maquillaje.look.explicacion, rf401.maquillaje.look.explicacion);
});
