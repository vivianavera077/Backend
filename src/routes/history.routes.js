'use strict';

/**
 * TASK-056 — rutas `/api/v1/history/*` (M6).
 * Cadena: JWT → validación (Zod) → controlador. La identidad nunca se lee del
 * cuerpo: `requireSupabaseJwt` fija `req.userId` desde el claim verificado.
 */

const { Router } = require('express');
const { requireSupabaseJwt } = require('../middlewares/authJwt');
const { validate, validateQuery } = require('../middlewares/validate');
const {
  usageCreateSchema,
  usagePatchSchema,
  planCreateSchema,
  planPatchSchema,
  repetitionQuerySchema,
  plansQuerySchema,
} = require('../validators/history.validator');
const defaultController = require('../controllers/history.controller');

const sinImplementar = (req, res) => res.status(501).json({
  error: { code: 'NOT_IMPLEMENTED', message: 'Operación no disponible.' },
});

const createHistoryRoutes = (controller = defaultController, { authenticate = requireSupabaseJwt } = {}) => {
  const router = Router();
  const handler = (fn) => (typeof fn === 'function' ? fn : sinImplementar);

  router.get('/outfits', authenticate, handler(controller.listarOutfits));
  router.get('/outfits/:id', authenticate, handler(controller.detalleOutfit));

  router.post('/usage', authenticate, validate(usageCreateSchema), handler(controller.registrarUso));
  router.patch('/usage/:id', authenticate, validate(usagePatchSchema), handler(controller.corregirUso));
  router.delete('/usage/:id', authenticate, handler(controller.deshacerUso));

  router.get('/repetition', authenticate, validateQuery(repetitionQuerySchema),
    handler(controller.consultarRepeticion));

  router.get('/plans', authenticate, validateQuery(plansQuerySchema), handler(controller.listarPlanes));
  router.post('/plans', authenticate, validate(planCreateSchema), handler(controller.crearPlan));
  router.patch('/plans/:id', authenticate, validate(planPatchSchema), handler(controller.moverPlan));
  router.delete('/plans/:id', authenticate, handler(controller.cancelarPlan));

  return router;
};

module.exports = createHistoryRoutes();
module.exports.createHistoryRoutes = createHistoryRoutes;
