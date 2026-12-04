'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createMakeupService, mapearProducto } = require('../src/services/makeup.service');
const { createMakeupPort } = require('../src/services/makeup.port.supabase');
const { MakeupServiceError, errores } = require('../src/services/makeup.errors');
const { makeState, createFakeClientFactory } = require('./support/agentFake');

const USER_A = 'user-a';
const USER_B = 'user-b';
const JWT_A = 'jwt-A';
const JWT_B = 'jwt-B';
const AHORA = '2026-11-30T12:00:00.000Z';

const puertoFalso = () => {
  const llamadas = { listar: [], inserciones: [], actualizaciones: [] };
  const fila = {
    id: 'm-1', user_id: USER_A, categoria: 'labial', nombre: 'Nude', color: 'nude',
    color_hex: '#D9A38B', acabado: 'mate', disponibilidad: 'disponible',
    foto_path: 'user-a/nude.jpg', tonos: ['nude'], activa: true, creado_en: AHORA,
  };
  const port = {
    ahora: () => AHORA,
    listProducts: async (owner, filtro) => {
      llamadas.listar.push({ owner, filtro });
      return [fila];
    },
    insertProduct: async (datos) => {
      llamadas.inserciones.push(datos);
      return { ...fila, ...datos };
    },
    updateProduct: async (owner, id, patch) => {
      llamadas.actualizaciones.push({ owner, id, patch });
      return id === 'inexistente' ? null : { ...fila, ...patch };
    },
  };
  return { port, llamadas, fila };
};

const esperarError = async (promesa, { status, code }) => {
  await assert.rejects(promesa, (error) => {
    assert.ok(error instanceof MakeupServiceError);
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    assert.equal(/stack|at \w+ \(/.test(error.message), false);
    return true;
  });
};

// ---------------------------------------------------------------------------
// Bloque 1 — proyección pública sin secretos ni datos técnicos
// ---------------------------------------------------------------------------

test('TASK-090 / mapearProducto: nunca expone dueño, ruta cruda ni URL de Storage', () => {
  const salida = mapearProducto({
    id: 'm-1',
    user_id: USER_B,
    categoria: 'LABIAL',
    nombre: '  Nude  ',
    color: 'nude',
    color_hex: '#D9A38B',
    foto_path: 'user-b/nude.jpg',
    tonos: ['nude', '', 'beige'],
    disponibilidad: 'disponible',
    activa: true,
    creado_en: AHORA,
  });
  assert.deepEqual(Object.keys(salida).sort(), [
    'acabado', 'activa', 'categoria', 'color', 'color_hex', 'creadoEn', 'fotoPath',
    'id', 'nombre', 'tonos', 'actualizadoEn', 'disponibilidad',
  ].sort());
  assert.equal(salida.user_id, undefined);
  assert.equal(salida.foto_path, undefined);
  assert.equal(salida.fotoPath, 'user-b/nude.jpg');
  assert.equal(salida.categoria, 'labial');
  assert.equal(salida.nombre, 'Nude');
  assert.deepEqual(salida.tonos, ['nude', 'beige']);
  assert.equal(/https?:\/\/|makeup-photos/.test(JSON.stringify(salida)), false);

  const degradada = mapearProducto({ id: 'm-2', categoria: 'inventada', color_hex: 'rojo', disponibilidad: 'prestado' });
  assert.equal(degradada.categoria, 'otro');
  assert.equal(degradada.color_hex, null);
  assert.equal(degradada.disponibilidad, 'no_disponible');
  assert.equal(degradada.activa, false);
  assert.equal(degradada.creadoEn, null);
});

// ---------------------------------------------------------------------------
// Bloque 2 — servicio inyectable con puerto falso
// ---------------------------------------------------------------------------

test('TASK-090 / crear: dueño del JWT, defaults y sin leer identidad del cuerpo', async () => {
  const { port, llamadas } = puertoFalso();
  const servicio = createMakeupService({ port });
  const resultado = await servicio.crear(USER_A, {
    user_id: USER_B, // debe ignorarse por completo
    categoria: 'labial',
    nombre: 'Nude',
    tonos: ['nude'],
  });
  assert.equal(llamadas.inserciones.length, 1);
  assert.equal(llamadas.inserciones[0].user_id, USER_A);
  assert.equal(llamadas.inserciones[0].disponibilidad, 'disponible');
  assert.equal(llamadas.inserciones[0].activa, true);
  assert.equal(llamadas.inserciones[0].color_hex, null);
  assert.equal(llamadas.inserciones[0].creado_en, AHORA);
  assert.equal(resultado.nombre, 'Nude');

  await esperarError(servicio.crear('', { categoria: 'labial', nombre: 'Nude' }),
    { status: 401, code: 'IDENTIDAD_INVALIDA' });
  await esperarError(servicio.crear(USER_A, { categoria: 'labial', nombre: '' }),
    { status: 400, code: 'VALIDATION_ERROR' });
  await esperarError(servicio.crear(USER_A, { categoria: 'fantasia', nombre: 'Nude' }),
    { status: 400, code: 'VALIDATION_ERROR' });
});

test('TASK-090 / listar y actualizar: filtros, parche parcial y 404 en español', async () => {
  const { port, llamadas } = puertoFalso();
  const servicio = createMakeupService({ port });
  await servicio.listar(USER_A, { categoria: 'labial', activa: true });
  assert.deepEqual(llamadas.listar[0], {
    owner: USER_A, filtro: { categoria: 'labial', activa: true },
  });

  const editado = await servicio.actualizar(USER_A, 'm-1', { nombre: 'Otro nombre', fotoPath: null });
  assert.equal(editado.nombre, 'Otro nombre');
  assert.equal(editado.fotoPath, null);
  assert.equal(llamadas.actualizaciones[0].patch.activa, undefined, 'PATCH no reactiva por arte de magia');
  assert.equal(llamadas.actualizaciones[0].patch.tonos, undefined, 'campos no enviados no se tocan');
  assert.equal(llamadas.actualizaciones[0].patch.actualizado_en, AHORA);

  await esperarError(servicio.actualizar(USER_A, 'inexistente', { nombre: 'X' }),
    { status: 404, code: 'NO_ENCONTRADO' });
  await esperarError(servicio.actualizar(USER_A, 'm-1', {}),
    { status: 400, code: 'VALIDATION_ERROR' });
  await esperarError(servicio.actualizar(USER_A, '', { nombre: 'X' }),
    { status: 400, code: 'VALIDATION_ERROR' });
});

test('TASK-090 / darDeBaja: solo actualiza `activa`, jamás llama a borrado físico', async () => {
  const { port, llamadas } = puertoFalso();
  const borradoFisico = () => { throw new Error('no se expone borrado físico'); };
  port.deleteProduct = borradoFisico;
  const servicio = createMakeupService({ port });
  const resultado = await servicio.darDeBaja(USER_A, 'm-1');
  assert.deepEqual(resultado, { id: 'm-1', activa: false, baja: true });
  assert.equal(llamadas.actualizaciones[0].patch.activa, false);
  assert.equal(llamadas.actualizaciones[0].patch.foto_path, undefined, 'la foto se conserva');
  await esperarError(servicio.darDeBaja(USER_A, 'inexistente'),
    { status: 404, code: 'NO_ENCONTRADO' });
});

test('TASK-090 / el servicio exige un puerto real inyectado', () => {
  assert.throws(() => createMakeupService(), TypeError);
  assert.throws(() => createMakeupService({ port: { listProducts() {} } }), TypeError);
});

// ---------------------------------------------------------------------------
// Bloque 3 — puerto Supabase: RLS por JWT y defensa de propiedad
// ---------------------------------------------------------------------------

test('TASK-090 / puerto: rechaza otro dueño aunque el llamador lo pida', async () => {
  const state = makeState();
  state.tokens[JWT_A] = USER_A;
  state.tokens[JWT_B] = USER_B;
  state.tables.makeup_products = [];
  const factory = createFakeClientFactory(state);
  const port = createMakeupPort({ jwt: JWT_A, userId: USER_A, clientFactory: factory, ahora: () => AHORA });

  await esperarError(port.listProducts(USER_B), { status: 401, code: 'IDENTIDAD_INVALIDA' });
  await esperarError(port.insertProduct({ user_id: USER_B, categoria: 'labial', nombre: 'X' }),
    { status: 401, code: 'IDENTIDAD_INVALIDA' });
  await esperarError(port.updateProduct(USER_B, 'm-1', { activa: false }),
    { status: 401, code: 'IDENTIDAD_INVALIDA' });
  assert.equal(state.tables.makeup_products.length, 0);

  await port.insertProduct({ user_id: USER_A, categoria: 'labial', nombre: 'Mío', activa: true });
  const propios = await port.listProducts(USER_A);
  assert.equal(propios.length, 1);
  const ajenos = await createMakeupPort({ jwt: JWT_B, userId: USER_B, clientFactory: factory }).listProducts(USER_B);
  assert.equal(ajenos.length, 0, 'RLS del doble oculta la fila de A');
  assert.equal(errores.servicioNoDisponible().status, 503);
});
