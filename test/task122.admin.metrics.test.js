'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createAdminService, indicadorProtegido } = require('../src/services/admin.service');
const { adminStatsQuerySchema } = require('../src/validators/admin.validator');

const AHORA = new Date('2026-12-06T12:00:00.000Z');

const medidasBase = () => ({
  cuentasRegistradas: 120,
  cuentasActivas: 118,
  cuentasSuspendidas: 2,
  prendasActivas: { valor: 40, contribuyentes: 6 },
  outfitsGuardados: { valor: 30, contribuyentes: 7 },
  planificacionesVigentes: { valor: 2, contribuyentes: 2 },
  usosConfirmados: { valor: 12, contribuyentes: 4 },
});

const crearServicio = (medidas = {}, { ahora = AHORA, zonas = [] } = {}) => createAdminService({
  port: {
    async resumenEstadisticas(rango) {
      zonas.push(rango);
      return { ...medidasBase(), ...medidas };
    },
  },
  ahora: () => ahora,
  zona: 'America/Guayaquil',
});

test('TASK-122 CP-85: agregados con 5+ contribuyentes coinciden con el puerto', async () => {
  const { indicadores, zona, desde, hasta, actualizadoEn } = await crearServicio().resumenEstadisticas('admin-1', { periodo: '30' });
  assert.equal(zona, 'America/Guayaquil');
  assert.equal(desde, '2026-11-07');
  assert.equal(hasta, '2026-12-06');
  assert.equal(actualizadoEn, AHORA.toISOString());
  assert.deepEqual(indicadores.cuentasRegistradas, { valor: 120, suprimido: false, motivoSupresion: null });
  assert.deepEqual(indicadores.cuentasPorEstado, { activas: 118, suspendidas: 2 });
  assert.deepEqual(indicadores.prendasActivas, { valor: 40, suprimido: false, motivoSupresion: null });
  assert.deepEqual(indicadores.outfitsGuardados, { valor: 30, suprimido: false, motivoSupresion: null });
});

test('TASK-122 CP-88 / RN-30: menos de 5 cuentas contribuyentes suprime sin mostrar cero', async () => {
  const { indicadores } = await crearServicio().resumenEstadisticas('admin-1', { periodo: '7' });
  assert.deepEqual(indicadores.planificacionesVigentes,
    { valor: null, suprimido: true, motivoSupresion: 'menos_de_5_cuentas' });
  assert.deepEqual(indicadores.usosConfirmados,
    { valor: null, suprimido: true, motivoSupresion: 'menos_de_5_cuentas' });
  // Cuentas registradas y por estado no están sujetas al umbral.
  assert.equal(indicadores.cuentasRegistradas.suprimido, false);
});

test('TASK-122 CP-88: cero real con contribuyentes suficientes no se confunde con supresión', async () => {
  const { indicadores } = await crearServicio({ outfitsGuardados: { valor: 0, contribuyentes: 5 } })
    .resumenEstadisticas('admin-1', { periodo: '7' });
  assert.deepEqual(indicadores.outfitsGuardados, { valor: 0, suprimido: false, motivoSupresion: null });
});

test('TASK-122 CP-88: cero sin contribuyentes se suprime (nunca un cero engañoso)', async () => {
  assert.deepEqual(indicadorProtegido({ valor: 0, contribuyentes: 0 }),
    { valor: null, suprimido: true, motivoSupresion: 'menos_de_5_cuentas' });
  assert.deepEqual(indicadorProtegido({ valor: null, contribuyentes: 9 }),
    { valor: null, suprimido: true, motivoSupresion: 'menos_de_5_cuentas' });
});

test('TASK-122 CP-86: guardar, planificar y usar son indicadores separados', async () => {
  const { indicadores } = await crearServicio({
    outfitsGuardados: { valor: 3, contribuyentes: 5 },
    planificacionesVigentes: { valor: 2, contribuyentes: 5 },
    usosConfirmados: { valor: 0, contribuyentes: 5 },
  }).resumenEstadisticas('admin-1', { periodo: '30' });
  assert.equal(indicadores.outfitsGuardados.valor, 3);
  assert.equal(indicadores.planificacionesVigentes.valor, 2);
  assert.equal(indicadores.usosConfirmados.valor, 0);
});

test('TASK-122 RF-809: periodos 7/30/90 y rango explícito inclusivo', async () => {
  const rangos = [];
  const servicio = crearServicio({}, { zonas: rangos });
  await servicio.resumenEstadisticas('admin-1', { periodo: '7' });
  await servicio.resumenEstadisticas('admin-1', { periodo: '90' });
  await servicio.resumenEstadisticas('admin-1', { desde: '2026-01-01', hasta: '2026-12-31' });
  assert.deepEqual(rangos[0], { desde: '2026-11-30', hasta: '2026-12-06', zona: 'America/Guayaquil' });
  assert.deepEqual(rangos[1], { desde: '2026-09-08', hasta: '2026-12-06', zona: 'America/Guayaquil' });
  assert.deepEqual(rangos[2], { desde: '2026-01-01', hasta: '2026-12-31', zona: 'America/Guayaquil' });
});

test('TASK-122 RF-809: rango mayor de 366 días o invertido se rechaza', async () => {
  const servicio = crearServicio();
  await assert.rejects(
    () => servicio.resumenEstadisticas('admin-1', { desde: '2025-12-30', hasta: '2026-12-31' }),
    (error) => error.code === 'VALIDATION_ERROR',
  );
  await assert.rejects(
    () => servicio.resumenEstadisticas('admin-1', { desde: '2026-12-06', hasta: '2026-12-01' }),
    (error) => error.code === 'VALIDATION_ERROR',
  );
});

test('TASK-122 CP-88: el filtro por cuenta o identidad no se acepta', () => {
  for (const consulta of [{ userId: 'x' }, { user_id: 'x' }, { correo: 'x' }, { periodo: '7', desde: '2026-12-01', hasta: '2026-12-02' }]) {
    assert.equal(adminStatsQuerySchema.safeParse(consulta).success, false, JSON.stringify(consulta));
  }
  assert.equal(adminStatsQuerySchema.safeParse({ periodo: '7' }).success, true);
  assert.equal(adminStatsQuerySchema.safeParse({ desde: '2026-12-01', hasta: '2026-12-02' }).success, true);
});

test('TASK-122 RN-30: una respuesta incompleta del puerto es error, nunca cero', async () => {
  const servicio = createAdminService({
    port: { async resumenEstadisticas() { return { cuentasRegistradas: 1 }; } },
    ahora: () => AHORA,
    zona: 'America/Guayaquil',
  });
  await assert.rejects(
    () => servicio.resumenEstadisticas('admin-1', { periodo: '7' }),
    (error) => error.code === 'AUTH_UNAVAILABLE' && error.status === 503,
  );
});

test('TASK-122: REPORT_TIMEZONE inválida no degrada en silencio a UTC', () => {
  const port = { async resumenEstadisticas() { return medidasBase(); } };
  assert.throws(() => createAdminService({ port, zona: 'No/Existe' }), /REPORT_TIMEZONE/);
  assert.throws(() => createAdminService({ port, zona: '   ' }), /REPORT_TIMEZONE/);
  assert.doesNotThrow(() => createAdminService({ port, zona: 'America/Guayaquil' }));
});
