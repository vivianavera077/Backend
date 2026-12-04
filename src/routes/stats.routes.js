'use strict';

/**
 * TASK-060 — ruta `/api/v1/stats` (M7).
 * Cadena: JWT → validación estricta de la consulta (Zod) → controlador.
 * `requireSupabaseJwt` fija `req.userId` desde el claim verificado; la
 * identidad nunca se lee de `desde`, `hasta` ni de ningún otro parámetro.
 */

const { Router } = require('express');
const { requireSupabaseJwt } = require('../middlewares/authJwt');
const { validateQuery } = require('../middlewares/validate');
const { statsQuerySchema } = require('../validators/stats.validator');
const defaultController = require('../controllers/stats.controller');

const createStatsRoutes = (controller = defaultController, { authenticate = requireSupabaseJwt } = {}) => {
  const router = Router();
  router.get('/', authenticate, validateQuery(statsQuerySchema), controller.obtener);
  return router;
};

module.exports = createStatsRoutes();
module.exports.createStatsRoutes = createStatsRoutes;
