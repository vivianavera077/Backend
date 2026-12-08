'use strict';

require('./support/env');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { createRequireSupabaseJwt, crearConsultarEstadoCuenta, consultarEstadoCuenta } = require('../src/middlewares/authJwt');
const { createRequireAdmin, crearCargarMembresia } = require('../src/middlewares/adminAuth');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract } = require('./support/contract');

const USUARIO = { id: 'usuario-a' };

const getUserValido = async () => ({ ok: true, user: USUARIO });
const estadoActivo = async () => 'active';
const membresiaActiva = async () => 'activo';

/**
 * Un solo servidor para todo el archivo; cada prueba cambia el doble inyectado.
 * La cadena de middlewares es la REAL: JWT → estado de cuenta → membresía.
 */
let servidor;
let comportamiento = {};

const configurar = (opciones = {}) => {
  comportamiento = {
    getUser: getUserValido,
    estadoCuenta: estadoActivo,
    cargarMembresiaAdmin: membresiaActiva,
    ...opciones,
  };
};

before(async () => {
  configurar();
  const probe = express();
  probe.use(express.json());
  probe.get(
    '/admin/session',
    createRequireSupabaseJwt({
      getUser: (...args) => comportamiento.getUser(...args),
      estadoCuenta: (...args) => comportamiento.estadoCuenta(...args),
    }),
    createRequireAdmin({
      cargarMembresiaAdmin: (...args) => comportamiento.cargarMembresiaAdmin(...args),
    }),
    (req, res) => res.status(200).json({
      data: {
        userId: req.userId,
        membresia: req.adminMembership ? req.adminMembership.estado : null,
      },
    }),
  );
  servidor = await startTestServer(probe);
});

after(async () => {
  await servidor.close();
});

const peticion = (headers) => requestJson(servidor.baseUrl, '/admin/session', { method: 'GET', headers });
const conToken = { authorization: 'Bearer token.valido' };

test('TASK-122 CP-74: sin token → 401 TOKEN_MISSING y sin datos', async () => {
  configurar();
  const respuesta = await peticion();
  assertErrorContract(respuesta, { status: 401, code: 'TOKEN_MISSING' });
  assert.equal(respuesta.body.data, undefined);
});

test('TASK-122 CP-74: token inválido → 401 TOKEN_INVALID', async () => {
  configurar({
    getUser: async () => ({ ok: false, error: { code: 'TOKEN_INVALID', message: 'La sesión no es válida.' } }),
  });
  const respuesta = await peticion(conToken);
  assertErrorContract(respuesta, { status: 401, code: 'TOKEN_INVALID' });
});

test('TASK-122: Supabase no disponible al verificar el token → 503 AUTH_UNAVAILABLE', async () => {
  configurar({
    getUser: async () => ({ ok: false, error: { code: 'AUTH_UNAVAILABLE', message: 'El servicio de cuentas no está disponible en este momento. Inténtalo más tarde.' } }),
  });
  const respuesta = await peticion(conToken);
  assertErrorContract(respuesta, { status: 503, code: 'AUTH_UNAVAILABLE' });
});

test('TASK-122 CP-78 (API): cuenta suspendida → 403 ACCOUNT_SUSPENDED aunque el JWT sea válido', async () => {
  configurar({ estadoCuenta: async () => 'suspended' });
  const respuesta = await peticion(conToken);
  assertErrorContract(respuesta, { status: 403, code: 'ACCOUNT_SUSPENDED' });
  assert.equal(respuesta.body.data, undefined);
});

test('TASK-122: no se puede comprobar el estado de cuenta → 503 (falla cerrado)', async () => {
  configurar({ estadoCuenta: async () => { throw new Error('sin red'); } });
  const respuesta = await peticion(conToken);
  assertErrorContract(respuesta, { status: 503, code: 'AUTH_UNAVAILABLE' });
});

test('TASK-122 CP-73: administradora activa accede; fila ausente de cuenta equivale a activa', async () => {
  configurar({ estadoCuenta: async () => 'active' });
  const respuesta = await peticion(conToken);
  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.body.data.userId, USUARIO.id);
  assert.equal(respuesta.body.data.membresia, 'activo');
});

test('TASK-122 CP-75: usuaria normal sin membresía → 403 ADMIN_ACCESS_DENIED', async () => {
  configurar({ cargarMembresiaAdmin: async () => null });
  const respuesta = await peticion(conToken);
  assertErrorContract(respuesta, { status: 403, code: 'ADMIN_ACCESS_DENIED' });
});

test('TASK-122 CP-77: revocación con JWT vigente bloquea la siguiente petición', async () => {
  let estadoMembresia = 'activo';
  configurar({ cargarMembresiaAdmin: async () => estadoMembresia });
  const primera = await peticion(conToken);
  assert.equal(primera.status, 200);

  estadoMembresia = 'revocado';
  const segunda = await peticion(conToken);
  assertErrorContract(segunda, { status: 403, code: 'ADMIN_ACCESS_DENIED' });
});

test('TASK-122 CP-76: rol en cabecera no concede permiso', async () => {
  configurar({ cargarMembresiaAdmin: async () => 'revocado' });
  const respuesta = await peticion({ ...conToken, 'x-role': 'admin', 'x-user-id': 'otra-cuenta' });
  assertErrorContract(respuesta, { status: 403, code: 'ADMIN_ACCESS_DENIED' });
});

test('TASK-122: no se puede leer la membresía → 503 AUTH_UNAVAILABLE', async () => {
  configurar({ cargarMembresiaAdmin: async () => { throw new Error('sin red'); } });
  const respuesta = await peticion(conToken);
  assertErrorContract(respuesta, { status: 503, code: 'AUTH_UNAVAILABLE' });
});

test('TASK-122: el userId sale del token verificado, nunca de una cabecera del cliente', async () => {
  configurar();
  const respuesta = await peticion({ ...conToken, 'x-user-id': 'cuenta-manipulada' });
  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.body.data.userId, USUARIO.id);
});

test('TASK-122: sin Supabase configurado la comprobación de cuenta falla cerrada', async () => {
  await assert.rejects(() => consultarEstadoCuenta('token.de.prueba', 'usuario-a'), /Supabase no configurado/);
  await assert.rejects(() => consultarEstadoCuenta('token.de.prueba'), /Identidad no disponible/);
});

/** Cliente Supabase falso: registra tabla y filtros, y devuelve data/error. */
const clienteFake = ({ data = null, error = null, registro }) => ({
  from(tabla) {
    registro.tablas.push(tabla);
    return {
      select: () => ({
        eq: (campo, valor) => {
          registro.filtros.push([campo, valor]);
          return { limit: () => ({ maybeSingle: async () => ({ data, error }) }) };
        },
      }),
    };
  },
});

test('TASK-122: la comprobación de cuenta filtra por el user_id verificado además de RLS', async () => {
  const registro = { tablas: [], filtros: [] };
  const consultar = crearConsultarEstadoCuenta({
    clientFactory: () => clienteFake({ data: { estado: 'active' }, registro }),
  });
  const estado = await consultar('token', 'usuario-a');
  assert.equal(estado, 'active');
  assert.deepEqual(registro.tablas, ['account_access']);
  assert.deepEqual(registro.filtros, [['user_id', 'usuario-a']]);
});

test('TASK-122: tabla account_access ausente equivale a activa SOLO mientras no se aplique la migración', async () => {
  for (const code of ['PGRST205', '42P01']) {
    const registro = { tablas: [], filtros: [] };
    const consultar = crearConsultarEstadoCuenta({
      clientFactory: () => clienteFake({ error: { code, message: 'tabla ausente' }, registro }),
    });
    assert.equal(await consultar('token', 'usuario-a'), 'active', code);
  }
});

test('TASK-122 CP-78: fila suspendida bloquea y un error de red no se silencia', async () => {
  const registro = { tablas: [], filtros: [] };
  const suspendida = crearConsultarEstadoCuenta({
    clientFactory: () => clienteFake({ data: { estado: 'suspended' }, registro }),
  });
  assert.equal(await suspendida('token', 'usuario-a'), 'suspended');

  const sinFila = crearConsultarEstadoCuenta({
    clientFactory: () => clienteFake({ data: null, registro }),
  });
  assert.equal(await sinFila('token', 'usuario-a'), 'active');

  const conRed = crearConsultarEstadoCuenta({
    clientFactory: () => clienteFake({ error: { code: '', message: 'fetch failed' }, registro }),
  });
  await assert.rejects(() => conRed('token', 'usuario-a'), (error) => error.message === 'fetch failed');

  const conPermiso = crearConsultarEstadoCuenta({
    clientFactory: () => clienteFake({ error: { code: '42501', message: 'permission denied' }, registro }),
  });
  await assert.rejects(() => conPermiso('token', 'usuario-a'), (error) => error.message === 'permission denied');
});

test('TASK-122: la membresía administrativa exige identidad y falla cerrada sin configuración', async () => {
  const cargar = crearCargarMembresia();
  await assert.rejects(() => cargar({ jwt: '', userId: '' }), /Identidad no disponible/);
  await assert.rejects(() => cargar({ jwt: 'token', userId: 'usuario-a' }), /Supabase no configurado/);
});
