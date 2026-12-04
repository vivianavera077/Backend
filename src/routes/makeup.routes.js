'use strict';

/**
 * TASK-090 — rutas `/api/v1/makeup/products` (AMM-01…04).
 * Cadena: JWT → validación (Zod) → controlador. El propietario nunca se lee
 * del cuerpo: `requireSupabaseJwt` fija `req.userId` desde el claim verificado.
 * No se publica ninguna ruta de borrado físico.
 */

const { Router } = require('express');
const { requireSupabaseJwt } = require('../middlewares/authJwt');
const { validate, validateQuery } = require('../middlewares/validate');
const {
  makeupCreateSchema,
  makeupPatchSchema,
  makeupListQuerySchema,
} = require('../validators/makeup.validator');
const defaultController = require('../controllers/makeup.controller');

const sinImplementar = (req, res) => res.status(501).json({
  error: { code: 'NOT_IMPLEMENTED', message: 'Operación no disponible.' },
});

const createMakeupRoutes = (controller = defaultController, { authenticate = requireSupabaseJwt } = {}) => {
  const router = Router();
  const handler = (fn) => (typeof fn === 'function' ? fn : sinImplementar);

  router.get('/products', authenticate, validateQuery(makeupListQuerySchema), handler(controller.listar));
  router.post('/products', authenticate, validate(makeupCreateSchema), handler(controller.crear));
  router.patch('/products/:id', authenticate, validate(makeupPatchSchema), handler(controller.actualizar));
  // Baja lógica: conserva fila y foto; jamás llama a DELETE físico.
  router.delete('/products/:id', authenticate, handler(controller.darDeBaja));

  return router;
};

module.exports = createMakeupRoutes();
module.exports.createMakeupRoutes = createMakeupRoutes;
