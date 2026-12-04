const authService = require('../services/supabaseAuth.service');

const TOKEN_MISSING_ERROR = Object.freeze({
  code: 'TOKEN_MISSING',
  message: 'Token de acceso no proporcionado.',
});

/**
 * Verifica el JWT de Supabase y deriva el propietario del token.
 * Nunca toma un identificador de cuenta enviado por el cliente.
 */
const requireSupabaseJwt = async (req, res, next) => {
  const header = req.headers && req.headers.authorization ? req.headers.authorization : '';
  const accessToken = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';

  if (!accessToken) {
    return res.status(401).json({ error: { ...TOKEN_MISSING_ERROR } });
  }

  try {
    const result = await authService.getUser(accessToken);
    if (!result.ok) {
      const status = result.error.code === 'AUTH_UNAVAILABLE' ? 503 : 401;
      return res.status(status).json({ error: result.error });
    }
    req.userId = result.user.id;
    req.supabaseUser = result.user;
    return next();
  } catch (error) {
    return next(error);
  }
};

module.exports = { requireSupabaseJwt };
