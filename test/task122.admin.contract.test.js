'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { createAdminRoutes } = require('../src/routes/admin.routes');
const { createAdminController } = require('../src/controllers/admin.controller');
const { createAdminService } = require('../src/services/admin.service');
const { errores } = require('../src/services/admin.errors');
const { mapearError } = require('../src/services/admin.port.supabase');
const { parseArgs, enmascararCorreo, buscarUsuarioPorCorreo, construirLlamadaBootstrap, aplicarBootstrap } = require('../scripts/admin-bootstrap');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, assertValidationDetails } = require('./support/contract');

const AHORA = new Date('2026-12-06T12:00:00.000Z');
const UUID_ACCION = '00000000-0000-0000-0000-000000000001';
const UUID_USUARIO = '00000000-0000-0000-0000-0000000000aa';

const crearPuertoContrato = () => ({
  async obtenerSesion() {
    return { id: 'admin-1', nombreVisible: 'Viviana', correoParcial: 'v***@example.invalid' };
  },
  async listarCuentas() {
    return {
      items: [{
        id: 'u-1',
        nombreVisible: 'Ana',
        correoParcial: 'a***@example.invalid',
        estadoAcceso: 'suspended',
        fechaAlta: '2026-10-01T12:00:00.000Z',
        version: 3,
        campoInterno: 'NO debe salir',
      }],
      total: 1,
    };
  },
  async cambiarEstadoCuenta({ versionEsperada }) {
    if (versionEsperada === 99) throw errores.conflictoVersion(5);
    return { id: 'u-1', estadoAcceso: 'suspended', version: 4, actualizadoEn: '2026-12-06T12:00:00.000Z' };
  },
  async listarCatalogos() {
    return {
      items: [{
        id: 'c-1',
        tipo: 'categoria',
        clave: 'blusa',
        etiqueta: 'Blusa',
        estado: 'activo',
        mapeoSemantico: 'superior',
        esValorBase: true,
        version: 1,
        creadoEn: '2026-11-01T00:00:00.000Z',
        actualizadoEn: '2026-11-01T00:00:00.000Z',
      }],
      total: 1,
    };
  },
  async crearCatalogo() {
    return {
      id: 'c-2', tipo: 'categoria', clave: 'nueva', etiqueta: 'Nueva', estado: 'borrador',
      mapeoSemantico: null, esValorBase: false, version: 1,
      creadoEn: '2026-12-06T00:00:00.000Z', actualizadoEn: '2026-12-06T00:00:00.000Z',
    };
  },
  async actualizarCatalogo() {
    return {
      id: 'c-2', tipo: 'categoria', clave: 'nueva', etiqueta: 'Nueva 2', estado: 'activo',
      mapeoSemantico: 'superior', esValorBase: false, version: 2,
      creadoEn: '2026-12-06T00:00:00.000Z', actualizadoEn: '2026-12-06T00:00:00.000Z',
    };
  },
  async resumenEstadisticas() {
    return {
      cuentasRegistradas: 120,
      cuentasActivas: 118,
      cuentasSuspendidas: 2,
      prendasActivas: { valor: 10, contribuyentes: 6 },
      outfitsGuardados: { valor: 3, contribuyentes: 6 },
      planificacionesVigentes: { valor: 1, contribuyentes: 1 },
      usosConfirmados: { valor: 4, contribuyentes: 6 },
    };
  },
});

const autenticarFalso = (req, res, next) => {
  const usuario = req.headers['x-test-user'];
  if (!usuario) {
    return res.status(401).json({ error: { code: 'TOKEN_MISSING', message: 'Token de acceso no proporcionado.' } });
  }
  req.userId = usuario;
  return next();
};

const autorizarFalso = (req, res, next) => {
  if (req.headers['x-test-admin'] !== 'activo') {
    return res.status(403).json({ error: { code: 'ADMIN_ACCESS_DENIED', message: 'No tienes autorización administrativa vigente.' } });
  }
  req.adminMembership = { estado: 'activo' };
  return next();
};

const montar = async () => {
  const servicio = createAdminService({
    port: crearPuertoContrato(),
    ahora: () => AHORA,
    zona: 'America/Guayaquil',
  });
  const controlador = createAdminController({ serviceForRequest: () => servicio });
  const probe = express();
  probe.use(express.json());
  probe.use('/api/v1/admin', createAdminRoutes(controlador, {
    authenticate: autenticarFalso,
    requireAdminAccess: autorizarFalso,
  }));
  return startTestServer(probe);
};

const cabeceras = { 'x-test-user': 'admin-1', 'x-test-admin': 'activo' };
const RUTA = '/api/v1/admin';

test('TASK-122 contrato: sesión administrativa con forma exacta y sin secretos', async () => {
  const servidor = await montar();
  try {
    const respuesta = await requestJson(servidor.baseUrl, `${RUTA}/session`, { method: 'GET', headers: cabeceras });
    assert.equal(respuesta.status, 200);
    assert.deepEqual(Object.keys(respuesta.body), ['administrador']);
    assert.deepEqual(Object.keys(respuesta.body.administrador), ['id', 'nombreVisible', 'correoParcial', 'capacidades']);
    assert.ok(Array.isArray(respuesta.body.administrador.capacidades));
    assert.ok(!respuesta.raw.includes('service_role'));
    assert.ok(!respuesta.raw.includes('Bearer'));
  } finally {
    await servidor.close();
  }
});

test('TASK-122 contrato: sin identidad 401 y sin membresía 403', async () => {
  const servidor = await montar();
  try {
    const sinToken = await requestJson(servidor.baseUrl, `${RUTA}/session`, { method: 'GET' });
    assertErrorContract(sinToken, { status: 401, code: 'TOKEN_MISSING' });
    const sinAdmin = await requestJson(servidor.baseUrl, `${RUTA}/session`, {
      method: 'GET', headers: { 'x-test-user': 'usuaria-1', 'x-test-admin': 'revocado' },
    });
    assertErrorContract(sinAdmin, { status: 403, code: 'ADMIN_ACCESS_DENIED' });
  } finally {
    await servidor.close();
  }
});

test('TASK-122 contrato: listado de cuentas con lista blanca y paginación', async () => {
  const servidor = await montar();
  try {
    const respuesta = await requestJson(servidor.baseUrl, `${RUTA}/users?page=1&pageSize=20`, { method: 'GET', headers: cabeceras });
    assert.equal(respuesta.status, 200);
    assert.deepEqual(Object.keys(respuesta.body).sort(), ['items', 'page', 'pageSize', 'total']);
    assert.deepEqual(Object.keys(respuesta.body.items[0]).sort(),
      ['correoParcial', 'estadoAcceso', 'fechaAlta', 'id', 'nombreVisible', 'version'].sort());
    assert.equal(respuesta.body.items[0].campoInterno, undefined);
  } finally {
    await servidor.close();
  }
});

test('TASK-122 contrato: consultas inválidas se rechazan con VALIDATION_ERROR', async () => {
  const servidor = await montar();
  try {
    for (const ruta of [`${RUTA}/users?pageSize=21`, `${RUTA}/users?userId=x`, `${RUTA}/users?foo=bar`,
      `${RUTA}/statistics/summary?periodo=15`, `${RUTA}/statistics/summary?periodo=7&desde=2026-12-01&hasta=2026-12-02`,
      `${RUTA}/statistics/summary?desde=2026-12-02&hasta=2026-12-01`]) {
      const respuesta = await requestJson(servidor.baseUrl, ruta, { method: 'GET', headers: cabeceras });
      const error = assertErrorContract(respuesta, { status: 400, code: 'VALIDATION_ERROR' });
      assertValidationDetails(error);
    }
  } finally {
    await servidor.close();
  }
});

test('TASK-122 contrato: PATCH de estado exige cuerpo válido y responde con forma exacta', async () => {
  const servidor = await montar();
  try {
    const invalido = await requestJson(servidor.baseUrl, `${RUTA}/users/${UUID_USUARIO}/status`, {
      method: 'PATCH', headers: cabeceras, body: { estado: 'suspended', motivo: 'mal', versionEsperada: 3, accionId: UUID_ACCION },
    });
    assertErrorContract(invalido, { status: 400, code: 'VALIDATION_ERROR' });

    const idInvalido = await requestJson(servidor.baseUrl, `${RUTA}/users/no-es-uuid/status`, {
      method: 'PATCH', headers: cabeceras, body: { estado: 'suspended', motivo: 'Motivo válido', versionEsperada: 3, accionId: UUID_ACCION },
    });
    assertErrorContract(idInvalido, { status: 400, code: 'VALIDATION_ERROR' });

    const valido = await requestJson(servidor.baseUrl, `${RUTA}/users/${UUID_USUARIO}/status`, {
      method: 'PATCH', headers: cabeceras,
      body: { estado: 'suspended', motivo: 'Motivo válido', versionEsperada: 3, accionId: UUID_ACCION },
    });
    assert.equal(valido.status, 200);
    assert.deepEqual(Object.keys(valido.body).sort(), ['actualizadoEn', 'estadoAcceso', 'id', 'version'].sort());
    assert.equal(valido.body.estadoAcceso, 'suspended');

    const conflicto = await requestJson(servidor.baseUrl, `${RUTA}/users/${UUID_USUARIO}/status`, {
      method: 'PATCH', headers: cabeceras,
      body: { estado: 'suspended', motivo: 'Motivo válido', versionEsperada: 99, accionId: UUID_ACCION },
    });
    const error = assertErrorContract(conflicto, { status: 409, code: 'VERSION_CONFLICT' });
    assert.deepEqual(error.details, { versionActual: 5 });
  } finally {
    await servidor.close();
  }
});

test('TASK-122 contrato: catálogos por tipo válido, alta 201 y edición 200', async () => {
  const servidor = await montar();
  try {
    const tipoInvalido = await requestJson(servidor.baseUrl, `${RUTA}/catalogs/otro`, { method: 'GET', headers: cabeceras });
    assertErrorContract(tipoInvalido, { status: 400, code: 'VALIDATION_ERROR' });

    const mapeoNoCanonico = await requestJson(servidor.baseUrl, `${RUTA}/catalogs/categoria`, {
      method: 'POST', headers: cabeceras,
      body: { clave: 'nueva-clave', etiqueta: 'Nueva', mapeoSemantico: 'inventado', accionId: UUID_ACCION },
    });
    assertErrorContract(mapeoNoCanonico, { status: 400, code: 'VALIDATION_ERROR' });

    const mapeoEnEstilo = await requestJson(servidor.baseUrl, `${RUTA}/catalogs/estilo`, {
      method: 'POST', headers: cabeceras,
      body: { clave: 'nueva-clave', etiqueta: 'Nueva', mapeoSemantico: 'superior', accionId: UUID_ACCION },
    });
    assertErrorContract(mapeoEnEstilo, { status: 400, code: 'VALIDATION_ERROR' });

    const listado = await requestJson(servidor.baseUrl, `${RUTA}/catalogs/categoria`, { method: 'GET', headers: cabeceras });
    assert.equal(listado.status, 200);
    assert.deepEqual(Object.keys(listado.body.items[0]).sort(),
      ['actualizadoEn', 'clave', 'creadoEn', 'esValorBase', 'estado', 'etiqueta', 'id', 'mapeoSemantico', 'tipo', 'version'].sort());

    const alta = await requestJson(servidor.baseUrl, `${RUTA}/catalogs/categoria`, {
      method: 'POST', headers: cabeceras,
      body: { clave: 'nueva-clave', etiqueta: 'Nueva', accionId: UUID_ACCION },
    });
    assert.equal(alta.status, 201);
    assert.equal(alta.body.estado, 'borrador');

    const edicion = await requestJson(servidor.baseUrl, `${RUTA}/catalogs/categoria/${UUID_USUARIO}`, {
      method: 'PATCH', headers: cabeceras,
      body: { etiqueta: 'Nueva 2', mapeoSemantico: 'superior', estado: 'activo', motivo: 'Motivo válido', versionEsperada: 1, accionId: UUID_ACCION },
    });
    assert.equal(edicion.status, 200);
    assert.equal(edicion.body.version, 2);
  } finally {
    await servidor.close();
  }
});

test('TASK-122 contrato: resumen de métricas con supresión y sin datos individuales', async () => {
  const servidor = await montar();
  try {
    const respuesta = await requestJson(servidor.baseUrl, `${RUTA}/statistics/summary?periodo=7`, { method: 'GET', headers: cabeceras });
    assert.equal(respuesta.status, 200);
    assert.deepEqual(Object.keys(respuesta.body).sort(), ['actualizadoEn', 'desde', 'hasta', 'indicadores', 'zona']);
    assert.equal(respuesta.body.indicadores.planificacionesVigentes.suprimido, true);
    assert.equal(respuesta.body.indicadores.usosConfirmados.suprimido, false);
    assert.ok(!respuesta.raw.includes('correo'));
    assert.ok(!respuesta.raw.includes('usuario'));
  } finally {
    await servidor.close();
  }
});

test('TASK-122: el puerto traduce códigos SQL a errores del contrato sin filtrar detalles', () => {
  assert.equal(mapearError({ message: 'ADMIN_ACCESS_DENIED' }).code, 'ADMIN_ACCESS_DENIED');
  assert.equal(mapearError({ message: 'ACCOUNT_SUSPENDED' }).code, 'ACCOUNT_SUSPENDED');
  assert.equal(mapearError({ message: 'SELF_SUSPENSION' }).code, 'SELF_SUSPENSION');
  assert.equal(mapearError({ message: 'LAST_ADMIN' }).code, 'LAST_ADMIN');
  assert.equal(mapearError({ message: 'IDEMPOTENCY_CONFLICT' }).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(mapearError({ message: 'CLAVE_DUPLICADA' }).code, 'CLAVE_DUPLICADA');
  assert.equal(mapearError({ message: 'CATALOG_BASE_PROTECTED' }).code, 'CATALOG_BASE_PROTECTED');
  const mapeoProtegido = mapearError({ message: 'CATALOG_MAPEO_PROTEGIDO' });
  assert.equal(mapeoProtegido.code, 'VALIDATION_ERROR');
  assert.match(mapeoProtegido.message, /crea un valor nuevo/);
  assert.equal(mapearError({ message: 'NOT_FOUND' }).code, 'NOT_FOUND');
  const version = mapearError({ message: 'VERSION_CONFLICT', details: '7' });
  assert.equal(version.code, 'VERSION_CONFLICT');
  assert.deepEqual(version.details, { versionActual: 7 });
  assert.equal(mapearError({ message: 'permission denied for table x' }).code, 'AUTH_UNAVAILABLE');
});

test('TASK-122: bootstrap técnico es dry-run por defecto, reversible y enmascara el correo', () => {
  assert.deepEqual(parseArgs(['--email', 'ana@example.invalid']),
    { ok: true, opciones: { email: 'ana@example.invalid', apply: false, revoke: false, motivo: 'operacion_tecnica' } });
  assert.equal(parseArgs(['--email', 'ana@example.invalid', '--revoke']).ok, false);
  assert.equal(parseArgs([]).ok, false);
  assert.equal(parseArgs(['--email', 'ana@example.invalid', '--apply', '--revoke']).opciones.apply, true);
  assert.equal(enmascararCorreo('ana@example.invalid'), 'a***@example.invalid');
  assert.equal(enmascararCorreo('a@example.invalid'), '***@example.invalid');
  assert.equal(enmascararCorreo('sin-arroba'), null);
});

test('TASK-122 RNF-34: bootstrap usa UNA RPC transaccional y solo códigos de motivo', async () => {
  const llamada = construirLlamadaBootstrap({
    userId: 'u-1', estado: 'activo', accionId: 'a-1', motivo: 'Contacto ana@example.invalid',
  });
  assert.equal(llamada.funcion, 'admin_bootstrap_membresia');
  assert.equal(llamada.parametros.p_motivo_codigo, 'otro');
  assert.ok(!JSON.stringify(llamada).includes('ana@'));

  const llamadas = [];
  const cliente = {
    rpc: async (nombre, parametros) => {
      llamadas.push({ nombre, parametros });
      return { data: null, error: { message: 'fallo de auditoría' } };
    },
  };
  const resultado = await aplicarBootstrap(cliente, llamada);
  assert.deepEqual(resultado, { ok: false });
  assert.equal(llamadas.length, 1, 'una sola escritura: no puede quedar cambio parcial');
});

test('TASK-122: bootstrap de revocación usa la misma RPC única y propaga el resultado', async () => {
  const llamada = construirLlamadaBootstrap({
    userId: 'u-1', estado: 'revocado', accionId: 'a-2', motivo: 'Incidente de seguridad',
  });
  assert.equal(llamada.funcion, 'admin_bootstrap_membresia');
  assert.equal(llamada.parametros.p_estado, 'revocado');
  assert.equal(llamada.parametros.p_motivo_codigo, 'seguridad');

  const llamadas = [];
  const cliente = {
    rpc: async (nombre, parametros) => {
      llamadas.push({ nombre, parametros });
      return { data: { estado: 'revocado' }, error: null };
    },
  };
  const resultado = await aplicarBootstrap(cliente, llamada);
  assert.deepEqual(resultado, { ok: true, data: { estado: 'revocado' } });
  assert.equal(llamadas.length, 1);
});

test('TASK-122: bootstrap busca por correo con la API administrativa paginada', async () => {
  const paginas = [
    { data: { users: [{ id: 'u-1', email: 'otra@example.invalid' }] }, error: null },
    { data: { users: [{ id: 'u-2', email: 'ana@example.invalid' }] }, error: null },
  ];
  let llamadas = 0;
  const cliente = { auth: { admin: { listUsers: async () => { const pagina = paginas[llamadas]; llamadas += 1; return pagina; } } } };
  const encontrado = await buscarUsuarioPorCorreo(cliente, 'ana@example.invalid', { porPagina: 1 });
  assert.equal(encontrado.id, 'u-2');
  assert.equal(llamadas, 2);
});
