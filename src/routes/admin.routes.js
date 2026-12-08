'use strict';

/**
 * TASK-122 — rutas `/api/v1/admin` (CT-ADM-01 §5).
 *
 * Cadena de cada ruta: JWT verificado → cuenta activa (authJwt) → membresía
 * administrativa vigente (adminAuth) → validación Zod → controlador.
 * `authenticate` y `requireAdmin` son inyectables para probar sin red.
 */

const { Router } = require('express');
const { requireSupabaseJwt } = require('../middlewares/authJwt');
const { requireAdmin } = require('../middlewares/adminAuth');
const { validate, validateQuery } = require('../middlewares/validate');
const {
  adminUsersQuerySchema,
  adminUserParamsSchema,
  adminUserStatusSchema,
  adminCatalogTypeParamsSchema,
  adminCatalogQuerySchema,
  adminCatalogCreateSchema,
  adminCatalogUpdateSchema,
  adminStatsQuerySchema,
  validateParams,
} = require('../validators/admin.validator');
const defaultController = require('../controllers/admin.controller');

const createAdminRoutes = (
  controller = defaultController,
  { authenticate = requireSupabaseJwt, requireAdminAccess = requireAdmin } = {},
) => {
  const router = Router();

  router.use(authenticate, requireAdminAccess);

  router.get('/session', controller.sesion);
  router.get('/users', validateQuery(adminUsersQuerySchema), controller.listarCuentas);
  router.patch(
    '/users/:id/status',
    validateParams(adminUserParamsSchema),
    validate(adminUserStatusSchema),
    controller.cambiarEstadoCuenta,
  );
  router.get(
    '/catalogs/:type',
    validateParams(adminCatalogTypeParamsSchema),
    validateQuery(adminCatalogQuerySchema),
    controller.listarCatalogos,
  );
  router.post(
    '/catalogs/:type',
    validateParams(adminCatalogTypeParamsSchema),
    validate(adminCatalogCreateSchema),
    controller.crearCatalogo,
  );
  router.patch(
    '/catalogs/:type/:id',
    validateParams(adminCatalogTypeParamsSchema.extend({ id: adminUserParamsSchema.shape.id })),
    validate(adminCatalogUpdateSchema),
    controller.actualizarCatalogo,
  );
  router.get('/statistics/summary', validateQuery(adminStatsQuerySchema), controller.resumenEstadisticas);

  return router;
};

module.exports = createAdminRoutes();
module.exports.createAdminRoutes = createAdminRoutes;
