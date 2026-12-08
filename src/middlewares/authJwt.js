const authService = require('../services/supabaseAuth.service');
const { createSupabaseClientForToken } = require('../config/supabase');

const TOKEN_MISSING_ERROR = Object.freeze({
  code: 'TOKEN_MISSING',
  message: 'Token de acceso no proporcionado.',
});

const ACCOUNT_SUSPENDED_ERROR = Object.freeze({
  code: 'ACCOUNT_SUSPENDED',
  message: 'La cuenta está suspendida para usar StyleMate.',
});

const AUTH_UNAVAILABLE_ERROR = Object.freeze({
  code: 'AUTH_UNAVAILABLE',
  message: 'El servicio de cuentas no está disponible en este momento. Inténtalo más tarde.',
});

/**
 * Códigos que significan "la tabla account_access todavía no existe":
 * PGRST205 (PostgREST: tabla fuera del esquema) y 42P01 (PostgreSQL:
 * undefined_table). COMPATIBILIDAD TEMPORAL hasta aplicar la migración
 * TASK-122: mientras no exista la tabla no hay ningún estado de suspensión,
 * así que equivale a cuenta activa. Cualquier otro error (red, permisos, RLS)
 * NO se silencia y el middleware falla cerrado.
 */
const CODIGOS_TABLA_AUSENTE = Object.freeze(['PGRST205', '42P01']);

/**
 * TASK-122 / RN-27: estado actual de acceso de la cuenta del token.
 * - Filtra explícitamente por `user_id` verificado ADEMÁS de RLS (defensa en
 *   profundidad); nunca se fía de una sola capa.
 * - Una fila ausente equivale a ACTIVA (compatibilidad con cuentas anteriores).
 * - `suspended` bloquea aunque el JWT siga vigente.
 * - Si no se puede comprobar (sin configuración, red, permisos), se LANZA para
 *   que el middleware falle cerrado con 503; nunca se asume activa.
 * Las dependencias son inyectables para probar sin red.
 */
const crearConsultarEstadoCuenta = ({ clientFactory = createSupabaseClientForToken } = {}) =>
  async (accessToken, userId) => {
    const identidad = typeof userId === 'string' ? userId.trim() : '';
    if (!identidad) throw new Error('Identidad no disponible para comprobar la cuenta.');
    const cliente = clientFactory(accessToken);
    if (!cliente) throw new Error('Supabase no configurado para comprobar la cuenta.');
    const { data, error } = await cliente
      .from('account_access')
      .select('estado')
      .eq('user_id', identidad)
      .limit(1)
      .maybeSingle();
    if (error) {
      if (CODIGOS_TABLA_AUSENTE.includes(error.code)) return 'active';
      throw error;
    }
    return data && data.estado === 'suspended' ? 'suspended' : 'active';
  };

const consultarEstadoCuenta = crearConsultarEstadoCuenta();

/**
 * Verifica el JWT de Supabase, deriva el propietario del token y comprueba el
 * estado de cuenta. Nunca toma un identificador de cuenta enviado por el
 * cliente. Las dependencias son inyectables para probar sin red.
 */
const createRequireSupabaseJwt = ({
  getUser = authService.getUser,
  estadoCuenta = consultarEstadoCuenta,
} = {}) => async (req, res, next) => {
  const header = req.headers && req.headers.authorization ? req.headers.authorization : '';
  const accessToken = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';

  if (!accessToken) {
    return res.status(401).json({ error: { ...TOKEN_MISSING_ERROR } });
  }

  try {
    const result = await getUser(accessToken);
    if (!result.ok) {
      const status = result.error.code === 'AUTH_UNAVAILABLE' ? 503 : 401;
      return res.status(status).json({ error: result.error });
    }
    req.userId = result.user.id;
    req.supabaseUser = result.user;

    const estado = await estadoCuenta(accessToken, result.user.id);
    if (estado === 'suspended') {
      return res.status(403).json({ error: { ...ACCOUNT_SUSPENDED_ERROR } });
    }
    return next();
  } catch (error) {
    return res.status(503).json({ error: { ...AUTH_UNAVAILABLE_ERROR } });
  }
};

const requireSupabaseJwt = createRequireSupabaseJwt();

module.exports = {
  requireSupabaseJwt,
  createRequireSupabaseJwt,
  crearConsultarEstadoCuenta,
  consultarEstadoCuenta,
  CODIGOS_TABLA_AUSENTE,
  ACCOUNT_SUSPENDED_ERROR,
};
