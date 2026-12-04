'use strict';

/**
 * TASK-090 — controladores de `/api/v1/makeup/products`.
 * La identidad SIEMPRE viene de `req.userId` (JWT verificado). El JWT se
 * reutiliza para crear el puerto con RLS; nunca se registra ni se devuelve.
 */

const { createMakeupService } = require('../services/makeup.service');
const { createMakeupPort } = require('../services/makeup.port.supabase');
const { MakeupServiceError, errores } = require('../services/makeup.errors');

const extractJwt = (req) => {
  const cabecera = (req && req.headers && req.headers.authorization) || '';
  return cabecera.startsWith('Bearer ') ? cabecera.slice('Bearer '.length).trim() : '';
};

const servicioPorDefecto = ({ jwt, userId }) => createMakeupService({
  port: createMakeupPort({ jwt, userId }),
});

const responderError = (res, error) => {
  if (error instanceof MakeupServiceError) {
    return res.status(error.status).json({ error: { code: error.code, message: error.message } });
  }
  // No se registra el error original: puede contener URL, JWT u otros detalles.
  console.error('[StyleMate API] fallo al atender el maquillaje');
  const noDisponible = errores.servicioNoDisponible();
  return res.status(noDisponible.status).json({
    error: { code: noDisponible.code, message: noDisponible.message },
  });
};

const createMakeupController = ({ serviceForRequest = servicioPorDefecto } = {}) => {
  const conServicio = async (req, res, operacion) => {
    try {
      const servicio = await serviceForRequest({ jwt: extractJwt(req), userId: req.userId });
      return await operacion(servicio);
    } catch (error) {
      return responderError(res, error);
    }
  };

  const listar = (req, res) => conServicio(req, res, async (servicio) => {
    const productos = await servicio.listar(req.userId, req.parsedQuery || {});
    return res.status(200).json({ data: { productos } });
  });

  const crear = (req, res) => conServicio(req, res, async (servicio) => {
    const producto = await servicio.crear(req.userId, req.body || {});
    return res.status(201).json({ data: producto });
  });

  const actualizar = (req, res) => conServicio(req, res, async (servicio) => {
    const producto = await servicio.actualizar(req.userId, req.params.id, req.body || {});
    return res.status(200).json({ data: producto });
  });

  /** AMM-04: siempre baja lógica; la respuesta nunca incluye la ruta de Storage. */
  const darDeBaja = (req, res) => conServicio(req, res, async (servicio) => {
    const resultado = await servicio.darDeBaja(req.userId, req.params.id);
    return res.status(200).json({ data: resultado });
  });

  return { listar, crear, actualizar, darDeBaja };
};

const defaultController = createMakeupController();

module.exports = {
  createMakeupController,
  defaultController,
  extractJwt,
  responderError,
  listar: defaultController.listar,
  crear: defaultController.crear,
  actualizar: defaultController.actualizar,
  darDeBaja: defaultController.darDeBaja,
};
