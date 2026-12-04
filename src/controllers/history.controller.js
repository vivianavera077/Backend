'use strict';

/**
 * TASK-056 — controladores del historial M6.
 * La identidad SIEMPRE viene de `req.userId` (JWT verificado). Los mensajes de
 * error son comprensibles y no exponen SQL, UUID, JWT, URL ni rastros.
 */

const { createHistoryService } = require('../services/history.service');
const { createHistoryPort } = require('../services/history.port.supabase');
const { HistoryServiceError, errores } = require('../services/history.errors');

const extractJwt = (req) => {
  const cabecera = (req && req.headers && req.headers.authorization) || '';
  return cabecera.startsWith('Bearer ') ? cabecera.slice('Bearer '.length).trim() : '';
};

const servicioPorDefecto = ({ jwt, userId }) => createHistoryService({
  port: createHistoryPort({ jwt, userId }),
});

const responderError = (res, error) => {
  if (error instanceof HistoryServiceError) {
    return res.status(error.status).json({ error: { code: error.code, message: error.message } });
  }
  // No se registra el error original: puede contener tokens o datos de conexión.
  console.error('[StyleMate API] fallo al atender el historial');
  const servicioNoDisponible = errores.servicioNoDisponible();
  return res.status(503).json({
    error: { code: servicioNoDisponible.code, message: servicioNoDisponible.message },
  });
};

const createHistoryController = ({ serviceForRequest = servicioPorDefecto } = {}) => {
  const conServicio = async (req, res, operacion) => {
    try {
      const servicio = await serviceForRequest({ jwt: extractJwt(req), userId: req.userId });
      return await operacion(servicio);
    } catch (error) {
      return responderError(res, error);
    }
  };

  const listarOutfits = (req, res) => conServicio(req, res, async (servicio) => {
    const outfits = await servicio.listarOutfits(req.userId);
    return res.status(200).json(outfits);
  });

  const detalleOutfit = (req, res) => conServicio(req, res, async (servicio) => {
    const detalle = await servicio.detalleOutfit(req.userId, req.params.id);
    return res.status(200).json(detalle);
  });

  const registrarUso = (req, res) => conServicio(req, res, async (servicio) => {
    const resultado = await servicio.registrarUso(req.userId, req.body || {});
    return res.status(200).json(resultado);
  });

  const corregirUso = (req, res) => conServicio(req, res, async (servicio) => {
    const resultado = await servicio.corregirUso(req.userId, req.params.id, req.body || {});
    return res.status(200).json(resultado);
  });

  const deshacerUso = (req, res) => conServicio(req, res, async (servicio) => {
    const resultado = await servicio.deshacerUso(req.userId, req.params.id);
    return res.status(200).json(resultado);
  });

  const consultarRepeticion = (req, res) => conServicio(req, res, async (servicio) => {
    const consulta = req.parsedQuery || req.query || {};
    const resultado = await servicio.consultarRepeticion(req.userId, consulta);
    return res.status(200).json(resultado);
  });

  const listarPlanes = (req, res) => conServicio(req, res, async (servicio) => {
    const planes = await servicio.listarPlanes(req.userId, req.parsedQuery || req.query || {});
    return res.status(200).json(planes);
  });

  const crearPlan = (req, res) => conServicio(req, res, async (servicio) => {
    const resultado = await servicio.crearPlan(req.userId, req.body || {});
    return res.status(200).json(resultado);
  });

  const moverPlan = (req, res) => conServicio(req, res, async (servicio) => {
    const resultado = await servicio.moverPlan(req.userId, req.params.id, req.body || {});
    return res.status(200).json(resultado);
  });

  const cancelarPlan = (req, res) => conServicio(req, res, async (servicio) => {
    const resultado = await servicio.cancelarPlan(req.userId, req.params.id);
    return res.status(200).json(resultado);
  });

  return {
    listarOutfits,
    detalleOutfit,
    registrarUso,
    corregirUso,
    deshacerUso,
    consultarRepeticion,
    listarPlanes,
    crearPlan,
    moverPlan,
    cancelarPlan,
  };
};

const defaultController = createHistoryController();
const controladores = defaultController;

module.exports = {
  createHistoryController,
  defaultController,
  controladores,
  extractJwt,
  responderError,
  ...controladores,
};
