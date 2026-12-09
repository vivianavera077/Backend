'use strict';

/**
 * TASK-156: POST /generate-outfit (montado en /api/v1/generate-outfit y en el
 * alias /api/generate-outfit). Cadena: JWT verificado → validación → controlador.
 *
 * El router trae su propio parser JSON acotado para que un cuerpo mal formado o
 * demasiado grande responda 400 `INVALID_BODY` conforme al contrato, sin
 * alterar el comportamiento del resto de la API.
 */

const express = require('express');
const { Router } = require('express');
const { requireSupabaseJwt } = require('../middlewares/authJwt');
const { validateGenerateOutfitBody } = require('../validators/generateOutfit.validator');
const defaultController = require('../controllers/generateOutfit.controller');

const INVALID_BODY = Object.freeze({
  error: {
    code: 'INVALID_BODY',
    message: 'El cuerpo enviado no es JSON válido o es demasiado grande.',
  },
});

const createGenerateOutfitRoutes = (
  controller = defaultController,
  { authenticate = requireSupabaseJwt } = {},
) => {
  const router = Router();

  router.use(express.json({ limit: '16kb' }));

  const handler = (fn) => (typeof fn === 'function' ? fn : (req, res) => res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'No se pudo completar la solicitud.' },
  }));

  router.post('/', authenticate, validateGenerateOutfitBody, handler(controller.generate));

  router.use((err, req, res, next) => {
    if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
      return res.status(400).json({ ...INVALID_BODY });
    }
    return next(err);
  });

  return router;
};

module.exports = createGenerateOutfitRoutes();
module.exports.createGenerateOutfitRoutes = createGenerateOutfitRoutes;
