'use strict';

/**
 * TASK-060 — puerto simulado de estadísticas (SIN RED).
 * Envuelve el fake de M6: los eventos siguen siendo UNA sola fuente. Añade
 * prendas y perfil, y registra cada llamada con el userId recibido para
 * comprobar que todos los puertos se consultan con la identidad del JWT.
 */

const { crearEstado, createHistoryFakePort } = require('./historyFake');

const crearEstadoStats = () => ({ ...crearEstado(), prendas: [] });

const prenda = (id, userId, extra = {}) => ({
  id,
  user_id: userId,
  nombre: `Prenda ${id}`,
  categoria: 'blusa/top',
  color_dominante: 'azul',
  activa: true,
  ...extra,
});

const eventoDirecto = (id, userId, outfitId, fechaUso, garmentIds, metadatos = {}) => ({
  id,
  user_id: userId,
  outfit_id: outfitId,
  fecha_uso: fechaUso,
  firma_prendas: 'firma-de-prueba',
  garment_ids: [...garmentIds],
  metadatos,
  creado_en: '2026-11-28T10:00:00.000Z',
  actualizado_en: '2026-11-28T10:00:00.000Z',
});

const crearStatsFakePort = (estado = crearEstadoStats()) => {
  const base = createHistoryFakePort(estado);
  const llamadas = [];
  const registrar = (nombre, userId) => llamadas.push({ nombre, userId: String(userId) });
  const mismoDueno = (userId, fila) => String(fila.user_id) === String(userId);

  const envolver = (nombre, fn) => async (userId, ...resto) => {
    registrar(nombre, userId);
    return fn(userId, ...resto);
  };

  return {
    ...base, // escrituras de M6 (idempotencia, corrección, planes) sin segundo sistema
    estado,
    llamadas,
    listSavedOutfits: envolver('listSavedOutfits', base.listSavedOutfits),
    getSavedOutfit: envolver('getSavedOutfit', base.getSavedOutfit),
    listUsageEvents: envolver('listUsageEvents', base.listUsageEvents),
    listPlans: envolver('listPlans', base.listPlans),
    listGarments: envolver('listGarments', async (userId) =>
      estado.prendas.filter((fila) => mismoDueno(userId, fila)).map((fila) => ({ ...fila }))),
    getProfile: envolver('getProfile', async (userId) => {
      const fila = estado.perfiles.find((perfil) => mismoDueno(userId, perfil));
      return fila ? { ...fila } : null;
    }),
    hoyCivil: base.hoyCivil,
  };
};

module.exports = {
  crearEstadoStats,
  crearStatsFakePort,
  prenda,
  eventoDirecto,
};
