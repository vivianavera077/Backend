require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createHistoryService, firmaDeItems, itemsDelOutfit } = require('../src/services/history.service');
const { esFechaCivil, diasEntre } = require('../src/services/historyDates');
const { HistoryServiceError } = require('../src/services/history.errors');
const {
  crearEstado, outfitGuardado, item, createHistoryFakePort,
} = require('./support/historyFake');

const USER_A = 'user-a';
const USER_B = 'user-b';
const OUTFIT = 'o1';
const HOY = '2026-11-28';

const montar = ({ umbral, conGuardado = true } = {}) => {
  const estado = crearEstado();
  if (conGuardado) estado.guardados.push(outfitGuardado(OUTFIT, USER_A));
  if (umbral !== undefined) estado.perfiles.push({ user_id: USER_A, repeticion_umbral_dias: umbral });
  const port = createHistoryFakePort(estado);
  return { estado, port, servicio: createHistoryService({ port }) };
};

const uso = (extra = {}) => ({ outfitId: OUTFIT, fechaUso: '2026-11-20', hoy: HOY, ...extra });
const plan = (extra = {}) => ({ outfitId: OUTFIT, fecha: '2026-12-01', hoy: HOY, ...extra });

test('TASK-056 / CP-37: guardar sin usar conserva el estado "guardado" y no cuenta usos', async () => {
  const { servicio, estado } = montar();
  const lista = await servicio.listarOutfits(USER_A);
  assert.equal(lista.length, 1);
  assert.equal(lista[0].estado, 'guardado');
  assert.equal(lista[0].ultimoUso, null);
  assert.deepEqual(lista[0].planes, []);
  assert.equal(lista[0].miniaturaIds.length, 4, 'máximo cuatro miniaturas reales');
  assert.equal(estado.eventos.length, 0, 'guardar no genera eventos');
  assert.equal(estado.planes.length, 0);
});

test('TASK-056 / CP-38: doble toque, reintento y concurrencia simulada producen un solo evento', async () => {
  const { servicio, estado } = montar();
  const cuerpo = uso({ solicitudId: 's-1' });

  const primero = await servicio.registrarUso(USER_A, cuerpo);
  const segundo = await servicio.registrarUso(USER_A, cuerpo);
  assert.equal(primero.duplicado, false);
  assert.equal(segundo.duplicado, true);
  assert.equal(segundo.evento.id, primero.evento.id);
  assert.equal(estado.eventos.length, 1);

  const reintentoOtraFecha = await servicio.registrarUso(USER_A, { ...cuerpo, fechaUso: '2026-11-21' });
  assert.equal(reintentoOtraFecha.duplicado, true, 'mismo solicitudId vuelve al mismo evento');
  assert.equal(reintentoOtraFecha.evento.id, primero.evento.id);

  const sinSolicitud = await servicio.registrarUso(USER_A, uso());
  assert.equal(sinSolicitud.duplicado, true, 'único (usuario, outfit, fecha)');

  const otraFecha = await servicio.registrarUso(USER_A, uso({ fechaUso: '2026-11-22' }));
  assert.equal(otraFecha.duplicado, false, 'fechas distintas sí se permiten');
  assert.equal(estado.eventos.length, 2);

  const paralelos = await Promise.all([
    servicio.registrarUso(USER_A, uso({ solicitudId: 's-2', fechaUso: '2026-11-23' })),
    servicio.registrarUso(USER_A, uso({ solicitudId: 's-2', fechaUso: '2026-11-23' })),
  ]);
  assert.equal(paralelos.filter((r) => r.duplicado).length, 1);
  assert.equal(estado.eventos.length, 3, 'concurrencia simulada no duplica');
});

test('TASK-056 / CP-39 y CP-40: plan futuro no cuenta uso; mover y cancelar no borran el guardado', async () => {
  const { servicio, estado } = montar();
  const creado = await servicio.crearPlan(USER_A, plan());
  assert.equal(creado.duplicado, false);
  assert.equal(estado.eventos.length, 0, 'planificar no registra uso');
  const duplicado = await servicio.crearPlan(USER_A, plan());
  assert.equal(duplicado.duplicado, true);
  assert.equal(estado.planes.length, 1);

  const lista = await servicio.listarOutfits(USER_A);
  assert.equal(lista[0].estado, 'planificado');
  assert.deepEqual(lista[0].planes, ['2026-12-01']);

  const movido = await servicio.moverPlan(USER_A, creado.plan.id, { fecha: '2026-12-08', hoy: HOY });
  assert.equal(movido.plan.fecha, '2026-12-08');
  assert.equal(estado.planes.length, 1);

  await servicio.registrarUso(USER_A, uso());
  const cancelado = await servicio.cancelarPlan(USER_A, creado.plan.id);
  assert.equal(cancelado.eliminado, true);
  assert.equal(estado.guardados.length, 1, 'cancelar no borra el outfit');
  assert.equal(estado.eventos.length, 1, 'cancelar no borra eventos');

  const detalle = await servicio.detalleOutfit(USER_A, OUTFIT);
  assert.deepEqual(detalle.planes, []);
  assert.deepEqual(detalle.usos, ['2026-11-20']);
});

test('TASK-056 / CP-41: repetición usa solo usos confirmados, umbral del perfil y nunca bloquea', async () => {
  const { servicio, estado } = montar({ umbral: 7 });
  await servicio.registrarUso(USER_A, uso({ fechaUso: '2026-11-25' }));

  const aviso = await servicio.consultarRepeticion(USER_A, { outfitId: OUTFIT, hoy: HOY });
  assert.equal(aviso.ultimoUso, '2026-11-25');
  assert.equal(aviso.umbralDias, 7);
  assert.equal(aviso.avisar, true);

  const porFirma = await servicio.consultarRepeticion(USER_A, {
    outfitId: 'otro-outfit', firma: estado.eventos[0].firma_prendas, hoy: HOY,
  });
  assert.equal(porFirma.avisar, true, 'la firma permite reconocer la misma combinación');

  await servicio.corregirUso(USER_A, estado.eventos[0].id, { fechaUso: '2026-11-01', hoy: HOY });
  const fueraDeVentana = await servicio.consultarRepeticion(USER_A, { outfitId: OUTFIT, hoy: HOY });
  assert.equal(fueraDeVentana.ultimoUso, '2026-11-01');
  assert.equal(fueraDeVentana.avisar, false);
  assert.equal(estado.eventos.length, 1, 'el aviso no modifica registros');
});

test('TASK-056 / CP-41: sin eventos, con solo planes o umbral ausente no hay aviso', async () => {
  const { servicio } = montar();
  await servicio.crearPlan(USER_A, plan());
  const sinEventos = await servicio.consultarRepeticion(USER_A, { outfitId: OUTFIT, hoy: HOY });
  assert.equal(sinEventos.ultimoUso, null);
  assert.equal(sinEventos.avisar, false);
  assert.equal(sinEventos.umbralDias, 7, 'fecha ausente → default 7');

  const { servicio: conUmbral } = montar({ umbral: 9 });
  const noValido = await conUmbral.consultarRepeticion(USER_A, { outfitId: OUTFIT, hoy: HOY });
  assert.equal(noValido.umbralDias, 7, 'valor fuera de 3/7/14/30 degrada a 7');
});

test('TASK-056 / CP-41: umbral personal 3 y fecha límite exacta', async () => {
  const { servicio } = montar({ umbral: 3 });
  await servicio.registrarUso(USER_A, uso({ fechaUso: '2026-11-25' }));
  const enLimite = await servicio.consultarRepeticion(USER_A, { outfitId: OUTFIT, hoy: HOY });
  assert.equal(enLimite.umbralDias, 3);
  assert.equal(enLimite.avisar, true);
  await servicio.registrarUso(USER_A, uso({ fechaUso: '2026-11-24' }));
  const masAntiguo = await servicio.consultarRepeticion(USER_A, { outfitId: OUTFIT, hoy: HOY });
  assert.equal(masAntiguo.ultimoUso, '2026-11-25');
  assert.equal(masAntiguo.avisar, true);
});

test('TASK-056 / CP-42: uso retroactivo, corrección y deshacer recalculan sin tocar el guardado', async () => {
  const { servicio, estado } = montar();
  const registrado = await servicio.registrarUso(USER_A, uso({ fechaUso: '2026-11-01' }));
  assert.equal(registrado.evento.fechaUso, '2026-11-01');

  await assert.rejects(
    () => servicio.registrarUso(USER_A, uso({ fechaUso: '2026-11-29' })),
    (error) => error instanceof HistoryServiceError && error.code === 'FECHA_FUTURA',
  );

  const firmaAntes = estado.eventos[0].firma_prendas;
  const metadatosAntes = JSON.stringify(estado.eventos[0].metadatos);
  const corregido = await servicio.corregirUso(USER_A, registrado.evento.id,
    { fechaUso: '2026-11-10', hoy: HOY });
  assert.equal(corregido.evento.fechaUso, '2026-11-10');
  assert.equal(estado.eventos[0].firma_prendas, firmaAntes, 'PATCH no reescribe la firma');
  assert.equal(JSON.stringify(estado.eventos[0].metadatos), metadatosAntes, 'PATCH conserva la instantánea');
  assert.equal(estado.eventos[0].outfit_id, OUTFIT);

  await assert.rejects(
    () => servicio.corregirUso(USER_A, registrado.evento.id, { fechaUso: '2026-11-30', hoy: HOY }),
    (error) => error instanceof HistoryServiceError && error.code === 'FECHA_FUTURA',
  );

  const deshecho = await servicio.deshacerUso(USER_A, registrado.evento.id);
  assert.equal(deshecho.eliminado, true);
  assert.equal(estado.eventos.length, 0);
  assert.equal(estado.guardados.length, 1, 'deshacer no borra el guardado');
});

test('TASK-056 / CP-43 y RF-401…407/M5: archivar no rompe la ficha ni el maquillaje histórico', async () => {
  const { servicio, estado } = montar();
  await servicio.registrarUso(USER_A, uso());
  const original = outfitGuardado(OUTFIT, USER_A);
  const maquillajeGuardado = original.sugerencias.maquillaje;

  // Archivado lógico de una prenda: la fila histórica sigue intacta.
  estado.guardados[0].saved_outfit_items[0].activa = false;
  estado.guardados[0].saved_outfit_items[0].disponible = false;
  const conArchivo = await servicio.detalleOutfit(USER_A, OUTFIT);
  assert.equal(conArchivo.items.length, 5);
  assert.deepEqual(conArchivo.items.map((i) => [i.rol, i.posicion, i.subtipo]), [
    ['accesorio', 0, 'reloj'], ['accesorio', 1, 'collar'], ['calzado', 0, ''],
    ['inferior', 0, ''], ['superior', 0, ''],
  ]);
  assert.deepEqual(conArchivo.sugerencias.maquillaje, maquillajeGuardado);
  assert.deepEqual(conArchivo.criterios, original.criterios);
  assert.equal(conArchivo.items[0].garmentId, 'g4', 'no se relee ni se inventa otra prenda');

  // Si el guardado desaparece, la instantánea del evento sostiene la ficha.
  estado.guardados.length = 0;
  const desdeEvento = await servicio.detalleOutfit(USER_A, OUTFIT);
  assert.equal(desdeEvento.items.length, 5);
  assert.deepEqual(desdeEvento.sugerencias.maquillaje, maquillajeGuardado);
  assert.deepEqual(desdeEvento.usos, ['2026-11-20']);
});

test('TASK-056 / regresión: la firma distingue accesorios por posición y conserva el rol', () => {
  const a = itemsDelOutfit({ saved_outfit_items: [
    item('g4', 'accesorio', 0, 'reloj'), item('g5', 'accesorio', 1, 'collar'),
  ] });
  const b = itemsDelOutfit({ saved_outfit_items: [
    item('g4', 'accesorio', 1, 'reloj'), item('g5', 'accesorio', 0, 'collar'),
  ] });
  assert.notEqual(firmaDeItems(a), firmaDeItems(b), 'RF-404: posición entra en la firma');
  assert.ok(firmaDeItems(a).includes('accesorio:g4:0'));
});

test('TASK-056 / A-B: una usuaria nunca ve ni modifica los registros de otra', async () => {
  const { servicio, estado } = montar();
  await servicio.registrarUso(USER_A, uso());

  assert.deepEqual(await servicio.listarOutfits(USER_B), []);
  await assert.rejects(
    () => servicio.registrarUso(USER_B, uso()),
    (error) => error instanceof HistoryServiceError && error.code === 'NO_ENCONTRADO',
  );
  await assert.rejects(
    () => servicio.crearPlan(USER_B, plan()),
    (error) => error instanceof HistoryServiceError && error.code === 'NO_ENCONTRADO',
  );
  await servicio.deshacerUso(USER_B, 'ev-1');
  assert.equal(estado.eventos.length, 1, 'DELETE ajeno no afecta el evento de A');
  const repetidoB = await servicio.consultarRepeticion(USER_B, { outfitId: OUTFIT, hoy: HOY });
  assert.equal(repetidoB.avisar, false);
});

test('TASK-058 / RF-605: el resumen incluye TODOS los usos con una sola consulta de eventos', async () => {
  const estado = crearEstado();
  estado.guardados.push(outfitGuardado(OUTFIT, USER_A), outfitGuardado('o2', USER_A));
  const portBase = createHistoryFakePort(estado);
  const llamadas = { guardados: 0, eventos: 0, planes: 0 };
  const port = {
    ...portBase,
    listSavedOutfits: async (...args) => {
      llamadas.guardados += 1;
      return portBase.listSavedOutfits(...args);
    },
    listUsageEvents: async (...args) => {
      llamadas.eventos += 1;
      return portBase.listUsageEvents(...args);
    },
    listPlans: async (...args) => {
      llamadas.planes += 1;
      return portBase.listPlans(...args);
    },
  };
  const servicio = createHistoryService({ port });

  await servicio.registrarUso(USER_A, uso({ fechaUso: '2026-11-25' }));
  await servicio.registrarUso(USER_A, uso({ fechaUso: '2026-11-20' }));
  await servicio.registrarUso(USER_A, { outfitId: 'o2', fechaUso: '2026-11-22', hoy: HOY });
  assert.equal((await portBase.listUsageEvents(USER_A)).length, 3, 'el puerto entrega todos los eventos');

  const lista = await servicio.listarOutfits(USER_A);
  assert.equal(lista.length, 2);
  assert.equal(llamadas.eventos, 1, 'una sola lectura, no una por outfit');
  assert.equal(llamadas.guardados, 1);
  assert.equal(llamadas.planes, 1);

  const primero = lista.find((resumen) => resumen.id === OUTFIT);
  assert.equal(primero.eventos.length, 2);
  assert.deepEqual(primero.eventos.map((evento) => evento.fechaUso), ['2026-11-20', '2026-11-25']);
  assert.ok(primero.eventos.every((evento) =>
    evento.outfitId === OUTFIT && typeof evento.id === 'string' && evento.id.length > 0));
  assert.ok(primero.eventos.every((evento) => typeof evento.firmaPrendas === 'string'));
  assert.equal(primero.ultimoUso, '2026-11-25');

  const segundo = lista.find((resumen) => resumen.id === 'o2');
  assert.deepEqual(segundo.eventos.map((evento) => evento.fechaUso), ['2026-11-22']);
});

test('TASK-056 / zonas y fechas civiles: validación estricta sin desplazamiento UTC', async () => {
  assert.equal(esFechaCivil('2026-02-30'), false);
  assert.equal(esFechaCivil('2024-02-29'), true);
  assert.equal(esFechaCivil('2026-2-09'), false);
  assert.equal(diasEntre('2026-01-31', '2026-02-01'), 1);
  assert.equal(diasEntre('2026-12-31', '2027-01-01'), 1);
  assert.equal(diasEntre('2024-02-28', '2024-03-01'), 2);

  const { servicio } = montar();
  const correcta = await servicio.registrarUso(USER_A, uso({ fechaUso: HOY }));
  assert.equal(correcta.evento.fechaUso, HOY, 'hoy se acepta como fecha civil');
  await assert.rejects(
    () => servicio.registrarUso(USER_A, uso({ fechaUso: '2026-11-29' })),
    (error) => error.code === 'FECHA_FUTURA',
  );
  await assert.rejects(
    () => servicio.crearPlan(USER_A, plan({ fecha: HOY })),
    (error) => error.code === 'FECHA_FUTURA',
  );
});
