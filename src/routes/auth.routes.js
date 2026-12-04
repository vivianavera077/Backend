const { Router } = require('express');
const { validate } = require('../middlewares/validate');
const { registerSchema, loginSchema } = require('../validators/auth.validator');
const { register, login } = require('../controllers/auth.controller');
const { rateLimit } = require('express-rate-limit');
const env = require('../config/env');

const router = Router();

const loginRateLimit = rateLimit({
  windowMs: env.rateLimit.windowMs,
  limit: env.rateLimit.max,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: { code: 'RATE_LIMITED', message: 'Demasiados intentos de inicio de sesión. Espera unos minutos e inténtalo de nuevo.' },
  },
});

router.post('/register', validate(registerSchema), register);
router.post('/login', validate(loginSchema), loginRateLimit, login);

module.exports = router;
