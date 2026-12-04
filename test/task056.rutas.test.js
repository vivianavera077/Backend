require('./support/env');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { createHistoryRoutes } = require('../src/routes/history.routes');
const { createHistoryController } = require('../src/controllers/history.controller');
const { createHistoryService } = require('../src/services/history.service');
const errorHandler = require('../src/middlewares/errorHandler');
const {
  crearEstado, outfitGuardado, createHistoryFakePort,
} = require('./support/historyFake');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, assertValidationDetails, findDetail } = require('./support/contract');

const USER_A = 'user-a';
const USER_B = 'user-b';
const OUTFIT = 'o1';
const HOY = '2026-11-28';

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
  const estado = crearEstado();
  estado.guardados.push(outfitGuardado(OUTFIT, USER_A));
  const port = createHistoryFakePort(estado);
  const servicio = createHistoryService({ port });
  const controlador = createHistoryController({
    serviceForRequest: serviceForRequest || (() => servicio),
  });
  const probe = express();
  probe.use(express.json());
  probe.use('/api/v1/history', createHistoryRoutes(controlador, { authenticate: jwtPorCabecera }));
  probe.use(errorHandler);
  return { servidor: await startTestServer(probe), estado };
};

const cabecera = (usuario = USER_A) => ({ 'x-test-user': usuario });

let servidorBase;
let estadoBase;

before(async () => {
  const montado = await montarServidor();
  servidorBase = montado.servidor;
  estadoBase = montado.estado;
});

after(async () => { await servidorBase.close(); });

test('TASK-056: todas las rutas exigen JWT antes de validar el cuerpo', async () => {
  const rutas = [
    ['GET', '/api/v1/history/outfits'],
    ['GET', `/api/v1/history/outfits/${OUTFIT}`],
    ['POST', '/api/v1/history/usage'],
    ['PATCH', '/api/v1/history/usage/ev-1'],
    ['DELETE', '/api/v1/history/usage/ev-1'],
    ['GET', `/api/v1/history/repetition?outfitId=${OUTFIT}`],
    ['GET', '/api/v1/history/plans'],
    ['POST', '/api/v1/history/plans'],
    ['PATCH', '/api/v1/history/plans/pl-1'],
    ['DELETE', '/api/v1/history/plans/pl-1'],
  ];
  for (const [method, path] of rutas) {
    const respuesta = await requestJson(servidorBase.baseUrl, path, {
      method, body: method === 'POST' || method === 'PATCH' ? {} : undefined,
    });
    assertErrorContract(respuesta, { status: 401, code: 'TOKEN_MISSING' });
  }
});

test('TASK-056: el cuerpo no puede traer identidad; el dueño sale del JWT', async () => {
  const respuesta = await requestJson(servidorBase.baseUrl, '/api/v1/history/usage', {
    headers: cabecera(),
    body: {
      outfitId: OUTFIT, fechaUso: '2026-11-20', hoy: HOY, userId: USER_B,
    },
  });
  const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
  assert.ok(findDetail(assertValidationDetails(error), 'userId'));

  const ajena = await requestJson(servidorBase.baseUrl, '/api/v1/history/usage', {
    headers: cabecera(USER_B),
    body: { outfitId: OUTFIT, fechaUso: '2026-11-20', hoy: HOY },
  });
  assertErrorContract(ajena, { status: 404, code: 'NO_ENCONTRADO' });

  const detalleAjeno = await requestJson(servidorBase.baseUrl, `/api/v1/history/outfits/${OUTFIT}`, {
    method: 'GET', headers: cabecera(USER_B),
  });
  assertErrorContract(detalleAjeno, { status: 404, code: 'NO_ENCONTRADO' });
});

test('TASK-056 / CP-37 y CP-38: GET historial y doble envío idempotente por HTTP', async () => {
  const { servidor, estado } = await montarServidor();
  try {
    const lista = await requestJson(servidor.baseUrl, '/api/v1/history/outfits', {
      method: 'GET', headers: cabecera(),
    });
    assert.equal(lista.status, 200);
    assert.equal(lista.body[0].estado, 'guardado');
    assert.equal(lista.body[0].ultimoUso, null);

    const cuerpo = {
      outfitId: OUTFIT, fechaUso: '2026-11-20', hoy: HOY, solicitudId: 'http-1',
    };
    const primero = await requestJson(servidor.baseUrl, '/api/v1/history/usage', {
      headers: cabecera(), body: cuerpo,
    });
    assert.equal(primero.status, 200);
    assert.equal(primero.body.duplicado, false);

    const repetido = await requestJson(servidor.baseUrl, '/api/v1/history/usage', {
      headers: cabecera(), body: cuerpo,
    });
    assert.equal(repetido.status, 200);
    assert.equal(repetido.body.duplicado, true);
    assert.equal(repetido.body.evento.id, primero.body.evento.id);
    assert.equal(estado.eventos.length, 1);

    const conUso = await requestJson(servidor.baseUrl, '/api/v1/history/outfits', {
      method: 'GET', headers: cabecera(),
    });
    assert.equal(conUso.body[0].estado, 'usado');
    assert.equal(conUso.body[0].ultimoUso, '2026-11-20');
  } finally {
    await servidor.close();
  }
});

test('TASK-058 / RF-605: GET /history/outfits entrega ambos usos para el calendario', async () => {
  const { servidor } = await montarServidor();
  try {
    for (const fechaUso of ['2026-11-25', '2026-11-20']) {
      const registrado = await requestJson(servidor.baseUrl, '/api/v1/history/usage', {
        headers: cabecera(), body: { outfitId: OUTFIT, fechaUso, hoy: HOY },
      });
      assert.equal(registrado.status, 200);
    }
    const lista = await requestJson(servidor.baseUrl, '/api/v1/history/outfits', {
      method: 'GET', headers: cabecera(),
    });
    assert.equal(lista.status, 200);
    const eventos = lista.body[0].eventos;
    assert.equal(eventos.length, 2, 'el calendario puede mostrar los dos días');
    assert.deepEqual(eventos.map((evento) => evento.fechaUso), ['2026-11-20', '2026-11-25']);
    assert.ok(eventos.every((evento) => evento.outfitId === OUTFIT && evento.id));
    assert.equal(lista.body[0].ultimoUso, '2026-11-25');
    assert.equal(lista.body[0].estado, 'usado');
  } finally {
    await servidor.close();
  }
});

test('TASK-056 / CP-42: fecha futura responde en español y sin detalles técnicos', async () => {
  const respuesta = await requestJson(servidorBase.baseUrl, '/api/v1/history/usage', {
    headers: cabecera(),
    body: { outfitId: OUTFIT, fechaUso: '2026-11-29', hoy: HOY },
  });
  const error = assertErrorContract(respuesta, { status: 400, code: 'FECHA_FUTURA' });
  assert.equal(error.message, 'No puedes registrar un uso en el futuro.');
  assert.equal(/23505|constraint|stack|at \w+ \(|PostgREST|JWT|Bearer/i.test(respuesta.raw), false);
});

test('TASK-056 / CP-39 y CP-40: planes futuros por HTTP sin generar uso', async () => {
  const { servidor, estado } = await montarServidor();
  try {
    const creado = await requestJson(servidor.baseUrl, '/api/v1/history/plans', {
      headers: cabecera(), body: planValido(),
    });
    assert.equal(creado.status, 200);
    assert.equal(creado.body.duplicado, false);
    assert.equal(estado.eventos.length, 0);

    const lista = await requestJson(servidor.baseUrl, '/api/v1/history/plans', {
      method: 'GET', headers: cabecera(),
    });
    assert.equal(lista.body.length, 1);
    assert.equal(lista.body[0].fecha, '2026-12-01');

    const movido = await requestJson(servidor.baseUrl, `/api/v1/history/plans/${creado.body.plan.id}`, {
      method: 'PATCH', headers: cabecera(), body: { fecha: '2026-12-08', hoy: HOY },
    });
    assert.equal(movido.status, 200);
    assert.equal(movido.body.plan.fecha, '2026-12-08');

    const cancelado = await requestJson(servidor.baseUrl, `/api/v1/history/plans/${creado.body.plan.id}`, {
      method: 'DELETE', headers: cabecera(),
    });
    assert.deepEqual(cancelado.body, { eliminado: true });
    assert.equal(estado.guardados.length, 1);
    assert.equal(estado.eventos.length, 0);
  } finally {
    await servidor.close();
  }
});

const planValido = () => ({ outfitId: OUTFIT, fecha: '2026-12-01', hoy: HOY });

test('TASK-056 / CP-41: repetición por HTTP con fecha civil del dispositivo', async () => {
  const { servidor } = await montarServidor();
  try {
    const uso = await requestJson(servidor.baseUrl, '/api/v1/history/usage', {
      headers: cabecera(), body: { outfitId: OUTFIT, fechaUso: '2026-11-25', hoy: HOY },
    });
    assert.equal(uso.status, 200);
    const repeticion = await requestJson(servidor.baseUrl,
      `/api/v1/history/repetition?outfitId=${OUTFIT}&hoy=${HOY}`, {
        method: 'GET', headers: cabecera(),
      });
    assert.equal(repeticion.status, 200);
    assert.equal(repeticion.body.ultimoUso, '2026-11-25');
    assert.equal(repeticion.body.avisar, true);
    assert.equal(repeticion.body.umbralDias, 7);

    const sinHoy = await requestJson(servidor.baseUrl, `/api/v1/history/repetition?outfitId=${OUTFIT}`, {
      method: 'GET', headers: cabecera(),
    });
    assert.equal(sinHoy.status, 200, 'el puerto aporta la fecha civil cuando no viaja');
    assert.equal(sinHoy.body.avisar, true);
  } finally {
    await servidor.close();
  }
});

test('TASK-056: detalle histórico por HTTP conserva items y maquillaje', async () => {
  const { servidor } = await montarServidor();
  try {
    const detalle = await requestJson(servidor.baseUrl, `/api/v1/history/outfits/${OUTFIT}`, {
      method: 'GET', headers: cabecera(),
    });
    assert.equal(detalle.status, 200);
    assert.equal(detalle.body.items.length, 5);
    assert.deepEqual(detalle.body.items[0], {
      id: 'it-g4-0', garmentId: 'g4', rol: 'accesorio', posicion: 0, subtipo: 'reloj',
    });
    assert.equal(detalle.body.sugerencias.maquillaje.look, 'natural');
    assert.equal(detalle.body.criterios.ocasion, 'trabajo');
  } finally {
    await servidor.close();
  }
});

test('TASK-056: fallo inesperado degrada a 503 genérico sin filtrar secretos', async () => {
  const marcador = 'TOKEN_SENSIBLE_NO_DEBE_APARECER';
  const { servidor } = await montarServidor({
    serviceForRequest: async () => { throw new Error(`network ${marcador}`); },
  });
  try {
    const respuesta = await requestJson(servidor.baseUrl, '/api/v1/history/outfits', {
      method: 'GET', headers: cabecera(),
    });
    const error = assertErrorContract(respuesta, { status: 503, code: 'SERVICIO_NO_DISPONIBLE' });
    assert.equal(error.message.includes(marcador), false);
    assert.equal(respuesta.raw.includes(marcador), false);
  } finally {
    await servidor.close();
  }
});

test('TASK-056: fechas inválidas en la consulta responden 400 comprensible', async () => {
  const respuesta = await requestJson(servidorBase.baseUrl,
    `/api/v1/history/repetition?outfitId=${OUTFIT}&hoy=29-11-2026`, {
      method: 'GET', headers: cabecera(),
    });
  const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
  assert.ok(findDetail(assertValidationDetails(error), 'hoy'));
});
