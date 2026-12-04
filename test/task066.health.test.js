'use strict';

/** TASK-066 — salud pública y regresión breve de M6/M7. Sin Supabase real. */

require('./support/env');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract } = require('./support/contract');
const { createHistoryRoutes } = require('../src/routes/history.routes');
const { createHistoryController } = require('../src/controllers/history.controller');
const { createHistoryService } = require('../src/services/history.service');
const { createHistoryPort } = require('../src/services/history.port.supabase');
const { createStatsRoutes } = require('../src/routes/stats.routes');
const { createStatsController } = require('../src/controllers/stats.controller');
const { createStatsService } = require('../src/services/stats.service');
const errorHandler = require('../src/middlewares/errorHandler');
const { outfitGuardado } = require('./support/historyFake');
const { crearEstadoStats, crearStatsFakePort, prenda, eventoDirecto } = require('./support/statsFake');

const USER_A = 'user-a';
const USER_B = 'user-b';
const OUTFIT_A = 'o-a';
const OUTFIT_B = 'o-b';
const HOY = '2026-11-28';
const RUTA_STATS = `/api/v1/stats?desde=2026-11-01&hasta=${HOY}&hoy=${HOY}`;

let servidorReal;
before(async () => { servidorReal = await startTestServer(); });
after(async () => { await servidorReal.close(); });

test('TASK-066: GET /api/v1/health es público y responde el contrato exacto', async () => {
  const respuesta = await requestJson(servidorReal.baseUrl, '/api/v1/health', { method: 'GET' });
  assert.equal(respuesta.status, 200);
  assert.deepEqual(respuesta.body, { status: 'ok', servicio: 'StyleMate' });
  assert.deepEqual(Object.keys(respuesta.body), ['status', 'servicio']);
  assert.equal(/Bearer|service_role|api[_-]?key|version|versi[oó]n|stack|ROUTE_NOT_FOUND/i.test(respuesta.raw), false);
});

test('TASK-066 / regresión: la app real sigue exigiendo JWT en history y stats', async () => {
  for (const ruta of ['/api/v1/history/outfits', '/api/v1/stats']) {
    const respuesta = await requestJson(servidorReal.baseUrl, ruta, { method: 'GET' });
    assertErrorContract(respuesta, { status: 401, code: 'TOKEN_MISSING' });
  }
});

/** Doble de `requireSupabaseJwt`: la cabecera de prueba representa el claim `sub`. */
const jwtPorCabecera = (req, res, next) => {
  const userId = req.headers['x-test-user'];
  if (!userId) {
    return res.status(401).json({ error: { code: 'TOKEN_MISSING', message: 'Token de acceso no proporcionado.' } });
  }
  req.userId = userId;
  return next();
};

const cabecera = (usuario = USER_A) => ({ 'x-test-user': usuario });

const montarRegresion = async () => {
  const estado = crearEstadoStats();
  estado.guardados.push(outfitGuardado(OUTFIT_A, USER_A), outfitGuardado(OUTFIT_B, USER_B));
  estado.prendas.push(
    prenda('g-a', USER_A, { nombre: 'Prenda A', color_dominante: 'morado' }),
    prenda('g-b', USER_B, { nombre: 'Prenda B', color_dominante: 'rojo' }),
  );
  estado.eventos.push(
    eventoDirecto('e-a', USER_A, OUTFIT_A, '2026-11-20', ['g-a'], { ocasion: 'cita', estilo: 'casual' }),
    eventoDirecto('e-b', USER_B, OUTFIT_B, '2026-11-26', ['g-b']),
  );
  estado.perfiles.push(
    { user_id: USER_A, repeticion_umbral_dias: 14 },
    { user_id: USER_B, repeticion_umbral_dias: 3 },
  );
  estado.planes.push({
    id: 'pl-a', user_id: USER_A, outfit_id: OUTFIT_A, fecha: '2026-12-01', garment_ids: ['g-a'],
  });
  const port = crearStatsFakePort(estado);
  const historia = createHistoryService({ port });
  const estadisticas = createStatsService({ port, ahora: () => `${HOY}T12:00:00.000Z` });
  const probe = express();
  probe.use(express.json());
  probe.use('/api/v1/history', createHistoryRoutes(
    createHistoryController({ serviceForRequest: () => historia }), { authenticate: jwtPorCabecera },
  ));
  probe.use('/api/v1/stats', createStatsRoutes(
    createStatsController({ serviceForRequest: () => estadisticas }), { authenticate: jwtPorCabecera },
  ));
  probe.use(errorHandler);
  return { servidor: await startTestServer(probe), estado, port };
};

test('TASK-066 / RF-711: con JWT el dueño sale del token y los agregados no cuentan planes', async () => {
  const { servidor } = await montarRegresion();
  try {
    for (const ruta of ['/api/v1/history/outfits', RUTA_STATS]) {
      const sinToken = await requestJson(servidor.baseUrl, ruta, { method: 'GET' });
      assertErrorContract(sinToken, { status: 401, code: 'TOKEN_MISSING' });
    }

    const historiaA = await requestJson(servidor.baseUrl, '/api/v1/history/outfits', {
      method: 'GET', headers: cabecera(),
    });
    assert.equal(historiaA.status, 200);
    assert.deepEqual(historiaA.body.map((outfit) => outfit.id), [OUTFIT_A]);

    const statsA = await requestJson(servidor.baseUrl, RUTA_STATS, {
      method: 'GET', headers: cabecera(),
    });
    assert.equal(statsA.status, 200);
    assert.equal(statsA.body.totales.eventosUso, 1, 'la planificación futura no suma uso real');
    assert.deepEqual(statsA.body.usosPorPrenda.map((fila) => fila.garmentId), ['g-a']);

    const statsB = await requestJson(servidor.baseUrl, RUTA_STATS, {
      method: 'GET', headers: cabecera(USER_B),
    });
    assert.deepEqual(statsB.body.usosPorPrenda.map((fila) => fila.garmentId), ['g-b']);
  } finally {
    await servidor.close();
  }
});

test('TASK-066 / RF-609: la repetición usa el umbral del perfil de la cuenta autenticada', async () => {
  const { servidor } = await montarRegresion();
  try {
    const repeticion = await requestJson(servidor.baseUrl,
      `/api/v1/history/repetition?outfitId=${OUTFIT_A}&hoy=${HOY}`, {
        method: 'GET', headers: cabecera(),
      });
    assert.equal(repeticion.status, 200);
    assert.equal(repeticion.body.umbralDias, 14);
    assert.equal(repeticion.body.avisar, true,
      'el último uso fue hace 8 días: con el defecto de 7 no avisaría');

    const sinToken = await requestJson(servidor.baseUrl,
      `/api/v1/history/repetition?outfitId=${OUTFIT_A}&hoy=${HOY}`, { method: 'GET' });
    assertErrorContract(sinToken, { status: 401, code: 'TOKEN_MISSING' });
  } finally {
    await servidor.close();
  }
});

/** Cliente simulado: registra la consulta exacta sin abrir red ni Supabase real. */
const clienteEspia = (registro, fila) => ({
  from(tabla) {
    const consulta = {
      select(columnas) { registro.push({ paso: 'select', tabla, columnas }); return consulta; },
      eq(columna, valor) { registro.push({ paso: 'eq', tabla, columna, valor }); return consulta; },
      limit(numero) { registro.push({ paso: 'limit', tabla, numero }); return consulta; },
      maybeSingle() { return Promise.resolve({ data: fila, error: null }); },
    };
    return consulta;
  },
});

test('TASK-066: el adaptador lee profiles.repeticion_umbral_dias con el JWT del dueño', async () => {
  const registro = [];
  const jwt = 'jwt-sintetico-task066';
  const port = createHistoryPort({
    jwt,
    userId: USER_A,
    clientFactory: (recibido) => {
      registro.push({ paso: 'cliente', jwt: recibido });
      return clienteEspia(registro, { repeticion_umbral_dias: 14 });
    },
  });
  assert.equal(await port.getRepetitionThreshold(), 14);
  assert.deepEqual(registro[0], { paso: 'cliente', jwt });
  assert.ok(registro.some((paso) => paso.paso === 'select' && paso.tabla === 'profiles'
    && paso.columnas === 'repeticion_umbral_dias'));
  assert.ok(registro.some((paso) => paso.paso === 'eq' && paso.columna === 'user_id'
    && paso.valor === USER_A));
  assert.equal(registro.some((paso) => paso.tabla && paso.tabla !== 'profiles'), false);

  const sinPerfil = createHistoryPort({
    jwt,
    userId: USER_A,
    clientFactory: () => clienteEspia([], null),
  });
  assert.equal(await sinPerfil.getRepetitionThreshold(), 7);
});
