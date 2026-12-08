'use strict';

/**
 * TASK-122 — controlador del API administrativo.
 *
 * La identidad del actor SIEMPRE viene de `req.userId` (JWT verificado) y la
 * autorización de `req.adminMembership` (comprobada en cada petición). Ningún
 * controlador lee identidad o rol del cuerpo, consulta o parámetros.
 */

const { createAdminService } = require('../services/admin.service');
const { createAdminPort } = require('../services/admin.port.supabase');
const { AdminServiceError, errores } = require('../services/admin.errors');
const { extractJwt } = require('./history.controller');

const servicioPorDefecto = ({ jwt }) => createAdminService({
  port: createAdminPort({ jwt }),
});

const responderError = (res, error) => {
  if (error instanceof AdminServiceError) {
    const cuerpo = { code: error.code, message: error.message };
    if (error.details !== undefined) cuerpo.details = error.details;
    return res.status(error.status).json({ error: cuerpo });
  }
  // No se registra el error original: puede contener tokens o datos de conexión.
  console.error('[StyleMate API] fallo al atender una operación administrativa');
  const noDisponible = errores.servicioNoDisponible();
  return res.status(503).json({ error: { code: noDisponible.code, message: noDisponible.message } });
};

const createAdminController = ({ serviceForRequest = servicioPorDefecto } = {}) => {
  const conServicio = async (req, res, operacion) => {
    try {
      const servicio = await serviceForRequest({ jwt: extractJwt(req), userId: req.userId });
      return await operacion(servicio);
    } catch (error) {
      return responderError(res, error);
    }
  };

  const sesion = (req, res) => conServicio(req, res, async (servicio) => {
    const resultado = await servicio.obtenerSesion(req.userId);
    return res.status(200).json(resultado);
  });

  const listarCuentas = (req, res) => conServicio(req, res, async (servicio) => {
    const consulta = req.parsedQuery || req.query || {};
    const resultado = await servicio.listarCuentas(req.userId, consulta);
    return res.status(200).json(resultado);
  });

  const cambiarEstadoCuenta = (req, res) => conServicio(req, res, async (servicio) => {
    const parametros = req.parsedParams || req.params || {};
    const resultado = await servicio.cambiarEstadoCuenta(req.userId, parametros.id, req.body || {});
    return res.status(200).json(resultado);
  });

  const listarCatalogos = (req, res) => conServicio(req, res, async (servicio) => {
    const parametros = req.parsedParams || req.params || {};
    const consulta = req.parsedQuery || req.query || {};
    const resultado = await servicio.listarCatalogos(req.userId, parametros.type, consulta);
    return res.status(200).json(resultado);
  });

  const crearCatalogo = (req, res) => conServicio(req, res, async (servicio) => {
    const parametros = req.parsedParams || req.params || {};
    const resultado = await servicio.crearCatalogo(req.userId, parametros.type, req.body || {});
    return res.status(201).json(resultado);
  });

  const actualizarCatalogo = (req, res) => conServicio(req, res, async (servicio) => {
    const parametros = req.parsedParams || req.params || {};
    const resultado = await servicio.actualizarCatalogo(req.userId, parametros.type, parametros.id, req.body || {});
    return res.status(200).json(resultado);
  });

  const resumenEstadisticas = (req, res) => conServicio(req, res, async (servicio) => {
    const consulta = req.parsedQuery || req.query || {};
    const resultado = await servicio.resumenEstadisticas(req.userId, consulta);
    return res.status(200).json(resultado);
  });

  return {
    sesion,
    listarCuentas,
    cambiarEstadoCuenta,
    listarCatalogos,
    crearCatalogo,
    actualizarCatalogo,
    resumenEstadisticas,
  };
};

const defaultController = createAdminController();

module.exports = {
  createAdminController,
  defaultController,
  responderError,
  ...defaultController,
};
