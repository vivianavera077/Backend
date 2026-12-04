require('./support/env');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { createStatsRoutes } = require('../src/routes/stats.routes');
const { createStatsController } = require('../src/controllers/stats.controller');
const { createStatsService } = require('../src/services/stats.service');
const errorHandler = require('../src/middlewares/errorHandler');
const {
  crearEstadoStats, crearStatsFakePort, prenda, eventoDirecto,
} = require('./support/statsFake');
const { outfitGuardado } = require('./support/historyFake');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, assertValidationDetails, findDetail } = require('./support/contract');

const USER_A = 'user-a';
const USER_B = 'user-b';
const HOY = '2026-11-28';
const ACTUALIZADO = '2026-11-28T12:34:56.000Z';

/** Doble del JWT: solo la cabecera fija req.userId, igual que el claim `sub`. */
const jwtPorCabecera = (req, res, next) => {
  const userId = req.headers['x-test-user'];
  if (!userId) {
    return res.status(401).json({ error: { code: 'TOKEN_MISSING', message: 'Token de acceso no proporcionado.' } });
  }
  req.userId = userId;
  return next();
};

const montarServidor = async ({ serviceForRequest } = {}) => {
  const estado = crearEstadoStats();
  estado.guardados.push(outfitGuardado('o-a', USER_A), outfitGuardado('o-b', USER_B));
  estado.prendas.push(
    prenda('g-a', USER_A, { nombre: 'Prenda de A', color_dominante: 'morado' }),
    prenda('g-b', USER_B, { nombre: 'Prenda de B', color_dominante: 'rojo' }),
  );
  estado.eventos.push(
    eventoDirecto('e-a', USER_A, 'o-a', '2026-11-20', ['g-a'], { ocasion: 'cita', estilo: 'casual' }),
    eventoDirecto('e-b', USER_B, 'o-b', '2026-11-26', ['g-b'], { ocasion: 'fiesta', estilo: 'formal' }),
  );
  const port = crearStatsFakePort(estado);
  const servicio = createStatsService({ port, ahora: () => ACTUALIZADO });
  const controlador = createStatsController({
    serviceForRequest: serviceForRequest || (() => servicio),
  });
  const probe = express();
  probe.use(express.json());
  probe.use('/api/v1/stats', createStatsRoutes(controlador, { authenticate: jwtPorCabecera }));
  probe.use(errorHandler);
  return { servidor: await startTestServer(probe), estado, port };
};

const cabecera = (usuario = USER_A) => ({ 'x-test-user': usuario });
const RUTA = '/api/v1/stats';

let servidorBase;
let estadoBase;

before(async () => {
  const montado = await montarServidor();
  servidorBase = montado.servidor;
  estadoBase = montado.estado;
});

after(async () => { await servidorBase.close(); });

test('TASK-060: GET /stats exige JWT antes de validar la consulta', async () => {
  const respuesta = await requestJson(servidorBase.baseUrl, RUTA, { method: 'GET' });
  assertErrorContract(respuesta, { status: 401, code: 'TOKEN_MISSING' });
  assert.equal(estadoBase.eventos.length, 2, 'sin JWT no se consultan datos');
});

test('TASK-060: la consulta no puede traer identidad ni parámetros desconocidos', async () => {
  for (const parametro of ['userId=user-b', 'user_id=user-b', 'foo=bar']) {
    const respuesta = await requestJson(servidorBase.baseUrl, `${RUTA}?${parametro}`, {
      method: 'GET', headers: cabecera(),
    });
    const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
    assert.ok(assertValidationDetails(error).length > 0);
  }
  const identidad = await requestJson(servidorBase.baseUrl, `${RUTA}?userId=user-b`, {
    method: 'GET', headers: cabecera(),
  });
  assert.ok(findDetail(assertValidationDetails(identidad.body.error), 'userId'));
});

test('TASK-060: fechas civiles y rangos se validan estrictamente por HTTP', async () => {
  const casos = [
    ['hoy=29-11-2026', 'hoy'],
    ['desde=2026-11-27&hasta=2026-11-20&hoy=2026-11-28', 'desde'],
    ['desde=2026-11-20&hasta=2026-11-29&hoy=2026-11-28', 'hasta'],
    ['desde=2026-11-20&hoy=2026-11-28', 'hasta'],
    ['desde=2026-02-30&hasta=2026-11-28&hoy=2026-11-28', 'desde'],
    ['dias=15&hoy=2026-11-28', 'dias'],
  ];
  for (const [query, path] of casos) {
    const respuesta = await requestJson(servidorBase.baseUrl, `${RUTA}?${query}`, {
      method: 'GET', headers: cabecera(),
    });
    const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
    assert.ok(findDetail(assertValidationDetails(error), path), `detail de ${path} en ${query}`);
  }
});

test('TASK-060 / CP-49: GET /stats entrega los agregados del contrato v4', async () => {
  const respuesta = await requestJson(servidorBase.baseUrl,
    `${RUTA}?desde=2026-11-01&hasta=${HOY}&hoy=${HOY}`, { method: 'GET', headers: cabecera() });
  assert.equal(respuesta.status, 200);
  const cuerpo = respuesta.body;
  for (const clave of ['totales', 'usosPorPrenda', 'menosUsadas', 'categorias', 'coloresRegistrados',
    'coloresUsados', 'estilos', 'ocasiones', 'periodo', 'inventarioIndependienteDelPeriodo',
    'estado', 'actualizadoEn']) {
    assert.ok(Object.prototype.hasOwnProperty.call(cuerpo, clave), `falta ${clave}`);
  }
  assert.deepEqual(cuerpo.totales, {
    prendasActuales: 1, outfitsGuardados: 1, outfitsGuardadosRelevantes: 1,
    planificados: 0, outfitsPlanificadosDistintos: 0, sinUsar: 0,
    outfitsUsadosDistintos: 1, eventosUso: 1, eventos: 1, rotacionPorcentaje: 100,
  });
  assert.deepEqual(cuerpo.periodo, { desde: '2026-11-01', hasta: HOY, dias: null });
  assert.equal(cuerpo.estado, 'con-datos');
  assert.equal(cuerpo.actualizadoEn, ACTUALIZADO);
  assert.deepEqual(cuerpo.estilos, [{ estilo: 'casual', usos: 1 }]);
  assert.deepEqual(cuerpo.ocasiones, [{ ocasion: 'cita', usos: 1 }]);
  assert.equal(/stack|at \w+ \(|Bearer|PostgREST/i.test(respuesta.raw), false);
});

test('TASK-060 / RF-707: preset por HTTP y fecha civil del puerto sin hoy', async () => {
  const preset = await requestJson(servidorBase.baseUrl, `${RUTA}?dias=7&hoy=${HOY}`, {
    method: 'GET', headers: cabecera(),
  });
  assert.equal(preset.status, 200);
  assert.deepEqual(preset.body.periodo, { desde: '2026-11-22', hasta: HOY, dias: 7 });
  assert.equal(preset.body.totales.eventosUso, 0);

  const sinHoy = await requestJson(servidorBase.baseUrl, RUTA, {
    method: 'GET', headers: cabecera(),
  });
  assert.equal(sinHoy.status, 200, 'el puerto aporta la fecha civil del dispositivo en pruebas');
  assert.equal(sinHoy.body.periodo.desde, '2026-10-30');
});

test('TASK-060 / CP-50: dos JWT sobre la misma app ven solo sus filas', async () => {
  const deA = await requestJson(servidorBase.baseUrl,
    `${RUTA}?desde=2026-11-01&hasta=${HOY}&hoy=${HOY}`, { method: 'GET', headers: cabecera(USER_A) });
  const deB = await requestJson(servidorBase.baseUrl,
    `${RUTA}?desde=2026-11-01&hasta=${HOY}&hoy=${HOY}`, { method: 'GET', headers: cabecera(USER_B) });
  const nueva = await requestJson(servidorBase.baseUrl,
    `${RUTA}?desde=2026-11-01&hasta=${HOY}&hoy=${HOY}`, { method: 'GET', headers: cabecera('user-c') });

  assert.deepEqual(deA.body.usosPorPrenda.map((f) => f.garmentId), ['g-a']);
  assert.deepEqual(deB.body.usosPorPrenda.map((f) => f.garmentId), ['g-b']);
  assert.deepEqual(deA.body.coloresUsados.map((f) => f.color), ['morado']);
  assert.deepEqual(deB.body.coloresUsados.map((f) => f.color), ['rojo']);
  assert.equal(nueva.body.estado, 'vacio');
  assert.equal(nueva.body.totales.eventosUso, 0);
});

test('TASK-060: fallo inesperado degrada a 503 genérico sin filtrar secretos', async () => {
  const marcador = 'TOKEN_SENSIBLE_NO_DEBE_APARECER';
  const { servidor } = await montarServidor({
    serviceForRequest: async () => { throw new Error(`network ${marcador}`); },
  });
  try {
    const respuesta = await requestJson(servidor.baseUrl, RUTA, { method: 'GET', headers: cabecera() });
    const error = assertErrorContract(respuesta, { status: 503, code: 'SERVICIO_NO_DISPONIBLE' });
    assert.equal(error.message.includes(marcador), false);
    assert.equal(respuesta.raw.includes(marcador), false);
  } finally {
    await servidor.close();
  }
});

test('TASK-060: la app real monta /api/v1/stats antes del 404 de /api/v1', async () => {
  const defaultApp = require('../src/app');
  const servidor = await startTestServer(defaultApp);
  try {
    const respuesta = await requestJson(servidor.baseUrl, RUTA, { method: 'GET' });
    assertErrorContract(respuesta, { status: 401, code: 'TOKEN_MISSING' });
  } finally {
    await servidor.close();
  }
});
