'use strict';

const { Router } = require('express');
const { rateLimit } = require('express-rate-limit');
const env = require('../config/env');
const { requireSupabaseJwt } = require('../middlewares/authJwt');
const { validate } = require('../middlewares/validate');
const {
  recommendSchema,
  applySchema,
  feedbackSchema,
  resetSchema,
  undoSchema,
  clearSchema,
} = require('../validators/agent.validator');
const defaultController = require('../controllers/agent.controller');

const rateLimitedMessage = {
  error: {
    code: 'RATE_LIMITED',
    message: 'Demasiadas solicitudes al asistente. Espera un momento e inténtalo de nuevo.',
  },
};

const createAgentRoutes = (controller = defaultController, { authenticate = requireSupabaseJwt } = {}) => {
  const router = Router();

  // Un limitador por operación: la ventana y el tope son configurables y ya no
  // comparten el contador del login ni el de las demás rutas del agente.
  const limitador = (limit) => rateLimit({
    windowMs: env.agentRate.windowMs,
    limit,
    standardHeaders: true, // draft-6: RateLimit-Reset y Retry-After legibles por el cliente.
    legacyHeaders: false,
    // El JWT va antes: req.userId viene del token verificado. Sin JWT se responde
    // 401 en authenticate y la solicitud no llega a contar como abuse.
    keyGenerator: (req) => req.userId || req.ip || 'anónimo',
    message: rateLimitedMessage,
  });

  const recommendLimiter = limitador(env.agentRate.recommend);
  const applyLimiter = limitador(env.agentRate.recommend);
  const feedbackLimiter = limitador(env.agentRate.feedback);
  const resetLimiter = limitador(env.agentRate.feedback);
  const undoLimiter = limitador(env.agentRate.feedback);
  const clearLimiter = limitador(env.agentRate.feedback);

  // Los dobles de prueba pueden implementar solo las rutas antiguas: registrar
  // un manejador ausente haría fallar Express al construir el router.
  const handler = (fn) => (typeof fn === 'function' ? fn : (req, res) => res.status(501).json({
    error: { code: 'NOT_IMPLEMENTED', message: 'Operación no disponible.' },
  }));

  // Cadena: JWT → rate limit → validación → controlador.
  router.post('/recommend', authenticate, recommendLimiter, validate(recommendSchema), handler(controller.recommend));
  // Revalidación immediately before applying/saving: no persistent side effect here.
  router.post('/apply', authenticate, applyLimiter, validate(applySchema), handler(controller.apply));
  router.post('/feedback', authenticate, feedbackLimiter, validate(feedbackSchema), handler(controller.feedback));
  router.post('/feedback/undo', authenticate, undoLimiter, validate(undoSchema), handler(controller.undo));
  router.post('/preferences/reset', authenticate, resetLimiter, validate(resetSchema), handler(controller.reset));
  // Borrado de bitácora: exige confirmation explícita y JWT verificado.
  router.post('/decisions/clear', authenticate, clearLimiter, validate(clearSchema), handler(controller.clearDecisions));

  return router;
};

module.exports = createAgentRoutes();
module.exports.createAgentRoutes = createAgentRoutes;
