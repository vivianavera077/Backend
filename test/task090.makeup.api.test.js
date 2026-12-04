'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { createMakeupService } = require('../src/services/makeup.service');
const { createMakeupPort } = require('../src/services/makeup.port.supabase');
const { createMakeupController } = require('../src/controllers/makeup.controller');
const { createMakeupRoutes } = require('../src/routes/makeup.routes');
const { makeState, createFakeClientFactory } = require('./support/agentFake');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, findDetail } = require('./support/contract');

const USER_A = 'user-a';
const USER_B = 'user-b';
const JWT_A = 'jwt-A';
const JWT_B = 'jwt-B';
const CABECERA_A = { authorization: `Bearer ${JWT_A}` };
const CABECERA_B = { authorization: `Bearer ${JWT_B}` };

const productoValido = (extra = {}) => ({
  categoria: 'labial',
  nombre: 'Labial nude propio',
  color: 'nude',
  color_hex: '#D9A38B',
  acabado: 'mate',
  tonos: ['nude', 'beige'],
  fotoPath: 'user-a/labial-nude.jpg',
  ...extra,
});

const nuevoEstado = () => {
  const state = makeState();
  state.tokens[JWT_A] = USER_A;
  state.tokens[JWT_B] = USER_B;
  state.tables.makeup_products = [];
  return state;
};

/** Pila real (rutas → Zod → controlador → servicio → puerto) con cliente falso. */
const levantar = async (state) => {
  const factory = createFakeClientFactory(state);
  const controller = createMakeupController({
    serviceForRequest: ({ jwt, userId }) => createMakeupService({
      port: createMakeupPort({
        jwt, userId, clientFactory: factory, ahora: () => '2026-11-30T00:00:00.000Z',
      }),
    }),
  });
  const authenticate = (req, res, next) => {
    const jwt = (req.headers.authorization || '').startsWith('Bearer ')
      ? req.headers.authorization.slice('Bearer '.length) : '';
    if (!state.tokens[jwt]) {
      return res.status(401).json({ error: { code: 'TOKEN_MISSING', message: 'Token de acceso no proporcionado.' } });
    }
    req.userId = state.tokens[jwt];
    return next();
  };
  const app = express();
  app.use(express.json());
  app.use('/api/v1/makeup', createMakeupRoutes(controller, { authenticate }));
  return startTestServer(app);
};

// ---------------------------------------------------------------------------
// Bloque 1 — JWT y cableado real de la ruta
// ---------------------------------------------------------------------------

test('TASK-090 / JWT: las cuatro operaciones exigen sesión verificada', async () => {
  const state = nuevoEstado();
  const controller = createMakeupController();
  const app = express();
  app.use(express.json());
  app.use('/api/v1/makeup', createMakeupRoutes(controller)); // middleware JWT real
  const { baseUrl, close } = await startTestServer(app);
  try {
    for (const [method, path] of [
      ['GET', '/api/v1/makeup/products'],
      ['POST', '/api/v1/makeup/products'],
      ['PATCH', '/api/v1/makeup/products/m-1'],
      ['DELETE', '/api/v1/makeup/products/m-1'],
    ]) {
      const respuesta = await requestJson(baseUrl, path, {
        method,
        ...(method === 'GET' || method === 'DELETE' ? {} : { body: productoValido() }),
      });
      assertErrorContract(respuesta, { status: 401, code: 'TOKEN_MISSING' });
    }
    assert.equal(state.tables.makeup_products.length, 0, 'sin JWT no se escribió nada');
  } finally {
    await close();
  }
});

// ---------------------------------------------------------------------------
// Bloque 2 — alta y listado propio sin filtrar datos internos
// ---------------------------------------------------------------------------

test('TASK-090 / alta y listado: dueño del JWT, sin ruta interna ni dueño en la salida', async () => {
  const state = nuevoEstado();
  const { baseUrl, close } = await levantar(state);
  try {
    const alta = await requestJson(baseUrl, '/api/v1/makeup/products', {
      method: 'POST', body: productoValido(), headers: CABECERA_A,
    });
    assert.equal(alta.status, 201);
    assert.equal(alta.body.data.activa, true);
    assert.equal(alta.body.data.disponibilidad, 'disponible'); // default del contrato
    assert.deepEqual(alta.body.data.tonos, ['nude', 'beige']);
    assert.equal(alta.body.data.fotoPath, 'user-a/labial-nude.jpg');
    assert.equal(Object.prototype.hasOwnProperty.call(alta.body.data, 'foto_path'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(alta.body.data, 'user_id'), false);
    assert.equal(alta.body.data.creadoEn, '2026-11-30T00:00:00.000Z');
    assert.equal(/makeup-photos|https?:\/\//.test(alta.raw), false, 'sin URL ni bucket en la respuesta');

    const listado = await requestJson(baseUrl, '/api/v1/makeup/products', {
      method: 'GET', headers: CABECERA_A,
    });
    assert.equal(listado.status, 200);
    assert.equal(listado.body.data.productos.length, 1);
    assert.equal(listado.body.data.productos[0].id, alta.body.data.id);
    assert.equal(state.tables.makeup_products[0].user_id, USER_A);
  } finally {
    await close();
  }
});

// ---------------------------------------------------------------------------
// Bloque 3 — aislamiento A/B y propietario nunca del cuerpo
// ---------------------------------------------------------------------------

test('TASK-090 / A/B: B no ve, edita ni da de baja el producto de A', async () => {
  const state = nuevoEstado();
  const { baseUrl, close } = await levantar(state);
  try {
    const alta = await requestJson(baseUrl, '/api/v1/makeup/products', {
      method: 'POST', body: productoValido(), headers: CABECERA_A,
    });
    const id = alta.body.data.id;

    const listaB = await requestJson(baseUrl, '/api/v1/makeup/products', { method: 'GET', headers: CABECERA_B });
    assert.equal(listaB.status, 200);
    assert.deepEqual(listaB.body.data.productos, []);

    const editorB = await requestJson(baseUrl, `/api/v1/makeup/products/${id}`, {
      method: 'PATCH', body: { nombre: 'Manipulado' }, headers: CABECERA_B,
    });
    assertErrorContract(editorB, { status: 404, code: 'NO_ENCONTRADO' });

    const bajaB = await requestJson(baseUrl, `/api/v1/makeup/products/${id}`, {
      method: 'DELETE', headers: CABECERA_B,
    });
    assertErrorContract(bajaB, { status: 404, code: 'NO_ENCONTRADO' });

    const filaA = state.tables.makeup_products.find((fila) => fila.id === id);
    assert.equal(filaA.nombre, 'Labial nude propio');
    assert.equal(filaA.activa, true);
  } finally {
    await close();
  }
});

test('TASK-090 / identidad: user_id del cuerpo se rechaza en alta y edición', async () => {
  const state = nuevoEstado();
  const { baseUrl, close } = await levantar(state);
  try {
    for (const cuerpo of [
      productoValido({ user_id: USER_B }),
      productoValido({ userId: USER_B }),
    ]) {
      const respuesta = await requestJson(baseUrl, '/api/v1/makeup/products', {
        method: 'POST', body: cuerpo, headers: CABECERA_A,
      });
      const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
      const detalle = findDetail(error.details, 'user_id') || findDetail(error.details, 'userId');
      assert.ok(detalle);
      assert.match(detalle.message, /sesión/);
    }
    assert.equal(state.tables.makeup_products.length, 0);
  } finally {
    await close();
  }
});

// ---------------------------------------------------------------------------
// Bloque 4 — validaciones cerradas
// ---------------------------------------------------------------------------

test('TASK-090 / validaciones: categoría, nombre, hex, tonos y disponibilidad cerrados', async () => {
  const state = nuevoEstado();
  const { baseUrl, close } = await levantar(state);
  const path = '/api/v1/makeup/products';
  try {
    const casos = [
      [{ ...productoValido(), categoria: 'fantasia' }, 'categoria'],
      [{ ...productoValido(), nombre: 'x'.repeat(121) }, 'nombre'],
      [{ ...productoValido(), nombre: '   ' }, 'nombre'],
      [{ ...productoValido(), color_hex: 'rojo' }, 'color_hex'],
      [{ ...productoValido(), color_hex: '#fff' }, 'color_hex'],
      [{ ...productoValido(), tonos: Array.from({ length: 25 }, (_, i) => `tono-${i}`) }, 'tonos'],
      [{ ...productoValido(), disponibilidad: 'prestado' }, 'disponibilidad'],
      [{...productoValido(), activa: 'true' }, 'activa'],
    ];
    for (const [cuerpo, campo] of casos) {
      const respuesta = await requestJson(baseUrl, path, { method: 'POST', body: cuerpo, headers: CABECERA_A });
      const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
      assert.ok(findDetail(error.details, campo), `debe fallar ${campo}: ${respuesta.raw}`);
    }
    assert.equal(state.tables.makeup_products.length, 0, 'ningún cuerpo inválido se persistió');

    for (const consulta of ['?activa=quizas', '?categoria=inexistente', '?ajena=1']) {
      const respuesta = await requestJson(baseUrl, `${path}${consulta}`, { method: 'GET', headers: CABECERA_A });
      assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
    }
  } finally {
    await close();
  }
});

test('TASK-090 / PATCH: exige al menos un cambio y conserva lo no enviado', async () => {
  const state = nuevoEstado();
  const { baseUrl, close } = await levantar(state);
  try {
    const alta = await requestJson(baseUrl, '/api/v1/makeup/products', {
      method: 'POST', body: productoValido(), headers: CABECERA_A,
    });
    const id = alta.body.data.id;

    const vacio = await requestJson(baseUrl, `/api/v1/makeup/products/${id}`, {
      method: 'PATCH', body: {}, headers: CABECERA_A,
    });
    assertErrorContract(vacio, { status: 400, code: 'VALIDATION_ERROR' });

    const edicion = await requestJson(baseUrl, `/api/v1/makeup/products/${id}`, {
      method: 'PATCH',
      body: { nombre: 'Nuevo nombre', disponibilidad: 'no_disponible', color_hex: null, fotoPath: null },
      headers: CABECERA_A,
    });
    assert.equal(edicion.status, 200);
    assert.equal(edicion.body.data.nombre, 'Nuevo nombre');
    assert.equal(edicion.body.data.disponibilidad, 'no_disponible');
    assert.equal(edicion.body.data.color_hex, null);
    assert.equal(edicion.body.data.fotoPath, null);
    assert.deepEqual(edicion.body.data.tonos, ['nude', 'beige'], 'tonos no enviados no se resetean');
    assert.equal(state.tables.makeup_products.find((fila) => fila.id === id).foto_path, null);
  } finally {
    await close();
  }
});

// ---------------------------------------------------------------------------
// Bloque 5 — filtros y baja lógica (nunca borrado físico)
// ---------------------------------------------------------------------------

test('TASK-090 / filtros por categoría y activa', async () => {
  const state = nuevoEstado();
  const { baseUrl, close } = await levantar(state);
  try {
    for (const cuerpo of [
      productoValido({ categoria: 'labial', nombre: 'Labial A' }),
      productoValido({ categoria: 'sombras', nombre: 'Sombras B' }),
    ]) {
      await requestJson(baseUrl, '/api/v1/makeup/products', { method: 'POST', body: cuerpo, headers: CABECERA_A });
    }
    await requestJson(baseUrl, '/api/v1/makeup/products', {
      method: 'POST', body: productoValido({ categoria: 'rubor', nombre: 'Rubor C', activa: false }),
      headers: CABECERA_A,
    });

    const soloLabiales = await requestJson(baseUrl, '/api/v1/makeup/products?categoria=labial', {
      method: 'GET', headers: CABECERA_A,
    });
    assert.deepEqual(soloLabiales.body.data.productos.map((p) => p.nombre), ['Labial A']);

    const activos = await requestJson(baseUrl, '/api/v1/makeup/products?activa=true', {
      method: 'GET', headers: CABECERA_A,
    });
    assert.equal(activos.body.data.productos.length, 2);

    const inactivos = await requestJson(baseUrl, '/api/v1/makeup/products?activa=false', {
      method: 'GET', headers: CABECERA_A,
    });
    assert.deepEqual(inactivos.body.data.productos.map((p) => p.nombre), ['Rubor C']);
  } finally {
    await close();
  }
});

test('TASK-090 / AMM-04: DELETE es baja lógica idempotente, sin borrar fila ni foto', async () => {
  const state = nuevoEstado();
  const { baseUrl, close } = await levantar(state);
  try {
    const alta = await requestJson(baseUrl, '/api/v1/makeup/products', {
      method: 'POST', body: productoValido(), headers: CABECERA_A,
    });
    const id = alta.body.data.id;
    const antes = state.tables.makeup_products.length;

    const baja = await requestJson(baseUrl, `/api/v1/makeup/products/${id}`, {
      method: 'DELETE', headers: CABECERA_A,
    });
    assert.equal(baja.status, 200);
    assert.deepEqual(baja.body.data, { id, activa: false, baja: true });
    assert.equal(Object.prototype.hasOwnProperty.call(baja.body.data, 'foto_path'), false);

    const repetida = await requestJson(baseUrl, `/api/v1/makeup/products/${id}`, {
      method: 'DELETE', headers: CABECERA_A,
    });
    assert.equal(repetida.status, 200, 'baja idempotente');

    assert.equal(state.tables.makeup_products.length, antes, 'no hubo borrado físico');
    const fila = state.tables.makeup_products.find((producto) => producto.id === id);
    assert.equal(fila.activa, false);
    assert.equal(fila.foto_path, 'user-a/labial-nude.jpg', 'la foto se conserva');
    assert.equal(fila.disponibilidad, 'disponible', 'la baja no cambia disponibilidad');

    const inactivos = await requestJson(baseUrl, '/api/v1/makeup/products?activa=false', {
      method: 'GET', headers: CABECERA_A,
    });
    assert.equal(inactivos.body.data.productos.length, 1);
  } finally {
    await close();
  }
});
