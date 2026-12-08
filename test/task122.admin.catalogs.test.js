'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createAdminService } = require('../src/services/admin.service');
const { errores } = require('../src/services/admin.errors');

const AHORA = new Date('2026-12-06T12:00:00.000Z');

const crearEstado = () => ({
  catalogo: [
    { id: 'cat-base', tipo: 'categoria', clave: 'blusa', etiqueta: 'Blusa', estado: 'activo', mapeoSemantico: 'superior', esValorBase: true, version: 1, creadoEn: '2026-11-01T00:00:00.000Z', actualizadoEn: '2026-11-01T00:00:00.000Z' },
    { id: 'cat-extra', tipo: 'categoria', clave: 'capa', etiqueta: 'Capa', estado: 'activo', mapeoSemantico: 'superior', esValorBase: false, version: 2, creadoEn: '2026-11-02T00:00:00.000Z', actualizadoEn: '2026-11-02T00:00:00.000Z' },
    { id: 'cat-borrador', tipo: 'categoria', clave: 'borrador', etiqueta: 'Borrador', estado: 'borrador', mapeoSemantico: null, esValorBase: false, version: 1, creadoEn: '2026-11-04T00:00:00.000Z', actualizadoEn: '2026-11-04T00:00:00.000Z' },
    { id: 'est-1', tipo: 'estilo', clave: 'casual', etiqueta: 'Casual', estado: 'activo', mapeoSemantico: null, esValorBase: true, version: 1, creadoEn: '2026-11-03T00:00:00.000Z', actualizadoEn: '2026-11-03T00:00:00.000Z' },
  ],
  // Referencias históricas por ID: editar/desactivar NO debe borrarlas.
  referencias: [{ prenda: 'prenda-1', catalogoId: 'cat-extra' }],
  eventos: [],
  llamadas: [],
});

const crearPuertoFake = (estado = crearEstado()) => {
  const entrada = (tipo, id) => estado.catalogo.find((fila) => fila.tipo === tipo && fila.id === id);
  const registrar = (nombre, datos) => estado.llamadas.push({ nombre, ...datos });

  return {
    async listarCatalogos({ tipo, busqueda, estado: filtro, pagina, tamano }) {
      registrar('listarCatalogos', { tipo, busqueda, filtro, pagina, tamano });
      let filas = estado.catalogo.filter((fila) => fila.tipo === tipo);
      if (busqueda) {
        filas = filas.filter((fila) => fila.etiqueta.toLowerCase().includes(busqueda.toLowerCase())
          || fila.clave.includes(busqueda.toLowerCase()));
      }
      if (filtro) filas = filas.filter((fila) => fila.estado === filtro);
      const total = filas.length;
      return { items: filas.slice((pagina - 1) * tamano, pagina * tamano), total };
    },
    async crearCatalogo({ tipo, clave, etiqueta, mapeoSemantico, accionId }) {
      registrar('crearCatalogo', { tipo, clave, etiqueta, mapeoSemantico, accionId });
      const solicitud = JSON.stringify({ tipo, clave, etiqueta, mapeoSemantico });
      const previo = estado.eventos.find((evento) => evento.accionId === accionId);
      if (previo) {
        if (previo.solicitud === solicitud) return previo.resultado;
        throw errores.conflictoIdempotencia();
      }
      if (estado.catalogo.some((fila) => fila.tipo === tipo && fila.clave === clave)) throw errores.claveDuplicada();
      const fila = {
        id: `cat-${estado.catalogo.length + 1}`,
        tipo,
        clave,
        etiqueta,
        estado: 'borrador',
        mapeoSemantico: mapeoSemantico || null,
        esValorBase: false,
        version: 1,
        creadoEn: '2026-12-06T12:00:00.000Z',
        actualizadoEn: '2026-12-06T12:00:00.000Z',
      };
      estado.catalogo.push(fila);
      estado.eventos.push({ accionId, solicitud, resultado: { ...fila } });
      return { ...fila };
    },
    async actualizarCatalogo({ tipo, id, etiqueta, mapeoSemantico, estado: nuevoEstado, motivoCodigo, versionEsperada, accionId }) {
      registrar('actualizarCatalogo', { tipo, id, nuevoEstado, motivoCodigo, versionEsperada, accionId });
      const solicitud = JSON.stringify({ tipo, id, etiqueta, mapeoSemantico, nuevoEstado, motivoCodigo, versionEsperada });
      const previo = estado.eventos.find((evento) => evento.accionId === accionId);
      if (previo) {
        if (previo.solicitud === solicitud) return previo.resultado;
        throw errores.conflictoIdempotencia();
      }
      const fila = entrada(tipo, id);
      if (!fila) throw errores.noEncontrado();
      if (fila.version !== versionEsperada) throw errores.conflictoVersion(fila.version);
      const mapeoNuevo = mapeoSemantico === undefined ? fila.mapeoSemantico : mapeoSemantico;
      if (fila.esValorBase) {
        if (nuevoEstado !== undefined && nuevoEstado !== 'activo') throw errores.catalogoBaseProtegido();
        if (mapeoSemantico !== undefined && mapeoNuevo !== fila.mapeoSemantico) throw errores.catalogoBaseProtegido();
      }
      if (mapeoSemantico !== undefined && mapeoNuevo !== fila.mapeoSemantico && fila.estado !== 'borrador') {
        throw errores.validacion('El mapeo semántico de un valor ya publicado no se puede cambiar; crea un valor nuevo.');
      }
      if (nuevoEstado === 'activo' && !mapeoNuevo) throw errores.validacion('El valor necesita mapeo semántico para activarse.');
      if (etiqueta !== undefined) fila.etiqueta = etiqueta;
      fila.mapeoSemantico = mapeoNuevo;
      if (nuevoEstado !== undefined) fila.estado = nuevoEstado;
      fila.version += 1;
      fila.actualizadoEn = '2026-12-06T12:00:00.000Z';
      estado.eventos.push({ accionId, solicitud, motivoCodigo, resultado: { ...fila } });
      return { ...fila };
    },
  };
};

const crearServicio = (estado = crearEstado()) => ({
  estado,
  servicio: createAdminService({ port: crearPuertoFake(estado), ahora: () => AHORA, zona: 'America/Guayaquil' }),
});

test('TASK-122 CP-81: consulta de catálogos con tipo, filtro y valor base identificado', async () => {
  const { servicio, estado } = crearServicio();
  const resultado = await servicio.listarCatalogos('admin-1', 'categoria', { estado: 'activo', pageSize: '20' });
  assert.equal(resultado.total, 2);
  const base = resultado.items.find((fila) => fila.clave === 'blusa');
  assert.equal(base.esValorBase, true);
  assert.deepEqual(Object.keys(base).sort(),
    ['actualizadoEn', 'clave', 'creadoEn', 'esValorBase', 'estado', 'etiqueta', 'id', 'mapeoSemantico', 'tipo', 'version'].sort());
  assert.equal(estado.llamadas[0].tipo, 'categoria');
});

test('TASK-122 RF-805 / CP-82: alta válida nace en borrador; clave duplicada se rechaza', async () => {
  const { servicio } = crearServicio();
  const creado = await servicio.crearCatalogo('admin-1', 'categoria', {
    clave: 'nueva-clave', etiqueta: 'Nueva', mapeoSemantico: 'superior', accionId: 'accion-1',
  });
  assert.equal(creado.estado, 'borrador');
  assert.equal(creado.version, 1);
  await assert.rejects(
    () => servicio.crearCatalogo('admin-1', 'categoria', { clave: 'nueva-clave', etiqueta: 'Otra', accionId: 'accion-2' }),
    (error) => error.code === 'CLAVE_DUPLICADA' && error.status === 409,
  );
});

test('TASK-122 CP-83: editar etiqueta conserva ID, clave y referencias históricas', async () => {
  const { servicio, estado } = crearServicio();
  const resultado = await servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-extra', {
    etiqueta: 'Capa corregida', versionEsperada: 2, accionId: 'accion-1',
  });
  assert.equal(resultado.id, 'cat-extra');
  assert.equal(resultado.clave, 'capa');
  assert.equal(resultado.etiqueta, 'Capa corregida');
  assert.equal(resultado.version, 3);
  assert.deepEqual(estado.referencias, [{ prenda: 'prenda-1', catalogoId: 'cat-extra' }]);
});

test('TASK-122 CP-84: desactivar un valor adicional no borra referencias', async () => {
  const { servicio, estado } = crearServicio();
  const resultado = await servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-extra', {
    estado: 'inactivo', motivo: 'Valor sin uso', versionEsperada: 2, accionId: 'accion-1',
  });
  assert.equal(resultado.estado, 'inactivo');
  assert.equal(estado.catalogo.find((fila) => fila.id === 'cat-extra').clave, 'capa');
  assert.deepEqual(estado.referencias, [{ prenda: 'prenda-1', catalogoId: 'cat-extra' }]);
});

test('TASK-122 CP-81: valor base no se desactiva ni cambia de significado', async () => {
  const { servicio } = crearServicio();
  await assert.rejects(
    () => servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-base', {
      estado: 'inactivo', motivo: 'Prueba', versionEsperada: 1, accionId: 'accion-1',
    }),
    (error) => error.code === 'CATALOG_BASE_PROTECTED',
  );
  await assert.rejects(
    () => servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-base', {
      mapeoSemantico: 'inferior', versionEsperada: 1, accionId: 'accion-2',
    }),
    (error) => error.code === 'CATALOG_BASE_PROTECTED',
  );
  const etiqueta = await servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-base', {
    etiqueta: 'Blusa base', versionEsperada: 1, accionId: 'accion-3',
  });
  assert.equal(etiqueta.etiqueta, 'Blusa base');
  assert.equal(etiqueta.esValorBase, true);
});

test('TASK-122 RF-806: activar sin mapeo semántico se rechaza', async () => {
  const { servicio } = crearServicio();
  await assert.rejects(
    () => servicio.actualizarCatalogo('admin-1', 'estilo', 'est-1', {
      estado: 'activo', versionEsperada: 1, accionId: 'accion-1',
    }),
    (error) => error.code === 'VALIDATION_ERROR',
  );
});

test('TASK-122 CP-90: conflicto de versión e idempotencia en catálogos', async () => {
  const { servicio, estado } = crearServicio();
  await assert.rejects(
    () => servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-extra', {
      etiqueta: 'Otra', versionEsperada: 1, accionId: 'accion-1',
    }),
    (error) => error.code === 'VERSION_CONFLICT' && error.details.versionActual === 2,
  );
  const solicitud = { etiqueta: 'Capa 2', versionEsperada: 2, accionId: 'accion-2' };
  const primera = await servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-extra', solicitud);
  const repetida = await servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-extra', solicitud);
  assert.deepEqual(repetida, primera);
  assert.equal(estado.eventos.length, 1);
  await assert.rejects(
    () => servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-extra', { ...solicitud, etiqueta: 'Distinta' }),
    (error) => error.code === 'IDEMPOTENCY_CONFLICT',
  );
});

test('TASK-122: catálogo inexistente → NOT_FOUND', async () => {
  const { servicio } = crearServicio();
  await assert.rejects(
    () => servicio.actualizarCatalogo('admin-1', 'categoria', 'no-existe', {
      etiqueta: 'X', versionEsperada: 1, accionId: 'accion-1',
    }),
    (error) => error.code === 'NOT_FOUND' && error.status === 404,
  );
});

test('TASK-122 RN-28: no se reinterpreta un valor publicado; en borrador sí', async () => {
  const { servicio } = crearServicio();
  await assert.rejects(
    () => servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-extra', {
      mapeoSemantico: 'inferior', versionEsperada: 2, accionId: 'accion-1',
    }),
    (error) => error.code === 'VALIDATION_ERROR' && /crea un valor nuevo/.test(error.message),
  );

  const corregido = await servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-borrador', {
    mapeoSemantico: 'superior', versionEsperada: 1, accionId: 'accion-2',
  });
  assert.equal(corregido.mapeoSemantico, 'superior');
  assert.equal(corregido.estado, 'borrador');
});

test('TASK-122 RNF-34: el motivo de catálogo se reduce a código y no persiste el correo', async () => {
  const { servicio, estado } = crearServicio();
  await servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-borrador', {
    etiqueta: 'Borrador 2', motivo: 'Contacto ana@example.invalid', versionEsperada: 1, accionId: 'accion-1',
  });
  assert.equal(estado.eventos[0].motivoCodigo, 'otro');
  assert.ok(!JSON.stringify(estado.eventos).includes('ana@'));
});

test('TASK-122 CP-90: el motivo normalizado forma parte de la firma de idempotencia en catálogos', async () => {
  const { servicio, estado } = crearServicio();
  const solicitud = {
    etiqueta: 'Capa 3', motivo: 'Soporte técnico', versionEsperada: 2, accionId: 'accion-m',
  };
  const primera = await servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-extra', solicitud);
  const mismoCodigo = await servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-extra', {
    ...solicitud, motivo: 'Ayuda de soporte',
  });
  assert.deepEqual(mismoCodigo, primera);

  await assert.rejects(
    () => servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-extra', { ...solicitud, motivo: 'Incidente de seguridad' }),
    (error) => error.code === 'IDEMPOTENCY_CONFLICT',
  );
  assert.equal(estado.eventos.length, 1);
});

test('TASK-122 RN-28: el mapeo de categoría solo admite roles canónicos reales', async () => {
  const { servicio } = crearServicio();
  const creado = await servicio.crearCatalogo('admin-1', 'categoria', {
    clave: 'nueva-cat', etiqueta: 'Nueva', mapeoSemantico: 'cartera', accionId: 'accion-1',
  });
  assert.equal(creado.mapeoSemantico, 'cartera');

  await assert.rejects(
    () => servicio.crearCatalogo('admin-1', 'categoria', {
      clave: 'otra-cat', etiqueta: 'Otra', mapeoSemantico: 'inventado', accionId: 'accion-2',
    }),
    (error) => error.code === 'VALIDATION_ERROR' && /rol canónico/.test(error.message),
  );
});

test('TASK-122 RN-28: estilo y ocasión no admiten mapeo semántico', async () => {
  const { servicio } = crearServicio();
  for (const tipo of ['estilo', 'ocasion']) {
    await assert.rejects(
      () => servicio.crearCatalogo('admin-1', tipo, {
        clave: `x-${tipo}`, etiqueta: 'X', mapeoSemantico: 'superior', accionId: `accion-x-${tipo}`,
      }),
      (error) => error.code === 'VALIDATION_ERROR' && /no admiten mapeo/.test(error.message),
    );
    const sinMapeo = await servicio.crearCatalogo('admin-1', tipo, {
      clave: `y-${tipo}`, etiqueta: 'Y', accionId: `accion-y-${tipo}`,
    });
    assert.equal(sinMapeo.mapeoSemantico, null);
  }
});

test('TASK-122 RN-28: el mapeo inválido también se rechaza en edición', async () => {
  const { servicio } = crearServicio();
  await assert.rejects(
    () => servicio.actualizarCatalogo('admin-1', 'categoria', 'cat-borrador', {
      mapeoSemantico: 'inventado', versionEsperada: 1, accionId: 'accion-1',
    }),
    (error) => error.code === 'VALIDATION_ERROR',
  );
});
