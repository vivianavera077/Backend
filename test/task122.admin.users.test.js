'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createAdminService } = require('../src/services/admin.service');
const { AdminServiceError, errores } = require('../src/services/admin.errors');

const AHORA = new Date('2026-12-06T12:00:00.000Z');

const crearEstado = () => ({
  admins: [{ id: 'admin-1', estado: 'activo' }, { id: 'admin-2', estado: 'activo' }],
  cuentas: [
    { id: 'admin-1', nombreVisible: 'Viviana', correoParcial: 'v***@example.invalid', estado: 'active', version: 1, fechaAlta: '2026-10-01T12:00:00.000Z' },
    { id: 'admin-2', nombreVisible: 'Ana', correoParcial: 'a***@example.invalid', estado: 'active', version: 4, fechaAlta: '2026-10-02T12:00:00.000Z' },
    { id: 'usuaria-1', nombreVisible: 'María', correoParcial: 'm***@example.invalid', estado: 'active', version: 2, fechaAlta: '2026-10-03T12:00:00.000Z' },
  ],
  inventario: [{ id: 'prenda-1', userId: 'usuaria-1' }],
  eventos: [],
  llamadas: [],
});

/**
 * Puerto simulado del contrato: reproduce versión, autosuspensión, último
 * administrador e idempotencia SIN red. Las reglas autoritativas viven en las
 * funciones SQL; este doble permite probar el servicio Node y sus errores.
 */
const crearPuertoFake = (estado = crearEstado()) => {
  const cuenta = (id) => estado.cuentas.find((fila) => fila.id === id);
  const activos = () => estado.admins.filter((admin) => admin.estado === 'activo'
    && cuenta(admin.id) && cuenta(admin.id).estado === 'active').length;

  return {
    estado,
    async obtenerSesion() {
      const admin = cuenta('admin-1');
      return { id: admin.id, nombreVisible: admin.nombreVisible, correoParcial: admin.correoParcial };
    },
    async listarCuentas({ busqueda, pagina, tamano, orden }) {
      estado.llamadas.push({ nombre: 'listarCuentas', busqueda, pagina, tamano, orden });
      let filas = estado.cuentas.slice();
      if (busqueda) filas = filas.filter((fila) => fila.nombreVisible.toLowerCase().includes(busqueda.toLowerCase()));
      if (orden === 'nombre_asc') filas.sort((a, b) => a.nombreVisible.localeCompare(b.nombreVisible));
      if (orden === 'nombre_desc') filas.sort((a, b) => b.nombreVisible.localeCompare(a.nombreVisible));
      if (orden === 'fechaAlta_asc') filas.sort((a, b) => a.fechaAlta.localeCompare(b.fechaAlta));
      if (orden === 'fechaAlta_desc') filas.sort((a, b) => b.fechaAlta.localeCompare(a.fechaAlta));
      const total = filas.length;
      const items = filas.slice((pagina - 1) * tamano, pagina * tamano);
      return { items, total };
    },
    async cambiarEstadoCuenta({ objetivo, estado: nuevo, motivoCodigo, versionEsperada, accionId, actor }) {
      estado.llamadas.push({ nombre: 'cambiarEstadoCuenta', objetivo, nuevo, motivoCodigo, versionEsperada, accionId });
      const solicitud = JSON.stringify({ objetivo, nuevo, motivoCodigo, versionEsperada });
      const previo = estado.eventos.find((evento) => evento.accionId === accionId);
      if (previo) {
        if (previo.solicitud === solicitud) return previo.resultado;
        throw errores.conflictoIdempotencia();
      }
      const fila = cuenta(objetivo);
      if (!fila) throw errores.noEncontrado();
      if (fila.version !== versionEsperada) throw errores.conflictoVersion(fila.version);
      if (nuevo === 'suspended') {
        if (objetivo === actor) throw errores.autosuspension();
        const esAdmin = estado.admins.some((admin) => admin.id === objetivo && admin.estado === 'activo');
        if (esAdmin && fila.estado === 'active' && activos() <= 1) throw errores.ultimoAdministrador();
      }
      fila.estado = nuevo;
      fila.version += 1;
      const resultado = { id: fila.id, estadoAcceso: nuevo, version: fila.version, actualizadoEn: '2026-12-06T12:00:00.000Z' };
      estado.eventos.push({ accionId, solicitud, objetivo, motivoCodigo, resultado });
      return resultado;
    },
  };
};

const crearServicio = (estado = crearEstado()) => ({
  estado,
  port: crearPuertoFake(estado),
  servicio: createAdminService({ port: crearPuertoFake(estado), ahora: () => AHORA, zona: 'America/Guayaquil' }),
});

test('TASK-122 CP-73: sesión con capacidades y sin secretos', async () => {
  const { servicio, estado } = crearServicio();
  const sesion = await servicio.obtenerSesion('admin-1');
  assert.deepEqual(Object.keys(sesion), ['administrador']);
  assert.deepEqual(Object.keys(sesion.administrador), ['id', 'nombreVisible', 'correoParcial', 'capacidades']);
  assert.ok(sesion.administrador.capacidades.includes('cuentas:estado'));
  assert.ok(!JSON.stringify(sesion).includes('token'));
  assert.equal(estado.llamadas.length, 0, 'la sesión no escribe');
});

test('TASK-122 RF-802: listado mínimo con paginación y búsqueda en servidor', async () => {
  const { servicio, estado } = crearServicio();
  const pagina = await servicio.listarCuentas('admin-1', { page: '2', pageSize: '2', sort: 'nombre_asc' });
  assert.equal(pagina.page, 2);
  assert.equal(pagina.pageSize, 2);
  assert.equal(pagina.total, 3);
  assert.equal(pagina.items.length, 1);
  assert.deepEqual(Object.keys(pagina.items[0]).sort(),
    ['correoParcial', 'estadoAcceso', 'fechaAlta', 'id', 'nombreVisible', 'version'].sort());
  const busqueda = await servicio.listarCuentas('admin-1', { search: 'mar' });
  assert.equal(busqueda.total, 1);
  assert.equal(estado.llamadas[1].busqueda, 'mar');
});

test('TASK-122 RF-803: suspensión válida con versión y auditoría', async () => {
  const { servicio, estado } = crearServicio();
  const resultado = await servicio.cambiarEstadoCuenta('admin-1', 'usuaria-1', {
    estado: 'suspended', motivo: 'Solicitud sintética', versionEsperada: 2, accionId: 'accion-1',
  });
  assert.deepEqual(Object.keys(resultado).sort(), ['actualizadoEn', 'estadoAcceso', 'id', 'version'].sort());
  assert.equal(resultado.estadoAcceso, 'suspended');
  assert.equal(resultado.version, 3);
  assert.equal(estado.eventos.length, 1);
});

test('TASK-122 CP-80: autosuspensión bloqueada antes de llamar al puerto', async () => {
  const { servicio, estado } = crearServicio();
  await assert.rejects(
    () => servicio.cambiarEstadoCuenta('admin-1', 'admin-1', {
      estado: 'suspended', motivo: 'Solicitud sintética', versionEsperada: 1, accionId: 'accion-1',
    }),
    (error) => error instanceof AdminServiceError && error.code === 'SELF_SUSPENSION' && error.status === 409,
  );
  assert.equal(estado.llamadas.length, 0);
  assert.equal(estado.cuentas[0].estado, 'active');
});

test('TASK-122 CP-80: último administrador activo protegido', async () => {
  const estado = crearEstado();
  estado.admins = [{ id: 'admin-1', estado: 'activo' }];
  const { servicio } = crearServicio(estado);
  await assert.rejects(
    () => servicio.cambiarEstadoCuenta('admin-2', 'admin-1', {
      estado: 'suspended', motivo: 'Solicitud sintética', versionEsperada: 1, accionId: 'accion-1',
    }),
    (error) => error.code === 'LAST_ADMIN' && error.status === 409,
  );
  assert.equal(estado.cuentas[0].estado, 'active');
});

test('TASK-122 CP-90: versión obsoleta devuelve VERSION_CONFLICT con versión actual', async () => {
  const { servicio } = crearServicio();
  await assert.rejects(
    () => servicio.cambiarEstadoCuenta('admin-1', 'admin-2', {
      estado: 'suspended', motivo: 'Solicitud sintética', versionEsperada: 1, accionId: 'accion-1',
    }),
    (error) => error.code === 'VERSION_CONFLICT'
      && error.status === 409
      && error.details.versionActual === 4,
  );
});

test('TASK-122 CP-90: mismo accionId no duplica efecto; datos distintos es conflicto', async () => {
  const { servicio, estado } = crearServicio();
  const solicitud = {
    estado: 'suspended', motivo: 'Solicitud sintética', versionEsperada: 2, accionId: 'accion-repetida',
  };
  const primera = await servicio.cambiarEstadoCuenta('admin-1', 'usuaria-1', solicitud);
  const repetida = await servicio.cambiarEstadoCuenta('admin-1', 'usuaria-1', solicitud);
  assert.deepEqual(repetida, primera);
  assert.equal(estado.eventos.length, 1);
  assert.equal(estado.cuentas[2].version, 3);

  await assert.rejects(
    () => servicio.cambiarEstadoCuenta('admin-1', 'usuaria-1', { ...solicitud, estado: 'active', versionEsperada: 3 }),
    (error) => error.code === 'IDEMPOTENCY_CONFLICT',
  );
});

test('TASK-122 CP-79 (API): reactivar conserva inventario y datos ajenos al estado', async () => {
  const { servicio, estado } = crearServicio();
  await servicio.cambiarEstadoCuenta('admin-1', 'usuaria-1', {
    estado: 'suspended', motivo: 'Solicitud sintética', versionEsperada: 2, accionId: 'accion-1',
  });
  const resultado = await servicio.cambiarEstadoCuenta('admin-1', 'usuaria-1', {
    estado: 'active', motivo: 'Solicitud sintética', versionEsperada: 3, accionId: 'accion-2',
  });
  assert.equal(resultado.estadoAcceso, 'active');
  assert.deepEqual(estado.inventario, [{ id: 'prenda-1', userId: 'usuaria-1' }]);
  assert.equal(estado.eventos.length, 2);
});

test('TASK-122: cuenta inexistente → NOT_FOUND sin escribir', async () => {
  const { servicio, estado } = crearServicio();
  await assert.rejects(
    () => servicio.cambiarEstadoCuenta('admin-1', 'no-existe', {
      estado: 'suspended', motivo: 'Solicitud sintética', versionEsperada: 1, accionId: 'accion-1',
    }),
    (error) => error.code === 'NOT_FOUND' && error.status === 404,
  );
  assert.equal(estado.eventos.length, 0);
});

test('TASK-122 RNF-34: el motivo libre se reduce a código cerrado y el correo nunca se persiste', async () => {
  const { servicio, estado } = crearServicio();
  await servicio.cambiarEstadoCuenta('admin-1', 'usuaria-1', {
    estado: 'suspended', motivo: 'Contacto ana@example.invalid', versionEsperada: 2, accionId: 'accion-1',
  });
  assert.equal(estado.eventos[0].motivoCodigo, 'otro');
  assert.ok(!JSON.stringify(estado.eventos).includes('ana@'));
  assert.ok(!JSON.stringify(estado.eventos).includes('Contacto'));

  await servicio.cambiarEstadoCuenta('admin-1', 'admin-2', {
    estado: 'suspended', motivo: 'Solicitud de la usuaria', versionEsperada: 4, accionId: 'accion-2',
  });
  assert.equal(estado.eventos[1].motivoCodigo, 'solicitud_usuaria');
});

test('TASK-122 CP-90: el motivo normalizado forma parte de la firma de idempotencia', async () => {
  const { servicio, estado } = crearServicio();
  const solicitud = {
    estado: 'suspended', motivo: 'Soporte técnico', versionEsperada: 2, accionId: 'accion-m',
  };
  const primera = await servicio.cambiarEstadoCuenta('admin-1', 'usuaria-1', solicitud);
  const mismoCodigo = await servicio.cambiarEstadoCuenta('admin-1', 'usuaria-1', {
    ...solicitud, motivo: 'Ayuda de soporte',
  });
  assert.deepEqual(mismoCodigo, primera, 'texto distinto con el mismo código es idempotente');

  await assert.rejects(
    () => servicio.cambiarEstadoCuenta('admin-1', 'usuaria-1', { ...solicitud, motivo: 'Incidente de seguridad' }),
    (error) => error.code === 'IDEMPOTENCY_CONFLICT',
  );
  assert.equal(estado.eventos.length, 1);
});
