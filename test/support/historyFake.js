'use strict';

/**
 * TASK-056 — puerto simulado de historial (SIN RED).
 * Imita las garantías de Supabase: filtro por propietario en cada lectura,
 * UNIQUE (usuario, outfit, fecha), UNIQUE parcial de solicitudId, FK-style
 * RESTRICT y degradación del umbral. No contiene datos reales.
 */

const { errores } = require('../../src/services/history.errors');
const { UMBRALES, UMBRAL_POR_DEFECTO } = require('../../src/services/history.service');

const crearEstado = () => ({
  guardados: [],
  eventos: [],
  planes: [],
  perfiles: [],
  contador: { evento: 0, plan: 0 },
});

const item = (garmentId, rol, posicion = 0, subtipo = '') => ({
  id: `it-${garmentId}-${posicion}`,
  garment_id: garmentId,
  rol,
  posicion,
  subtipo,
});

const outfitGuardado = (id, userId, extra = {}) => ({
  id,
  user_id: userId,
  fecha_seleccionada: '2026-11-14',
  criterios: {
    ocasion: 'trabajo',
    clima: 'calido',
    estilo: 'casual',
    incluirMaquillaje: true,
  },
  sugerencias: {
    explicacion: 'Conjunto de prueba con prendas reales.',
    maquillaje: { look: 'natural', labial: 'rosa', sombra: 'neutro', general: 'consejo guardado' },
  },
  created_at: '2026-11-14T10:00:00.000Z',
  saved_outfit_items: [
    item('g1', 'superior', 0),
    item('g2', 'inferior', 0),
    item('g3', 'calzado', 0),
    item('g4', 'accesorio', 0, 'reloj'),
    item('g5', 'accesorio', 1, 'collar'),
  ],
  ...extra,
});

const createHistoryFakePort = (estado = crearEstado()) => {
  const mismoDueno = (userId, fila) => String(fila.user_id) === String(userId);

  const listSavedOutfits = async (userId) =>
    estado.guardados.filter((fila) => mismoDueno(userId, fila)).map((fila) => ({ ...fila }));

  const getSavedOutfit = async (userId, outfitId) => {
    const fila = estado.guardados.find((g) => mismoDueno(userId, g) && g.id === outfitId);
    return fila ? { ...fila } : null;
  };

  /** TASK-058: devuelve TODOS los eventos de la usuaria; el resumen del
   *  historial debe poder mostrar cada uso en el calendario, no solo el último. */
  const listUsageEvents = async (userId) =>
    estado.eventos.filter((fila) => mismoDueno(userId, fila)).map((fila) => ({ ...fila }));

  const listPlans = async (userId) =>
    estado.planes.filter((fila) => mismoDueno(userId, fila)).map((fila) => ({ ...fila }));

  const createUsageEvent = async (entrada) => {
    const userId = String(entrada.userId);
    const propios = () => estado.eventos.filter((fila) => mismoDueno(userId, fila));
    const porSolicitud = entrada.solicitudId
      ? propios().find((fila) => fila.metadatos && fila.metadatos.solicitudId === entrada.solicitudId)
      : null;
    if (porSolicitud) return { evento: { ...porSolicitud }, duplicado: true };
    const porFecha = propios().find((fila) =>
      fila.outfit_id === entrada.outfitId && fila.fecha_uso === entrada.fechaUso);
    if (porFecha) return { evento: { ...porFecha }, duplicado: true };

    // Simula la ida y vuelta de red: dos envíos paralelos pueden pasar la
    // primera comprobación, por lo que se vuelve a verificar al insertar.
    await Promise.resolve();
    const ganador = propios().find((fila) =>
      (entrada.solicitudId && fila.metadatos && fila.metadatos.solicitudId === entrada.solicitudId)
      || (fila.outfit_id === entrada.outfitId && fila.fecha_uso === entrada.fechaUso));
    if (ganador) return { evento: { ...ganador }, duplicado: true };

    estado.contador.evento += 1;
    const fila = {
      id: `ev-${estado.contador.evento}`,
      user_id: userId,
      outfit_id: entrada.outfitId,
      fecha_uso: entrada.fechaUso,
      firma_prendas: entrada.firmaPrendas || '',
      garment_ids: [...(entrada.garmentIds || [])],
      metadatos: JSON.parse(JSON.stringify(entrada.metadatos || {})),
      creado_en: '2026-11-28T10:00:00.000Z',
      actualizado_en: '2026-11-28T10:00:00.000Z',
    };
    estado.eventos.push(fila);
    return { evento: { ...fila }, duplicado: false };
  };

  const updateUsageEvent = async ({ userId, id, fechaUso }) => {
    const fila = estado.eventos.find((e) => mismoDueno(userId, e) && e.id === id);
    if (!fila) throw errores.noEncontrado();
    if (fila.fecha_uso === fechaUso) return { evento: { ...fila } };
    const otro = estado.eventos.find((e) => mismoDueno(userId, e) && e.id !== id
      && e.outfit_id === fila.outfit_id && e.fecha_uso === fechaUso);
    if (otro) throw errores.duplicado();
    // Solo cambia la fecha; la instantánea y el outfit quedan intactos.
    fila.fecha_uso = fechaUso;
    fila.actualizado_en = '2026-11-28T11:00:00.000Z';
    return { evento: { ...fila } };
  };

  const deleteUsageEvent = async ({ userId, id }) => {
    estado.eventos = estado.eventos.filter((e) => !(mismoDueno(userId, e) && e.id === id));
    return { eliminado: true };
  };

  const createPlan = async (entrada) => {
    const userId = String(entrada.userId);
    const propios = () => estado.planes.filter((fila) => mismoDueno(userId, fila));
    const porSolicitud = entrada.solicitudId
      ? propios().find((fila) => fila.metadatos && fila.metadatos.solicitudId === entrada.solicitudId)
      : null;
    if (porSolicitud) return { plan: { ...porSolicitud }, duplicado: true };
    const porFecha = propios().find((fila) =>
      fila.outfit_id === entrada.outfitId && fila.fecha === entrada.fecha);
    if (porFecha) return { plan: { ...porFecha }, duplicado: true };
    await Promise.resolve();
    const ganador = propios().find((fila) =>
      (entrada.solicitudId && fila.metadatos && fila.metadatos.solicitudId === entrada.solicitudId)
      || (fila.outfit_id === entrada.outfitId && fila.fecha === entrada.fecha));
    if (ganador) return { plan: { ...ganador }, duplicado: true };
    estado.contador.plan += 1;
    const fila = {
      id: `pl-${estado.contador.plan}`,
      user_id: userId,
      outfit_id: entrada.outfitId,
      fecha: entrada.fecha,
      firma_prendas: entrada.firmaPrendas || '',
      garment_ids: [...(entrada.garmentIds || [])],
      metadatos: JSON.parse(JSON.stringify(entrada.metadatos || {})),
      creado_en: '2026-11-28T10:00:00.000Z',
      actualizado_en: '2026-11-28T10:00:00.000Z',
    };
    estado.planes.push(fila);
    return { plan: { ...fila }, duplicado: false };
  };

  const updatePlan = async ({ userId, id, fecha }) => {
    const fila = estado.planes.find((p) => mismoDueno(userId, p) && p.id === id);
    if (!fila) throw errores.noEncontrado();
    if (fila.fecha === fecha) return { plan: { ...fila } };
    const otro = estado.planes.find((p) => mismoDueno(userId, p) && p.id !== id
      && p.outfit_id === fila.outfit_id && p.fecha === fecha);
    if (otro) throw errores.duplicado();
    fila.fecha = fecha;
    fila.actualizado_en = '2026-11-28T11:00:00.000Z';
    return { plan: { ...fila } };
  };

  const deletePlan = async ({ userId, id }) => {
    estado.planes = estado.planes.filter((p) => !(mismoDueno(userId, p) && p.id === id));
    return { eliminado: true };
  };

  const getRepetitionThreshold = async (userId) => {
    const fila = estado.perfiles.find((p) => mismoDueno(userId, p));
    return UMBRALES.includes(Number(fila && fila.repeticion_umbral_dias))
      ? Number(fila.repeticion_umbral_dias)
      : UMBRAL_POR_DEFECTO;
  };

  const hoyCivil = () => '2026-11-28';

  return {
    estado,
    listSavedOutfits,
    getSavedOutfit,
    listUsageEvents,
    listPlans,
    createUsageEvent,
    updateUsageEvent,
    deleteUsageEvent,
    createPlan,
    updatePlan,
    deletePlan,
    getRepetitionThreshold,
    hoyCivil,
  };
};

module.exports = { crearEstado, crearEstadoVacio: crearEstado, outfitGuardado, item, createHistoryFakePort };
