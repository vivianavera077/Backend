'use strict';

/**
 * TASK-169: POST /chat (montado en /api/v1/chat y alias /api/chat).
 *
 * Cadena: parser JSON acotado → JWT verificado → límite de peticiones →
 * validación estricta → controlador. El router trae su propio parser para que
 * un cuerpo mal formado o demasiado grande responda 400 `INVALID_BODY` sin
 * alterar el comportamiento del resto de la API.
 */

const express = require('express');
const { Router } = require('express');
const { rateLimit } = require('express-rate-limit');
const env = require('../config/env');
const { requireSupabaseJwt } = require('../middlewares/authJwt');
const { validateChatBody } = require('../validators/chat.validator');
const defaultController = require('../controllers/chat.controller');

const INVALID_BODY = Object.freeze({
  error: {
    code: 'INVALID_BODY',
    message: 'El cuerpo enviado no es JSON válido o es demasiado grande.',
  },
});

const rateLimitedMessage = Object.freeze({
  error: {
    code: 'RATE_LIMITED',
    message: 'Demasiadas solicitudes al asistente. Espera un momento e inténtalo de nuevo.',
  },
});

const createChatRoutes = (
  controller = defaultController,
  { authenticate = requireSupabaseJwt } = {},
) => {
  const router = Router();

  router.use(express.json({ limit: '16kb' }));

  // Mismo patrón que agent.routes: el JWT se verifica antes, así que la clave
  // del límite es la identidad del token y no la IP. Sin JWT se responde 401 en
  // `authenticate` y la solicitud no llega a contar como abuso.
  const limiter = rateLimit({
    windowMs: env.agentRate.windowMs,
    limit: env.agentRate.recommend,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.userId || req.ip || 'anónimo',
    message: rateLimitedMessage,
  });

  const handler = (fn) => (typeof fn === 'function' ? fn : (req, res) => res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'No se pudo completar la solicitud.' },
  }));

  router.post('/', authenticate, limiter, validateChatBody, handler(controller.reply));

  router.use((err, req, res, next) => {
    if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
      return res.status(400).json({ ...INVALID_BODY });
    }
    return next(err);
  });

  return router;
};

module.exports = createChatRoutes();
module.exports.createChatRoutes = createChatRoutes;
