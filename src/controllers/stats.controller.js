'use strict';

/**
 * TASK-060 — controlador de `GET /api/v1/stats`.
 * La identidad SIEMPRE viene de `req.userId` (JWT verificado); la consulta
 * solo aporta el periodo civil. Errores uniformes con el contrato de M6.
 */

const { createStatsService } = require('../services/stats.service');
const { createStatsPort } = require('../services/stats.port.supabase');
const { extractJwt, responderError } = require('./history.controller');

const servicioPorDefecto = ({ jwt, userId }) => createStatsService({
  port: createStatsPort({ jwt, userId }),
});

const createStatsController = ({ serviceForRequest = servicioPorDefecto } = {}) => {
  const conServicio = async (req, res, operacion) => {
    try {
      const servicio = await serviceForRequest({ jwt: extractJwt(req), userId: req.userId });
      return await operacion(servicio);
    } catch (error) {
      return responderError(res, error);
    }
  };

  const obtener = (req, res) => conServicio(req, res, async (servicio) => {
    const consulta = req.parsedQuery || req.query || {};
    const resultado = await servicio.obtenerAgregados(req.userId, consulta);
    return res.status(200).json(resultado);
  });

  return { obtener };
};

const defaultController = createStatsController();

module.exports = { createStatsController, defaultController, obtener: defaultController.obtener };
